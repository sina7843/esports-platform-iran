import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, unlink, appendFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { DomainError, type ProviderHealth } from '@esp/contracts';
import type { EmailAdapter, MapAdapter, PublisherAdapter, ScannerAdapter, SmsAdapter, SmsSendInput, StorageAdapter, VideoAdapter } from './types.js';

/**
 * Deterministic development doubles. They never contact a network, write their "outbound" messages to a
 * protected local inbox under DATA_DIR/dev-inbox (gitignored) and report `mode: development_double`.
 * They are NOT live integrations and production configuration refuses them.
 */
function health(kind: ProviderHealth['kind'], adapter: string, capabilities: string[], detail: string): ProviderHealth {
  return { kind, adapter, mode: 'development_double', status: 'ok', capabilities, detail, checkedAt: new Date().toISOString() };
}

async function appendInbox(dataDir: string, file: string, record: Record<string, unknown>): Promise<void> {
  const dir = join(dataDir, 'dev-inbox');
  await mkdir(dir, { recursive: true });
  await appendFile(join(dir, file), JSON.stringify({ at: new Date().toISOString(), ...record }) + '\n', 'utf8');
}

/** Reads the newest dev-inbox records for one recipient (`to`). Used only by the protected dev route; never in production. */
export async function readDevInbox(dataDir: string, file: 'sms.jsonl' | 'email.jsonl', to: string, limit = 10): Promise<Array<Record<string, unknown>>> {
  const raw = await readFile(join(dataDir, 'dev-inbox', file), 'utf8').catch(() => '');
  const rows: Array<Record<string, unknown>> = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line) continue;
    try {
      const r = JSON.parse(line) as Record<string, unknown>;
      if (r['to'] === to) rows.push(r);
    } catch {
      /* skip a torn line */
    }
  }
  return rows.slice(-limit).reverse();
}

export class DevSmsAdapter implements SmsAdapter {
  readonly name = 'dev-sms';
  readonly mode = 'development_double' as const;
  readonly capabilities = ['send', 'otp', 'inbox-file'] as const;
  constructor(private readonly dataDir: string) {}
  async health() {
    return health('sms', this.name, [...this.capabilities], 'test double: messages written to DATA_DIR/dev-inbox/sms.jsonl');
  }
  async send(input: SmsSendInput) {
    await appendInbox(this.dataDir, 'sms.jsonl', { ...input });
    return { status: 'sent' as const, providerRef: `sms_${input.idempotencyKey}` };
  }
}

export class DevEmailAdapter implements EmailAdapter {
  readonly name = 'dev-email';
  readonly mode = 'development_double' as const;
  readonly capabilities = ['send', 'inbox-file'] as const;
  constructor(private readonly dataDir: string) {}
  async health() {
    return health('email', this.name, [...this.capabilities], 'test double: messages written to DATA_DIR/dev-inbox/email.jsonl');
  }
  async send(input: { to: string; subject: string; text: string; html?: string; idempotencyKey: string }) {
    await appendInbox(this.dataDir, 'email.jsonl', { ...input });
    return { status: 'sent' as const, providerRef: `mail_${input.idempotencyKey}` };
  }
}

/** Local filesystem storage. Also valid for production when the host is inside Iran and the volume is backed up (13.1). */
export class LocalStorageAdapter implements StorageAdapter {
  readonly name = 'local-fs';
  readonly capabilities = ['put', 'get', 'delete', 'public-url', 'private-bucket'] as const;
  constructor(
    private readonly dataDir: string,
    private readonly publicBaseUrl: string,
    readonly mode: 'development_double' | 'production',
  ) {}
  private path(key: string, visibility: 'private' | 'public'): string {
    const base = resolve(this.dataDir, visibility === 'public' ? 'public-files' : 'private-files');
    const full = resolve(base, key);
    if (!full.startsWith(base + sep)) throw new DomainError('VALIDATION_FAILED', 'invalid storage key');
    return full;
  }
  async health() {
    const ok = existsSync(this.dataDir) || (await mkdir(this.dataDir, { recursive: true }).then(() => true).catch(() => false));
    return { kind: 'storage' as const, adapter: this.name, mode: this.mode, status: ok ? ('ok' as const) : ('down' as const), capabilities: [...this.capabilities], detail: `root=${resolve(this.dataDir)}`, checkedAt: new Date().toISOString() };
  }
  async put(key: string, data: Buffer, visibility: 'private' | 'public') {
    const p = this.path(key, visibility);
    await mkdir(resolve(p, '..'), { recursive: true });
    await writeFile(p, data, { mode: 0o600 });
  }
  async get(key: string, visibility: 'private' | 'public') {
    try {
      return await readFile(this.path(key, visibility));
    } catch {
      return null;
    }
  }
  async delete(key: string, visibility: 'private' | 'public') {
    await unlink(this.path(key, visibility)).catch(() => undefined);
  }
  publicUrl(key: string) {
    return `${this.publicBaseUrl}/api/v1/files/public/${key}`;
  }
}

