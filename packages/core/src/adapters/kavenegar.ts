import { createHash } from 'node:crypto';
import { DomainError, type ProviderHealth } from '@esp/contracts';
import type { SmsAdapter, SmsSendInput } from './types.js';

/**
 * Kavenegar (kavenegar.com) REST adapter: https://api.kavenegar.com/v1/{API-KEY}/{scope}/{method}.json, POST
 * form-urlencoded, envelope `{ return: { status, message }, entries }`. The API key sits in the URL path, so every
 * error message that could carry the URL is redacted before it leaves this file.
 *
 * Failure contract (callers: identity/auth.ts issueChallenge, notifications dispatch; both treat a throw and
 * `status: 'failed'` as a failed delivery, notifications retry with backoff):
 * - per-message errors (bad receptor, template missing, message too long...) -> `failed`;
 * - account-wide errors (401 account disabled, 403 invalid key, 407 no access to the sender line, 418 no credit)
 *   -> PROVIDER_UNAVAILABLE: every later send would fail the same way, so the breaker opens, health reports it and
 *   queued notifications are retried once the account is fixed;
 * - transient ones (409 server error, 402 operation failed, 5xx, network, timeout) -> PROVIDER_UNAVAILABLE, which
 *   also trips the circuit breaker in integrations/providers.ts;
 * - 451 too many requests -> RATE_LIMITED (retried by the outbox, does not trip the breaker).
 * `localid` makes a retried sms/send.json idempotent at the provider.
 */
export interface KavenegarOptions {
  apiKey: string | undefined;
  sender?: string | undefined;
  otpTemplate?: string | undefined;
  baseUrl: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

const RETRYABLE = new Set([402, 409]);
/** Errors that hold for the whole account, not this message. */
const ACCOUNT = new Set([401, 403, 407, 418]);
/** Kavenegar message status codes: 10 delivered; 6/11/13/14/100 final failures; everything else in flight. */
export function kavenegarDelivery(status: number): 'delivered' | 'failed' | 'unknown' {
  if (status === 10) return 'delivered';
  if ([6, 11, 13, 14, 100].includes(status)) return 'failed';
  return 'unknown';
}

/** Iranian mobile in any common form (+98 / 0098 / 98 / 0 / bare, Persian or Arabic digits) -> 09xxxxxxxxx, or null. */
export function normalizeIranMobile(raw: string): string | null {
  const ascii = raw.replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0)).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
  const m = /^(?:\+98|0098|98|0)?(9\d{9})$/.exec(ascii.replace(/[\s\-()]/g, ''));
  return m ? `0${m[1]}` : null;
}

/** Deterministic numeric localid (<= 2^52) from an arbitrary idempotency key. */
export function kavenegarLocalId(key: string): string {
  return BigInt(`0x${createHash('sha256').update(key).digest('hex').slice(0, 13)}`).toString();
}

interface Envelope {
  return?: { status?: number; message?: string };
  entries?: unknown;
}
class KavenegarError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

export class KavenegarSmsAdapter implements SmsAdapter {
  readonly name = 'kavenegar';
  readonly mode = 'production' as const;
  readonly capabilities = ['send', 'otp', 'otp-template', 'delivery-status', 'delivery-callback'] as const;
  private readonly fetchImpl: typeof fetch;
  constructor(private readonly o: KavenegarOptions) {
    this.fetchImpl = o.fetchImpl ?? fetch;
  }

  private redact(s: string): string {
    const k = this.o.apiKey;
    // the key appears raw in our messages and percent-encoded in any URL a fetch error might echo
    return k ? s.split(k).join('***').split(encodeURIComponent(k)).join('***') : s;
  }

