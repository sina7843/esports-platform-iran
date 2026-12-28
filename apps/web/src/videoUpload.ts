import { ApiClientError } from './api/client';

export interface UploadApi {
  start(f: { filename: string; size: number; contentType: string }): Promise<{ offset: number; chunkBytes: number }>;
  chunk(offset: number, data: Blob, signal: AbortSignal): Promise<{ offset: number }>;
  complete(): Promise<unknown>;
}
const RETRY_MS = [1000, 3000, 10_000, 30_000];
const TRANSIENT = ['NETWORK', 'PROVIDER_UNAVAILABLE', 'RATE_LIMITED', 'UNKNOWN'];

/** Sends the file in order. A dropped connection retries; a 409 continues from the offset the server reports. */
export async function uploadVideo(api: UploadApi, file: File, onProgress: (ratio: number) => void, signal: AbortSignal, wait = (ms: number) => new Promise<unknown>((r) => setTimeout(r, ms))): Promise<void> {
  const s = await api.start({ filename: file.name, size: file.size, contentType: file.type });
  let offset = s.offset;
  let failures = 0;
  onProgress(offset / file.size);
  while (offset < file.size) {
    signal.throwIfAborted();
    try {
      offset = (await api.chunk(offset, file.slice(offset, offset + s.chunkBytes), signal)).offset;
      failures = 0;
      onProgress(offset / file.size);
    } catch (e) {
      signal.throwIfAborted();
      const known = e instanceof ApiClientError ? e : null;
      const actual = known?.code === 'CONFLICT' ? (known.details as { offset?: number } | undefined)?.offset : undefined;
      if ((actual === undefined && !(known && TRANSIENT.includes(known.code))) || failures >= RETRY_MS.length) throw e;
      if (actual !== undefined) offset = actual;
      await wait(RETRY_MS[failures++]!);
    }
  }
  signal.throwIfAborted();
  await api.complete();
}
