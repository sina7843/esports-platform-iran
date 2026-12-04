import { describe, expect, it } from 'vitest';
import { DomainError } from '@esp/contracts';
import { KavenegarSmsAdapter, kavenegarDelivery, kavenegarLocalId, normalizeIranMobile } from './kavenegar.js';

/** Contract test against a mocked fetch shaped like the Kavenegar REST API; NOT evidence about the live service. */
const KEY = 'TEST-KEY-0123456789abcdef';
type Call = { url: string; params: URLSearchParams };
function adapter(reply: (c: Call) => { status?: number; body: unknown } | 'hang' | 'throw', extra: Partial<ConstructorParameters<typeof KavenegarSmsAdapter>[0]> = {}) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const c = { url, params: new URLSearchParams(String(init.body)) };
    calls.push(c);
    const r = reply(c);
    if (r === 'throw') throw new TypeError(`fetch failed for ${url}`);
    if (r === 'hang') {
      return new Promise((_res, rej) => init.signal!.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))));
    }
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { a: new KavenegarSmsAdapter({ apiKey: KEY, baseUrl: 'https://api.kavenegar.test/v1/', timeoutMs: 50, fetchImpl, ...extra }), calls };
}
const ok = (entries: unknown) => ({ body: { return: { status: 200, message: 'تایید شد' }, entries } });
const err = (status: number) => ({ status, body: { return: { status, message: `error ${status}` }, entries: null } });
const sendEntry = (status = 1) => [{ messageid: 8792343, message: 'x', status, statustext: 'در صف ارسال', sender: '10004346', receptor: '09121234567', date: 1356619709, cost: 120 }];

