import { describe, expect, it } from 'vitest';
import { ApiClientError, type ClientErrorCode } from './api/client';
import { uploadVideo } from './videoUpload';

const fail = (code: ClientErrorCode, details?: unknown) => new ApiClientError({ code, message: code, status: 0, details });
/** A provider that keeps the real offset; `script` replaces the answers of the first calls. */
function rig(opts: { from?: number; script?: Array<unknown> } = {}) {
  const file = new File(['0123456789'], 'a.mp4', { type: 'video/mp4' });
  const sent: number[] = [];
  const waits: number[] = [];
  const script = [...(opts.script ?? [])];
  const done = { completed: 0 };
  const ac = new AbortController();
  const api = {
    start: async () => ({ offset: opts.from ?? 0, chunkBytes: 4 }),
    chunk: async (offset: number, data: Blob) => {
      sent.push(offset);
      const e = script.shift();
      if (e) throw e;
      return { offset: offset + data.size };
    },
    complete: async () => void done.completed++,
  };
  const run = (onProgress: (r: number) => void = () => {}) => uploadVideo(api, file, onProgress, ac.signal, async (ms) => void waits.push(ms));
  return { sent, waits, done, ac, run };
}

describe('uploadVideo', () => {
  it('continues from the offset the server starts with', async () => {
    const r = rig({ from: 4 });
    const seen: number[] = [];
    await r.run((x) => seen.push(x));
    expect([r.sent, seen, r.done.completed]).toEqual([[4, 8], [0.4, 0.8, 1], 1]);
  });
  it('sends the same chunk again after a lost connection', async () => {
    const r = rig({ script: [undefined, fail('NETWORK')] });
    await r.run();
    expect([r.sent, r.waits]).toEqual([[0, 4, 4, 8], [1000]]);
  });
  it('follows the real offset of a 409', async () => {
    const r = rig({ script: [fail('CONFLICT', { offset: 8 })] });
    await r.run();
    expect(r.sent).toEqual([0, 8]);
  });
  it('stops at once on a refused file or a removed upload', async () => {
    for (const code of ['UNSUPPORTED_MEDIA_TYPE', 'CONFLICT'] as const) {
      const r = rig({ script: [fail(code)] });
      await expect(r.run()).rejects.toMatchObject({ code });
      expect([r.sent, r.done.completed]).toEqual([[0], 0]);
    }
  });
  it('gives up after four retries in a row', async () => {
    const r = rig({ script: Array.from({ length: 9 }, () => fail('NETWORK')) });
    await expect(r.run()).rejects.toMatchObject({ code: 'NETWORK' });
    expect(r.waits).toEqual([1000, 3000, 10_000, 30_000]);
  });
  it('a cancelled upload sends nothing more and is not completed', async () => {
    const r = rig();
    await expect(r.run((x) => { if (x > 0) r.ac.abort(); })).rejects.toMatchObject({ name: 'AbortError' });
    expect([r.sent, r.done.completed]).toEqual([[0], 0]);
  });
});