export class DevVideoAdapter implements VideoAdapter {
  readonly name = 'dev-video';
  readonly mode = 'development_double' as const;
  readonly capabilities = ['stream-info', 'vod', 'class-stream'] as const;
  constructor(private readonly dataDir: string) {}
  async health() {
    return health('video', this.name, [...this.capabilities], 'test double: video bytes are counted and thrown away, nothing plays');
  }
  async streamInfo(streamKey: string) {
    return { status: 'unknown' as const, playbackUrl: null, streamKey } as { status: 'unknown'; playbackUrl: null };
  }

  /** Upload state lives in files because the API and the worker are separate processes. */
  private file(id: string) {
    return join(this.dataDir, 'dev-video', `${id.replace(/[^\w-]/g, '')}.json`);
  }
  private async upload(id: string): Promise<{ size: number; offset: number }> {
    const raw = await readFile(this.file(id), 'utf8').catch(() => null);
    if (raw === null) throw new DomainError('NOT_FOUND', 'upload not found');
    return JSON.parse(raw) as { size: number; offset: number };
  }
  async createUpload(input: { size: number }) {
    const uploadId = randomUUID();
    await mkdir(join(this.dataDir, 'dev-video'), { recursive: true });
    await writeFile(this.file(uploadId), JSON.stringify({ size: input.size, offset: 0 }));
    return { uploadId };
  }
  async uploadOffset(uploadId: string) {
    return (await this.upload(uploadId)).offset;
  }
  async uploadChunk(input: { uploadId: string; offset: number; data: Buffer }) {
    const u = await this.upload(input.uploadId);
    if (u.offset !== input.offset) throw new DomainError('CONFLICT', 'wrong offset');
    const offset = u.offset + input.data.length;
    if (offset > u.size) throw new DomainError('VALIDATION_FAILED', 'more bytes than announced');
    await writeFile(this.file(input.uploadId), JSON.stringify({ size: u.size, offset }));
    return { offset };
  }
  async deleteUpload(uploadId: string) {
    await this.deleteVideo(uploadId);
  }
  async createVideo(input: { uploadId: string }) {
    return { videoId: input.uploadId };
  }
  async videoInfo() {
    return { status: 'ready' as const, playerUrl: null, durationSeconds: null };
  }
  async deleteVideo(videoId: string) {
    await unlink(this.file(videoId)).catch(() => undefined);
  }
  async createStream(input: { slug: string }) {
    return { streamId: input.slug, playerUrl: null };
  }
  async classStream(streamId: string) {
    return { status: 'unknown' as const, ingestUrl: `rtmp://dev.invalid/live/${streamId}`, playerUrl: null };
  }
  async deleteStream() {}
}

export class DevMapAdapter implements MapAdapter {
  readonly name = 'dev-map';
  readonly mode = 'development_double' as const;
  readonly capabilities = ['geocode', 'static-map'] as const;
  async health() {
    return health('map', this.name, [...this.capabilities], 'test double: returns null; textual address is always shown (13.1)');
  }
  async geocode() {
    return null;
  }
  staticMapUrl() {
    return null;
  }
}

/** Publisher connectivity is a per-title documented exception; no double pretends availability. */
export class NoPublisherAdapter implements PublisherAdapter {
  readonly name = 'none';
  readonly mode = 'production' as const;
  readonly capabilities = [] as const;
  async health(): Promise<ProviderHealth> {
    return { kind: 'publisher', adapter: this.name, mode: this.mode, status: 'unconfigured', capabilities: [], detail: 'no publisher integration configured; manual authorized paths remain available (BASE-003, INTG-007)', checkedAt: new Date().toISOString() };
  }
  async availability(gameId: string) {
    return { status: 'unavailable' as const, detail: `no publisher connection for ${gameId}` };
  }
}

export class DevScannerAdapter implements ScannerAdapter {
  readonly name = 'dev-scanner';
  readonly mode = 'development_double' as const;
  readonly capabilities = ['eicar-detect'] as const;
  async health() {
    return health('scanner', this.name, [...this.capabilities], 'test double: only detects the EICAR test string; production must use ClamAV or an Iranian-hosted scanner');
  }
  async scan(data: Buffer) {
    const eicar = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
    if (data.includes(Buffer.from(eicar, 'latin1'))) return { verdict: 'infected' as const, detail: 'EICAR test signature' };
    return { verdict: 'skipped_dev' as const };
  }
}
