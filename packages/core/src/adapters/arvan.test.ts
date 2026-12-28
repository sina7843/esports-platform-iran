import { describe, expect, it } from 'vitest';
import { ArvanVideoAdapter, arvanStreamStatus, arvanVideoStatus } from './arvan.js';

/** Contract test against a mocked fetch shaped like Arvan's OpenAPI files; NOT evidence about the live service. */
const KEY = 'TEST-KEY-0123456789abcdef';
type Call = { method: string; path: string; headers: Record<string, string>; body: unknown };
type Reply = { status?: number; body?: unknown; headers?: Record<string, string> } | 'hang' | 'throw';
function adapter(reply: (c: Call) => Reply, extra: Partial<ConstructorParameters<typeof ArvanVideoAdapter>[0]> = {}) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const c: Call = { method: init.method!, path: url.replace('https://arvan.test', ''), headers: init.headers as Record<string, string>, body: init.body };
    calls.push(c);
    const r = reply(c);
    if (r === 'throw') throw new TypeError(`fetch failed with ${KEY}`);
    if (r === 'hang') return new Promise((_ok, no) => init.signal!.addEventListener('abort', () => no(new DOMException('aborted', 'AbortError'))));
    const status = r.status ?? 200;
    return new Response(status === 204 ? null : JSON.stringify(r.body ?? {}), { status, headers: r.headers ?? {} });
  }) as unknown as typeof fetch;
  return { a: new ArvanVideoAdapter({ apiKey: KEY, channelId: 'ch-1', baseUrl: 'https://arvan.test/', secureLink: false, timeoutMs: 50, chunkTimeoutMs: 50, fetchImpl, ...extra }), calls };
}

