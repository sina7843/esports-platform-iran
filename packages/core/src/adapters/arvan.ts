import { DomainError, type ErrorCode, type ProviderHealth } from '@esp/contracts';
import type { VideoAdapter } from './types.js';

/**
 * ArvanCloud VOD (/vod/2.0, uploads over tus 1.0.0) and Live (/live/2.0). Requests follow Arvan's published OpenAPI
 * files. What those files leave out is marked `unverified` below and must be checked with the real account.
 *
 * Failure contract: account problems (401, 402, 403), 5xx, network errors and timeouts are PROVIDER_UNAVAILABLE and
 * trip the circuit breaker; 404 is NOT_FOUND, 409 CONFLICT, 429 RATE_LIMITED, any other 4xx VALIDATION_FAILED.
 * Messages reach the browser, so they stay general; the request and Arvan's answer are in `cause`, without the API key.
 */
export interface ArvanOptions {
  apiKey: string | undefined;
  channelId: string | undefined;
  baseUrl: string;
  secureLink: boolean;
  timeoutMs?: number;
  /** One chunk is 8 MB, so it needs longer than a JSON call. */
  chunkTimeoutMs?: number;
  fetchImpl?: typeof fetch;
}

// unverified until the real-account test: the documents only say "Authorization header"
const AUTH_PREFIX = 'Apikey ';
const SECURE_LINK_SECONDS = 6 * 3600;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
/** The player runs in our page, so only an https address is ever passed on. */
const httpsUrl = (v: unknown): string | null => {
  const s = text(v);
  return s && URL.canParse(s) && new URL(s).protocol === 'https:' ? s : null;
};

// unverified until the real-account test: the status words. An unknown word never means ready, failed or live.
export function arvanVideoStatus(word: unknown): 'processing' | 'ready' | 'failed' {
  const w = String(word ?? '').toLowerCase();
  if (['complete', 'completed', 'ready'].includes(w)) return 'ready';
  if (['failed', 'error', 'convert_failed', 'download_failed'].includes(w)) return 'failed';
  return 'processing';
}
export function arvanStreamStatus(word: unknown): 'live' | 'offline' | 'unknown' {
  const w = String(word ?? '').toLowerCase();
  if (['live', 'online', 'streaming', 'running'].includes(w)) return 'live';
  if (['offline', 'stopped', 'idle', 'waiting'].includes(w)) return 'offline';
  return 'unknown';
}

export class ArvanVideoAdapter implements VideoAdapter {
  readonly name = 'arvan';
  readonly mode = 'production' as const;
  readonly capabilities = ['vod', 'class-stream'] as const;
  private readonly fetchImpl: typeof fetch;
  constructor(private readonly o: ArvanOptions) {
    this.fetchImpl = o.fetchImpl ?? fetch;
  }

  private failure(code: ErrorCode, message: string, detail: string): DomainError {
    const e = new DomainError(code, message);
    e.cause = new Error(this.o.apiKey ? detail.split(this.o.apiKey).join('***') : detail);
    return e;
  }

  private async call(method: string, path: string, opts: { json?: unknown; body?: Buffer; headers?: Record<string, string>; timeoutMs?: number } = {}): Promise<{ headers: Headers; data: Json }> {
    if (!this.o.apiKey || !this.o.channelId) throw new DomainError('PROVIDER_NOT_CONFIGURED', 'video provider is not configured (ARVAN_API_KEY or ARVAN_VOD_CHANNEL_ID missing)');
    const timeoutMs = opts.timeoutMs ?? this.o.timeoutMs ?? 15_000;
    const signal = AbortSignal.timeout(timeoutMs);
    const what = `arvan ${method} ${path.split('?')[0]}`;
    let res: Response;
    let raw: string;
    try {
      const body = opts.json !== undefined ? JSON.stringify(opts.json) : opts.body;
      res = await this.fetchImpl(`${this.o.baseUrl.replace(/\/+$/, '')}${path}`, {
        method,
        headers: { Accept: 'application/json', Authorization: `${AUTH_PREFIX}${this.o.apiKey}`, ...(opts.json !== undefined ? { 'Content-Type': 'application/json' } : {}), ...opts.headers },
        ...(body !== undefined ? { body: body as BodyInit } : {}),
        redirect: 'error', // the key must not follow a redirect to another host
        signal,
      });
      raw = await res.text();
    } catch (e) {
      throw this.failure('PROVIDER_UNAVAILABLE', 'the video provider did not answer', signal.aborted ? `${what} timed out after ${timeoutMs}ms` : `${what} network error: ${(e as Error).message}`);
    }
    let parsed: Json = {};
    try {
      parsed = obj(JSON.parse(raw));
    } catch {
      /* empty or HTML body */
    }
    if (res.ok) return { headers: res.headers, data: obj(parsed['data']) };
    const fail = (code: ErrorCode) => this.failure(code, `the video provider answered ${res.status}`, `${what} returned ${res.status}: ${String(parsed['message'] ?? '').slice(0, 200)}`);
    if ([401, 402, 403].includes(res.status) || res.status >= 500) throw fail('PROVIDER_UNAVAILABLE');
    if (res.status === 429) throw fail('RATE_LIMITED');
    if (res.status === 404 || res.status === 410) throw fail('NOT_FOUND');
    if (res.status === 409) throw fail('CONFLICT');
    throw fail('VALIDATION_FAILED');
  }
  /** Deleting what is already gone is a success. */
  private async remove(path: string): Promise<void> {
    await this.call('DELETE', path).catch((e: unknown) => {
      if (!(e instanceof DomainError && e.code === 'NOT_FOUND')) throw e;
    });
  }
  private id(data: Json, what: string): string {
    const id = text(data['id']);
    if (!id) throw new DomainError('PROVIDER_UNAVAILABLE', `arvan returned no ${what} id`);
    return id;
  }
  private offset(headers: Headers): number {
    const raw = headers.get('upload-offset');
    if (!raw || !/^\d+$/.test(raw)) throw new DomainError('PROVIDER_UNAVAILABLE', 'arvan returned no upload offset');
    return Number(raw);
  }
  private files(id?: string) {
    return `/vod/2.0/channels/${encodeURIComponent(this.o.channelId ?? '')}/files${id === undefined ? '' : `/${encodeURIComponent(id)}`}`;
  }

