import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { DevVideoAdapter } from './dev.js';

describe('DevVideoAdapter', () => {
  it('appends in order, refuses a wrong offset, and another process sees the same state', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'esp-devvideo-'));
    const a = new DevVideoAdapter(dir);
    const { uploadId } = await a.createUpload({ size: 5 });
    expect(await a.uploadChunk({ uploadId, offset: 0, data: Buffer.from('abc') })).toEqual({ offset: 3 });
    await expect(a.uploadChunk({ uploadId, offset: 0, data: Buffer.from('abc') })).rejects.toMatchObject({ code: 'CONFLICT' });
    const other = new DevVideoAdapter(dir);
    expect(await other.uploadOffset(uploadId)).toBe(3);
    expect(await other.uploadChunk({ uploadId, offset: 3, data: Buffer.from('de') })).toEqual({ offset: 5 });
    await expect(a.uploadOffset('nope')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('ArvanCloud configuration', () => {
  const prod = { NODE_ENV: 'production', APP_SECRET: 'x'.repeat(40), TRUST_PROXY: 'true', PAYMENT_ADAPTER: 'none', SMS_ADAPTER: 'none', EMAIL_ADAPTER: 'none', VIDEO_ADAPTER: 'arvan', MAP_ADAPTER: 'none', SCANNER_ADAPTER: 'none' };
  const id = { ARVAN_API_KEY: 'TEST-KEY-0123456789', ARVAN_VOD_CHANNEL_ID: 'channel-0123' };
  it('production needs the key, the channel and https', () => {
    expect(() => loadConfig(prod)).toThrow(/ARVAN_API_KEY.*ARVAN_VOD_CHANNEL_ID/);
    expect(() => loadConfig({ ...prod, ...id, ARVAN_BASE_URL: 'http://napi.arvancloud.ir' })).toThrow(/https/);
    expect(loadConfig({ ...prod, ...id })).toMatchObject({ VIDEO_ADAPTER: 'arvan', ARVAN_SECURE_LINK: false });
  });
});