describe('ArvanVideoAdapter', () => {
  it('uploads over tus: create, offset, chunk', async () => {
    const { a, calls } = adapter((c) => (c.method === 'POST' ? { status: 201, headers: { location: 'https://arvan.test/vod/2.0/channels/ch-1/files/f-1' } } : c.method === 'HEAD' ? { headers: { 'upload-offset': '4' } } : { status: 204, headers: { 'upload-offset': '7' } }));
    expect(await a.createUpload({ filename: 'درس ۱.mp4', size: 7, contentType: 'video/mp4' })).toEqual({ uploadId: 'f-1' });
    expect(await a.uploadOffset('f-1')).toBe(4);
    expect(await a.uploadChunk({ uploadId: 'f-1', offset: 4, data: Buffer.from('abc') })).toEqual({ offset: 7 });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['POST /vod/2.0/channels/ch-1/files', 'HEAD /vod/2.0/channels/ch-1/files/f-1', 'PATCH /vod/2.0/channels/ch-1/files/f-1']);
    const [name, type] = calls[0]!.headers['upload-metadata']!.split(',').map((p) => p.split(' '));
    expect([name![0], Buffer.from(name![1]!, 'base64').toString(), type![0], Buffer.from(type![1]!, 'base64').toString()]).toEqual(['filename', 'درس ۱.mp4', 'filetype', 'video/mp4']);
    expect(calls[0]!.headers).toMatchObject({ Authorization: `Apikey ${KEY}`, 'tus-resumable': '1.0.0', 'upload-length': '7' });
    expect(calls[2]!.headers).toMatchObject({ 'upload-offset': '4', 'Content-Type': 'application/offset+octet-stream' });
  });

  it('creates, reads and deletes a video; an unknown status and a non-https player are never trusted', async () => {
    let status = 'complete';
    let player = 'https://player.test/v';
    const { a, calls } = adapter((c) => (c.method === 'POST' ? { status: 201, body: { data: { id: 'v-1' } } } : { body: { data: { id: 'v-1', status, player_url: player, file_info: { general: { duration: 61.4 } } } } }));
    expect(await a.createVideo({ uploadId: 'f-1', title: 'جلسه' })).toEqual({ videoId: 'v-1' });
    expect(JSON.parse(String(calls[0]!.body))).toEqual({ title: 'جلسه', file_id: 'f-1', convert_mode: 'auto' });
    expect(await a.videoInfo('v-1')).toEqual({ status: 'ready', playerUrl: 'https://player.test/v', durationSeconds: 61 });
    status = 'something_new';
    player = 'javascript:alert(1)';
    expect(await a.videoInfo('v-1')).toMatchObject({ status: 'processing', playerUrl: null });
    await a.deleteVideo('v-1');
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE', path: '/vod/2.0/videos/v-1' });
    expect([arvanVideoStatus(undefined), arvanStreamStatus('new_word')]).toEqual(['processing', 'unknown']);
  });

  it('binds a secure link to the viewer address and an expiry', async () => {
    const { a, calls } = adapter(() => ({ body: { data: { status: 'complete' } } }), { secureLink: true });
    await a.videoInfo('v-1', '5.6.7.8');
    const q = new URL(`https://x${calls[0]!.path}`).searchParams;
    expect(q.get('secure_ip')).toBe('5.6.7.8');
    expect(Number(q.get('secure_expire_time'))).toBeGreaterThan(Date.now() / 1000 + 3600);
  });

  it('runs a class stream', async () => {
    const { a, calls } = adapter(() => ({ body: { data: { id: 's-1', status: 'live', input_url: 'rtmp://in.test/key', player_url: 'https://player.test/s' } } }));
    expect(await a.createStream({ title: 'کلاس', slug: 'cls1' })).toEqual({ streamId: 's-1', playerUrl: 'https://player.test/s' });
    expect(JSON.parse(String(calls[0]!.body))).toMatchObject({ slug: 'cls1', mode: 'push', type: 'normal', fps: 30 });
    expect(await a.classStream('s-1')).toEqual({ status: 'live', ingestUrl: 'rtmp://in.test/key', playerUrl: 'https://player.test/s' });
    await a.deleteStream('s-1');
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['POST /live/2.0/streams', 'GET /live/2.0/streams/s-1', 'DELETE /live/2.0/streams/s-1']);
  });

  it('maps every failure; the message is general, the detail is in the cause, and neither shows the key', async () => {
    const expected = { 401: 'PROVIDER_UNAVAILABLE', 402: 'PROVIDER_UNAVAILABLE', 403: 'PROVIDER_UNAVAILABLE', 500: 'PROVIDER_UNAVAILABLE', 404: 'NOT_FOUND', 409: 'CONFLICT', 429: 'RATE_LIMITED', 422: 'VALIDATION_FAILED' };
    for (const [status, code] of Object.entries(expected)) {
      const e = await adapter(() => ({ status: Number(status), body: { message: `bad ${KEY}` } })).a.videoInfo('vid-7').catch((x: unknown) => x);
      expect(e, status).toMatchObject({ code });
      expect((e as Error).message).not.toMatch(/vid-7|bad/);
      expect(((e as Error).cause as Error).message).toContain('vid-7');
      expect(((e as Error).cause as Error).message).not.toContain(KEY);
    }
    for (const r of ['throw', 'hang'] as const) {
      const e = await adapter(() => r).a.uploadChunk({ uploadId: 'f', offset: 0, data: Buffer.from('a') }).catch((x: unknown) => x);
      expect(e, r).toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
      expect(((e as Error).cause as Error).message).not.toContain(KEY);
    }
    await expect(adapter(() => ({ status: 404 })).a.deleteVideo('gone')).resolves.toBeUndefined();
    await expect(adapter(() => ({ status: 201, body: {} })).a.createVideo({ uploadId: 'f', title: 't' })).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    await expect(adapter(() => ({}), { apiKey: undefined }).a.uploadOffset('f')).rejects.toMatchObject({ code: 'PROVIDER_NOT_CONFIGURED' });
  });
});