  /** One API call; returns `entries` on return.status 200, throws KavenegarError (provider code) or DomainError. */
  private async call(path: string, params: Record<string, string | undefined>): Promise<unknown> {
    if (!this.o.apiKey) throw new DomainError('PROVIDER_NOT_CONFIGURED', 'sms provider is not configured (KAVENEGAR_API_KEY missing)');
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') body.set(k, v);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.o.timeoutMs);
    let res: Response;
    let env: Envelope;
    try {
      res = await this.fetchImpl(`${this.o.baseUrl.replace(/\/+$/, '')}/${encodeURIComponent(this.o.apiKey)}/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8', Accept: 'application/json' },
        body: body.toString(),
        signal: ac.signal,
      });
      env = (await res.json().catch(() => ({}))) as Envelope;
    } catch (e) {
      const msg = ac.signal.aborted ? `kavenegar ${path} timed out after ${this.o.timeoutMs}ms` : `kavenegar ${path} network error: ${(e as Error).message}`;
      throw new DomainError('PROVIDER_UNAVAILABLE', this.redact(msg));
    } finally {
      clearTimeout(timer);
    }
    // no envelope (proxy error page, truncated/aborted body) is never a success, even on HTTP 200
    if (!env.return) throw new DomainError('PROVIDER_UNAVAILABLE', this.redact(`kavenegar ${path} returned HTTP ${res.status} without an envelope`));
    const code = env.return.status ?? res.status;
    if (code === 200) return env.entries;
    const msg = this.redact(`kavenegar ${path} returned ${code}: ${String(env.return?.message ?? res.statusText ?? '').slice(0, 200)}`);
    if (code === 451) throw new DomainError('RATE_LIMITED', msg);
    if (RETRYABLE.has(code) || ACCOUNT.has(code) || code >= 500) throw new DomainError('PROVIDER_UNAVAILABLE', msg);
    throw new KavenegarError(code, msg);
  }

  async send(input: SmsSendInput): Promise<{ status: 'queued' | 'sent' | 'failed'; providerRef: string | null }> {
    const receptor = normalizeIranMobile(input.to);
    if (!receptor) return { status: 'failed', providerRef: null };
    const template = input.kind === 'otp' ? (input.template?.name ?? this.o.otpTemplate) : undefined;
    const tokens = input.template?.tokens ?? [];
    try {
      const entries = template && tokens.length
        ? await this.call('verify/lookup.json', { receptor, template, token: tokens[0], token2: tokens[1], token3: tokens[2], type: 'sms' })
        : await this.call('sms/send.json', { receptor, message: input.text, sender: this.o.sender, localid: kavenegarLocalId(input.idempotencyKey) });
      const e = (Array.isArray(entries) ? entries[0] : undefined) as { messageid?: number | string; status?: number } | undefined;
      if (!e || e.messageid === undefined) throw new DomainError('PROVIDER_UNAVAILABLE', 'kavenegar returned no message entry');
      const st = Number(e.status);
      const providerRef = String(e.messageid);
      if (kavenegarDelivery(st) === 'failed') return { status: 'failed', providerRef };
      return { status: [4, 5, 10].includes(st) ? 'sent' : 'queued', providerRef };
    } catch (err) {
      if (err instanceof KavenegarError) return { status: 'failed', providerRef: null };
      throw err;
    }
  }

  async deliveryStatus(providerRef: string): Promise<'delivered' | 'failed' | 'unknown'> {
    try {
      const entries = await this.call('sms/status.json', { messageid: providerRef });
      const e = (Array.isArray(entries) ? entries[0] : undefined) as { status?: number } | undefined;
      return e ? kavenegarDelivery(Number(e.status)) : 'unknown';
    } catch (err) {
      if (err instanceof KavenegarError) return 'unknown';
      throw err;
    }
  }

  async health(): Promise<ProviderHealth> {
    const base = { kind: 'sms' as const, adapter: this.name, mode: this.mode, capabilities: [...this.capabilities], checkedAt: new Date().toISOString() };
    if (!this.o.apiKey) return { ...base, status: 'unconfigured', detail: 'KAVENEGAR_API_KEY is not set' };
    try {
      const info = (await this.call('account/info.json', {})) as { remaincredit?: number; expiredate?: number } | undefined;
      const credit = Number(info?.remaincredit ?? 0);
      const expires = info?.expiredate ? new Date(info.expiredate * 1000).toISOString().slice(0, 10) : 'n/a';
      const otp = this.o.otpTemplate ? `otp template ${this.o.otpTemplate}` : 'otp via plain send (no template)';
      return { ...base, status: credit > 0 ? 'ok' : 'degraded', detail: `remaining credit ${credit} rial; expires ${expires}; ${otp}` };
    } catch (err) {
      return { ...base, status: 'down', detail: this.redact((err as Error).message) };
    }
  }
}