  /** Event broadcasts have no Arvan stream behind them (CAST-001); only academy classes do. */
  async streamInfo() {
    return { status: 'unknown' as const, playbackUrl: null };
  }

  async createUpload(input: { filename: string; size: number; contentType: string }) {
    const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
    const { headers } = await this.call('POST', this.files(), {
      headers: { 'tus-resumable': '1.0.0', 'upload-length': String(input.size), 'upload-metadata': `filename ${b64(input.filename)},filetype ${b64(input.contentType)}` },
    });
    const uploadId = /([\w-]+)\/?(?:\?.*)?$/.exec(headers.get('location') ?? '')?.[1];
    if (!uploadId) throw new DomainError('PROVIDER_UNAVAILABLE', 'arvan returned no upload location');
    return { uploadId };
  }
  async uploadOffset(uploadId: string) {
    return this.offset((await this.call('HEAD', this.files(uploadId), { headers: { 'tus-resumable': '1.0.0' } })).headers);
  }
  async uploadChunk(input: { uploadId: string; offset: number; data: Buffer }) {
    const { headers } = await this.call('PATCH', this.files(input.uploadId), {
      body: input.data,
      headers: { 'tus-resumable': '1.0.0', 'upload-offset': String(input.offset), 'Content-Type': 'application/offset+octet-stream' },
      timeoutMs: this.o.chunkTimeoutMs ?? 120_000,
    });
    return { offset: this.offset(headers) };
  }

  async deleteUpload(uploadId: string) {
    await this.remove(`/vod/2.0/files/${encodeURIComponent(uploadId)}`);
  }
  async createVideo(input: { uploadId: string; title: string }) {
    const { data } = await this.call('POST', `/vod/2.0/channels/${encodeURIComponent(this.o.channelId ?? '')}/videos`, { json: { title: input.title, file_id: input.uploadId, convert_mode: 'auto' } });
    return { videoId: this.id(data, 'video') };
  }
  // unverified until the real-account test: the names of the response fields
  async videoInfo(videoId: string, viewerIp?: string) {
    const q = this.o.secureLink ? `?${new URLSearchParams({ secure_expire_time: String(Math.floor(Date.now() / 1000) + SECURE_LINK_SECONDS), ...(viewerIp ? { secure_ip: viewerIp } : {}) }).toString()}` : '';
    const { data } = await this.call('GET', `/vod/2.0/videos/${encodeURIComponent(videoId)}${q}`);
    const seconds = Number(obj(obj(data['file_info'])['general'])['duration']);
    return { status: arvanVideoStatus(data['status']), playerUrl: httpsUrl(data['player_url']), durationSeconds: seconds > 0 ? Math.round(seconds) : null };
  }
  async deleteVideo(videoId: string) {
    await this.remove(`/vod/2.0/videos/${encodeURIComponent(videoId)}`);
  }

  async createStream(input: { title: string; slug: string }) {
    const { data } = await this.call('POST', '/live/2.0/streams', {
      json: { title: input.title, slug: input.slug, mode: 'push', type: 'normal', fps: 30, convert_info: [{ audio_bitrate: 128, video_bitrate: 2500, resolution_width: 1280, resolution_height: 720 }] },
    });
    return { streamId: this.id(data, 'stream'), playerUrl: httpsUrl(data['player_url']) };
  }
  async classStream(streamId: string) {
    const { data } = await this.call('GET', `/live/2.0/streams/${encodeURIComponent(streamId)}`);
    return { status: arvanStreamStatus(data['status']), ingestUrl: text(data['input_url']), playerUrl: httpsUrl(data['player_url']) };
  }
  async deleteStream(streamId: string) {
    await this.remove(`/live/2.0/streams/${encodeURIComponent(streamId)}`);
  }

  async health(): Promise<ProviderHealth> {
    const base = { kind: 'video' as const, adapter: this.name, mode: this.mode, capabilities: [...this.capabilities], checkedAt: new Date().toISOString() };
    if (!this.o.apiKey || !this.o.channelId) return { ...base, status: 'unconfigured', detail: 'ARVAN_API_KEY or ARVAN_VOD_CHANNEL_ID is not set' };
    try {
      await this.call('GET', `/vod/2.0/channels/${encodeURIComponent(this.o.channelId)}`, { timeoutMs: 5000 });
      return { ...base, status: 'ok', detail: 'VOD channel reachable' };
    } catch (e) {
      return { ...base, status: 'down', detail: (((e as Error).cause ?? e) as Error).message };
    }
  }
}
