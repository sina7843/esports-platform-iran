import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHmac, hkdfSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MongoClient } from 'mongodb';
import { testContainer, rid } from '../test/harness.js';
import { seedIds } from '../db/seed-ids.js';
import { newId } from '../ids.js';
import { appendTombstoneLog, createBackup, importTombstoneLog, pruneBackups, readManifest, restoreBackup, verifyBackup, type BackupManifest } from './backup.js';

/** Gap coverage for OPS-004/005: manifest integrity, missing files, restore refusals, path traversal, pruning, tombstones. */
const KEY = 'backup-gaps-key-0123456789-abcdefghijklmnop';
let t: Awaited<ReturnType<typeof testContainer>>;
let target: string;
let backupDir: string;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 9)]);
const freshDbUrl = () => {
  const u = new URL(t.config.MONGO_URL);
  u.pathname = `/test_restore_${newId().toLowerCase()}`;
  return u.toString();
};
const resign = (m: BackupManifest) => {
  const k = Buffer.from(hkdfSync('sha256', KEY, 'esp-backup-salt-v1', 'esp-backup-v1', 32));
  return { ...m, hmac: createHmac('sha256', k).update(JSON.stringify({ ...m, hmac: undefined })).digest('hex') };
};
/** Copies a backup directory so a test can damage it without affecting others. */
const copyDir = (src: string) => {
  const dst = mkdtempSync(join(tmpdir(), 'esp-bak-copy-'));
  const walk = (rel: string) => {
    for (const e of readdirSync(join(src, rel), { withFileTypes: true })) {
      const r = join(rel, e.name);
      if (e.isDirectory()) walk(r);
      else {
        mkdirSync(dirname(join(dst, r)), { recursive: true });
        writeFileSync(join(dst, r), readFileSync(join(src, r)));
      }
    }
  };
  walk('');
  return dst;
};

beforeAll(async () => {
  t = await testContainer({ seed: true });
  target = mkdtempSync(join(tmpdir(), 'esp-bak-gaps-'));
  await t.files.upload({ data: PNG, originalName: 'ev.png', declaredMime: 'image/png', visibility: 'private', scope: { type: 'event', id: seedIds.eventA }, retentionClass: 'dispute_evidence' }, { principalId: seedIds.referee, requestId: rid() });
  backupDir = (await createBackup(t, { targetDir: target, key: KEY, label: 'gaps' })).dir;
});
afterAll(async () => {
  await t.drop();
  rmSync(target, { recursive: true, force: true });
});

describe('backup creation', () => {
  it('refuses a target that contains the data directory', async () => {
    await expect(createBackup(t, { targetDir: dirname(t.config.DATA_DIR), key: KEY })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    await expect(createBackup(t, { targetDir: t.config.DATA_DIR, key: KEY })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  });

  it('records a successful run and includes stored file objects in the manifest', async () => {
    const m = await readManifest(backupDir, KEY);
    expect(m.format).toBe('esp-backup-v1');
    expect(m.files.some((f) => f.visibility === 'private')).toBe(true);
    expect(m.totals.files).toBe(m.files.length);
    expect(m.collections.every((c) => !c.name.startsWith('system.'))).toBe(true);
    const rec = await t.c.backups.findOne({ _id: m.id });
    expect(rec).toMatchObject({ ok: true, encrypted: true, target: 'gaps', error: null, documents: m.totals.documents });
    // the key never lands next to the data
    const manifestText = readFileSync(join(backupDir, 'manifest.json'), 'utf8');
    expect(manifestText).not.toContain(KEY);
  });
});

describe('verification', () => {
  it('a manifest edited after signing fails verification (e.g. a lowered document count)', async () => {
    const dir = copyDir(backupDir);
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as BackupManifest;
    m.collections[0]!.documents += 1;
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(m));
    const v = await verifyBackup(dir, KEY);
    expect(v.ok).toBe(false);
    expect(v.problems[0]).toMatch(/signature/);
  });

  it('a missing collection file and a missing stored file are both reported', async () => {
    const dir = copyDir(backupDir);
    const m = await readManifest(dir, KEY);
    rmSync(join(dir, m.collections[0]!.file));
    rmSync(join(dir, m.files[0]!.file));
    const v = await verifyBackup(dir, KEY);
    expect(v.ok).toBe(false);
    expect(v.problems).toContain(`hash mismatch: ${m.collections[0]!.file}`);
    expect(v.problems).toContain(`hash mismatch: ${m.files[0]!.file}`);
  });

  it('a missing manifest is a failed verification, not a crash', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'esp-bak-empty-'));
    const v = await verifyBackup(empty, KEY);
    expect(v).toMatchObject({ ok: false, collections: 0, documents: 0 });
  });

  it('a re-signed manifest with a wrong document count is caught by decrypting the data', async () => {
    const dir = copyDir(backupDir);
    const m = await readManifest(dir, KEY);
    const target0 = m.collections.find((c) => c.documents > 0)!;
    target0.documents += 5;
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(resign(m)));
    const v = await verifyBackup(dir, KEY);
    expect(v.ok).toBe(false);
    expect(v.problems.join(' ')).toContain(`count mismatch in ${target0.name}`);
  });
});