describe('KavenegarSmsAdapter', () => {
  it('sends plain text via sms/send.json with sender and a deterministic numeric localid', async () => {
    const { a, calls } = adapter(() => ok(sendEntry(1)), { sender: '10004346' });
    const r = await a.send({ to: '+989121234567', text: 'سلام', kind: 'transactional', idempotencyKey: 'ntf_1:sms' });
    expect(r).toEqual({ status: 'queued', providerRef: '8792343' });
    expect(calls[0]!.url).toBe(`https://api.kavenegar.test/v1/${KEY}/sms/send.json`);
    expect(Object.fromEntries(calls[0]!.params)).toEqual({ receptor: '09121234567', message: 'سلام', sender: '10004346', localid: kavenegarLocalId('ntf_1:sms') });
    expect(kavenegarLocalId('ntf_1:sms')).toMatch(/^\d+$/);
    expect(kavenegarLocalId('ntf_1:sms')).toBe(kavenegarLocalId('ntf_1:sms'));
    expect(kavenegarLocalId('ntf_2:sms')).not.toBe(kavenegarLocalId('ntf_1:sms'));
    expect(Number(kavenegarLocalId('x'))).toBeLessThanOrEqual(Number.MAX_SAFE_INTEGER);
  });

  it('sends OTP through verify/lookup.json with the configured template and the code as token', async () => {
    const { a, calls } = adapter(() => ok(sendEntry(5)), { otpTemplate: 'esp-login' });
    const r = await a.send({ to: '09121234567', text: 'کد ورود: 123456', kind: 'otp', idempotencyKey: 'otp_1', template: { tokens: ['123456'] } });
    expect(r.status).toBe('sent');
    expect(calls[0]!.url).toMatch(/\/verify\/lookup\.json$/);
    expect(Object.fromEntries(calls[0]!.params)).toEqual({ receptor: '09121234567', template: 'esp-login', token: '123456', type: 'sms' });
  });

  it('falls back to sms/send.json for OTP when no template is configured', async () => {
    const { a, calls } = adapter(() => ok(sendEntry(1)));
    await a.send({ to: '09121234567', text: 'کد: 1', kind: 'otp', idempotencyKey: 'otp_2', template: { tokens: ['1'] } });
    expect(calls[0]!.url).toMatch(/\/sms\/send\.json$/);
    expect(calls[0]!.params.get('message')).toBe('کد: 1');
  });

  it('normalizes Iranian receptors and rejects invalid ones without calling the provider', async () => {
    for (const raw of ['+989121234567', '00989121234567', '989121234567', '09121234567', '9121234567', '0912 123 4567', '۰۹۱۲۱۲۳۴۵۶۷']) expect(normalizeIranMobile(raw)).toBe('09121234567');
    for (const raw of ['0212345678', '+441234567890', '0912123456', 'abc', '']) expect(normalizeIranMobile(raw)).toBeNull();
    const { a, calls } = adapter(() => ok(sendEntry()));
    expect(await a.send({ to: '+441234567890', text: 'x', kind: 'transactional', idempotencyKey: 'k' })).toEqual({ status: 'failed', providerRef: null });
    expect(calls).toHaveLength(0);
  });

  it('maps per-message errors to failed, account-wide and transient ones to typed throws', async () => {
    const input = { to: '09121234567', text: 'x', kind: 'transactional' as const, idempotencyKey: 'k' };
    for (const code of [411, 413, 424]) {
      expect(await adapter(() => err(code)).a.send(input)).toEqual({ status: 'failed', providerRef: null });
    }
    // bad key, disabled account, sender line not allowed, no credit: the whole account is unusable
    for (const code of [401, 403, 407, 418]) {
      await expect(adapter(() => err(code)).a.send(input)).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    }
    await expect(adapter(() => err(451)).a.send(input)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    await expect(adapter(() => err(409)).a.send(input)).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    await expect(adapter(() => ({ status: 502, body: 'bad gateway' })).a.send(input)).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    expect(await adapter(() => ok(sendEntry(14))).a.send(input)).toEqual({ status: 'failed', providerRef: '8792343' });
  });

  it('times out with PROVIDER_UNAVAILABLE and never leaks the API key', async () => {
    const input = { to: '09121234567', text: 'x', kind: 'transactional' as const, idempotencyKey: 'k' };
    const t = await adapter(() => 'hang').a.send(input).catch((e: unknown) => e);
    expect(t).toBeInstanceOf(DomainError);
    expect((t as DomainError).code).toBe('PROVIDER_UNAVAILABLE');
    expect((t as Error).message).toMatch(/timed out/);
    const n = await adapter(() => 'throw').a.send(input).catch((e: unknown) => e);
    expect((n as Error).message).toContain('***');
    expect((n as Error).message).not.toContain(KEY);
    const r = await adapter(() => err(409)).a.send(input).catch((e: unknown) => e);
    expect((r as Error).message).not.toContain(KEY);
    const h = await adapter(() => 'throw').a.health();
    expect(h.status).toBe('down');
    expect(h.detail).not.toContain(KEY);
  });

  it('maps delivery status codes', async () => {
    expect([10, 6, 11, 13, 14, 100, 1, 2, 4, 5].map(kavenegarDelivery)).toEqual(['delivered', 'failed', 'failed', 'failed', 'failed', 'failed', 'unknown', 'unknown', 'unknown', 'unknown']);
    const { a, calls } = adapter(() => ok([{ messageid: 8792343, status: 10, statustext: 'رسیده به گیرنده' }]));
    expect(await a.deliveryStatus('8792343')).toBe('delivered');
    expect(calls[0]!.url).toMatch(/\/sms\/status\.json$/);
    expect(calls[0]!.params.get('messageid')).toBe('8792343');
    expect(await adapter(() => ok([{ messageid: 1, status: 11 }])).a.deliveryStatus('1')).toBe('failed');
    expect(await adapter(() => err(400)).a.deliveryStatus('1')).toBe('unknown');
  });

  it('reports health from account/info.json and unconfigured without a key', async () => {
    const { a, calls } = adapter(() => ok({ remaincredit: 125000, expiredate: 1893456000, type: 'master' }));
    const h = await a.health();
    expect(h).toMatchObject({ kind: 'sms', adapter: 'kavenegar', mode: 'production', status: 'ok' });
    expect(h.detail).toContain('125000');
    expect(calls[0]!.url).toMatch(/\/account\/info\.json$/);
    expect((await adapter(() => ok({ remaincredit: 0 })).a.health()).status).toBe('degraded');
    expect((await adapter(() => err(403)).a.health()).status).toBe('down');
    const none = adapter(() => ok({}), { apiKey: undefined });
    expect((await none.a.health()).status).toBe('unconfigured');
    await expect(none.a.send({ to: '09121234567', text: 'x', kind: 'otp', idempotencyKey: 'k' })).rejects.toMatchObject({ code: 'PROVIDER_NOT_CONFIGURED' });
    expect(none.calls).toHaveLength(0);
  });
});

describe('KavenegarSmsAdapter review fixes', () => {
  const input = { to: '09121234567', text: 'x', kind: 'transactional' as const, idempotencyKey: 'k' };
  it('treats an HTTP 200 without a Kavenegar envelope as unavailable, not success or zero credit', async () => {
    await expect(adapter(() => ({ body: '<html>proxy</html>' })).a.send(input)).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    await expect(adapter(() => ({ body: {} })).a.deliveryStatus('1')).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    expect((await adapter(() => ({ body: {} })).a.health()).status).toBe('down');
  });
  it('redacts the percent-encoded form of the API key too', async () => {
    const key = 'abc+/=KEY0123';
    const n = await adapter(() => 'throw', { apiKey: key }).a.send(input).catch((e: unknown) => e);
    expect((n as Error).message).not.toContain(encodeURIComponent(key));
    expect((n as Error).message).not.toContain(key);
  });
});

describe('kavenegar configuration', () => {
  it('production with SMS_ADAPTER=kavenegar requires KAVENEGAR_API_KEY', async () => {
    const { loadConfig } = await import('../config.js');
    const prod = { NODE_ENV: 'production', APP_SECRET: 'x'.repeat(40), TRUST_PROXY: 'true', PAYMENT_ADAPTER: 'none', EMAIL_ADAPTER: 'none', VIDEO_ADAPTER: 'none', MAP_ADAPTER: 'none', SCANNER_ADAPTER: 'none', SMS_ADAPTER: 'kavenegar' };
    expect(() => loadConfig(prod)).toThrow(/KAVENEGAR_API_KEY/);
    const c = loadConfig({ ...prod, KAVENEGAR_API_KEY: KEY, KAVENEGAR_CALLBACK_TOKEN: '' });
    expect(c.KAVENEGAR_BASE_URL).toBe('https://api.kavenegar.com/v1');
    expect(c.KAVENEGAR_CALLBACK_TOKEN).toBeUndefined();
    expect(() => loadConfig({ ...prod, KAVENEGAR_API_KEY: KEY, KAVENEGAR_BASE_URL: 'http://api.kavenegar.com/v1' })).toThrow(/https/);
  });
});