describe('restore refusals', () => {
  it('refuses to restore into a non-empty database', async () => {
    await expect(restoreBackup({ dir: backupDir, key: KEY, mongoUrl: t.config.MONGO_URL, dataDir: mkdtempSync(join(tmpdir(), 'esp-r-')) })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  });

  it('refuses a backup that fails verification and writes nothing to the target', async () => {
    const dir = copyDir(backupDir);
    const m = await readManifest(dir, KEY);
    rmSync(join(dir, m.collections[0]!.file));
    const url = freshDbUrl();
    await expect(restoreBackup({ dir, key: KEY, mongoUrl: url, dataDir: mkdtempSync(join(tmpdir(), 'esp-r-')) })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    const client = await new MongoClient(url).connect();
    try {
      expect(await client.db().listCollections().toArray()).toHaveLength(0);
    } finally {
      await client.close();
    }
  });

  it('a validly signed manifest with a path-traversal file key cannot write outside the data directory', async () => {
    const dir = copyDir(backupDir);
    const m = await readManifest(dir, KEY);
    m.files[0] = { ...m.files[0]!, key: '../../escaped.bin' };
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(resign(m)));
    const dataDir = join(mkdtempSync(join(tmpdir(), 'esp-r-')), 'a', 'b');
    const url = freshDbUrl();
    await expect(restoreBackup({ dir, key: KEY, mongoUrl: url, dataDir })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(existsSync(join(dataDir, 'escaped.bin'))).toBe(false);
    expect(existsSync(join(dataDir, '..', 'escaped.bin'))).toBe(false);
    const client = await new MongoClient(url).connect();
    await client.db().dropDatabase();
    await client.close();
  });

  it('a full restore into an empty database reproduces counts, indexes and file bytes', async () => {
    const url = freshDbUrl();
    const dataDir = mkdtempSync(join(tmpdir(), 'esp-r-'));
    const r = await restoreBackup({ dir: backupDir, key: KEY, mongoUrl: url, dataDir });
    const m = await readManifest(backupDir, KEY);
    expect(r).toMatchObject({ collections: m.collections.length, documents: m.totals.documents, files: m.files.length });
    const client = await new MongoClient(url).connect();
    try {
      const db = client.db();
      expect(await db.collection('principals').countDocuments()).toBe(m.collections.find((c) => c.name === 'principals')!.documents);
      const idx = await db.collection('team_memberships').indexes();
      expect(idx.some((i) => i.name === 'uniq_active_membership' && i.unique)).toBe(true);
      const f = m.files[0]!;
      expect(readFileSync(join(dataDir, `${f.visibility}-files`, f.key)).equals(PNG)).toBe(true);
    } finally {
      await client.db().dropDatabase();
      await client.close();
    }
  }, 60_000);
});

describe('pruning and tombstones', () => {
  it('prune keeps the newest N bak_ directories and ignores unrelated folders', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'esp-prune-'));
    for (const n of ['bak_20260101000000_a', 'bak_20260201000000_b', 'bak_20260301000000_c', 'notes']) mkdirSync(join(dir, n));
    expect(await pruneBackups(dir, 2)).toBe(1);
    expect(readdirSync(dir).sort()).toEqual(['bak_20260201000000_b', 'bak_20260301000000_c', 'notes']);
    expect(await pruneBackups(dir, 5)).toBe(0);
    expect(await pruneBackups(join(dir, 'missing'), 1)).toBe(0);
  });

  it('tombstone log is a no-op without a target, and import is idempotent', async () => {
    const cfg = t.config as { BACKUP_TARGET_DIR?: string | undefined };
    const prev = cfg.BACKUP_TARGET_DIR;
    try {
      cfg.BACKUP_TARGET_DIR = undefined;
      await appendTombstoneLog(t, { kind: 'file', ref: 'fil_none', at: new Date().toISOString(), reason: 'x' });
      const tdir = mkdtempSync(join(tmpdir(), 'esp-tomb-'));
      cfg.BACKUP_TARGET_DIR = tdir;
      await appendTombstoneLog(t, { kind: 'principal', ref: 'usr_gone', at: new Date().toISOString(), reason: 'account deleted' });
      await appendTombstoneLog(t, { kind: 'file', ref: 'fil_gone', at: new Date().toISOString(), reason: 'retention' });
      expect(await importTombstoneLog(t, tdir)).toBe(2);
      expect(await importTombstoneLog(t, tdir)).toBe(0);
      expect(await t.c.tombstones.countDocuments({ _id: { $in: ['principal:usr_gone', 'file:fil_gone'] } })).toBe(2);
      expect(await importTombstoneLog(t, join(tdir, 'nope'))).toBe(0);
    } finally {
      cfg.BACKUP_TARGET_DIR = prev;
    }
  });
});
