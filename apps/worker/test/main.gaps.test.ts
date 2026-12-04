import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContainer, runMigrations, type Container } from '@esp/core';

/**
 * Black-box tests of the worker process (src/main.ts): `--once` drain, the long-running outbox loop, the health
 * endpoint and fail-closed startup. Each run uses its own database on the MONGO_URL replica set.
 * Not wired into `pnpm test` (apps/worker has no test script); run with:
 *   pnpm --filter @esp/core exec vitest run --root ../../apps/worker
 */
const workerDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const base = process.env['MONGO_URL'] ?? 'mongodb://127.0.0.1:27018/esports?directConnection=true';
const dbUrl = (() => {
  const u = new URL(base);
  u.pathname = `/test_worker_${Date.now().toString(36)}_${process.pid}`;
  return u.toString();
})();
const port = 20000 + (process.pid % 20000);
const env = (extra: Record<string, string> = {}) => ({
  ...process.env,
  NODE_ENV: 'test',
  APP_ENV: 'ci',
  MONGO_URL: dbUrl,
  DATA_DIR: mkdtempSync(join(tmpdir(), 'esp-worker-')),
  LOG_LEVEL: 'silent',
  HOST: '127.0.0.1',
  PORT: String(port),
  OUTBOX_POLL_MS: '50',
  ...extra,
});

function runWorker(args: string[], extraEnv: Record<string, string> = {}): ChildProcess {
  return spawn(process.execPath, ['--import', 'tsx', 'src/main.ts', ...args], { cwd: workerDir, env: env(extraEnv), stdio: ['ignore', 'pipe', 'pipe'] });
}
function exitOf(p: ChildProcess, timeoutMs = 60_000): Promise<{ code: number | null; stderr: string }> {
  let stderr = '';
  p.stderr?.on('data', (d) => (stderr += String(d)));
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { p.kill(); reject(new Error(`worker did not exit; stderr: ${stderr}`)); }, timeoutMs);
    p.on('exit', (code) => { clearTimeout(t); resolve({ code, stderr }); });
  });
}
async function waitFor<T>(fn: () => Promise<T | undefined>, timeoutMs = 30_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try { const v = await fn(); if (v !== undefined) return v; } catch { /* not ready yet */ }
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 200));
  }
}

const actor = { principalId: 'usr_test', kind: 'system' as const };
let ct: Container;
beforeAll(async () => {
  ct = await createContainer({ serviceName: 'worker-test', workerId: 'worker-test', env: env() });
  await runMigrations(ct.dbh.db);
}, 60_000);
afterAll(async () => {
  await ct.dbh.db.dropDatabase();
  await ct.close();
});

describe('worker --once', () => {
  it('drains every pending outbox record and exits 0', async () => {
    const a = await ct.outbox.append({ type: 'test.worker.once', aggregate: { type: 'x', id: 'a' }, aggregateVersion: 0, actor, payload: {}, correlationId: 'req_once_a' });
    const b = await ct.outbox.append({ type: 'test.worker.once', aggregate: { type: 'x', id: 'b' }, aggregateVersion: 0, actor, payload: { fa: 'رویداد' }, correlationId: 'req_once_b' });
    const { code, stderr } = await exitOf(runWorker(['--once']));
    expect(code, stderr).toBe(0);
    const docs = await ct.c.outbox.find({ _id: { $in: [a._id, b._id] } }).toArray();
    expect(docs.map((d) => d.status)).toEqual(['done', 'done']);
    expect(docs.every((d) => d.leaseOwner === null)).toBe(true);
  }, 90_000);
});

describe('worker long-running mode', () => {
  let proc: ChildProcess;
  const health = `http://127.0.0.1:${port + 1}`;
  beforeAll(async () => {
    proc = runWorker([]);
    await waitFor(async () => ((await fetch(`${health}/health/live`)).ok ? true : undefined), 60_000);
  }, 90_000);
  afterAll(() => { proc.kill(); });

  it('serves liveness, readiness with outbox stats, and 404 for anything else', async () => {
    const live = await fetch(`${health}/health/live`);
    expect(live.status).toBe(200);
    expect(await live.json()).toEqual({ status: 'ok' });

    const ready = await fetch(`${health}/health/ready`);
    expect(ready.status).toBe(200);
    const body = (await ready.json()) as { status: string; outbox: Record<string, number> };
    expect(body.status).toBe('ok');
    expect(typeof body.outbox).toBe('object');

    expect((await fetch(`${health}/api/events`)).status).toBe(404);
  });

  it('dispatches an event appended while running (outbox consumer loop)', async () => {
    const ev = await ct.outbox.append({ type: 'test.worker.live', aggregate: { type: 'x', id: 'live' }, aggregateVersion: 0, actor, payload: {}, correlationId: 'req_live' });
    const done = await waitFor(async () => {
      const d = await ct.c.outbox.findOne({ _id: ev._id });
      return d?.status === 'done' ? d : undefined;
    });
    expect(done.processedAt).not.toBeNull();
    const ready = (await (await fetch(`${health}/health/ready`)).json()) as { outbox: Record<string, number> };
    expect(ready.outbox['done']).toBeGreaterThanOrEqual(1);
  }, 40_000);

  // Windows has no catchable SIGTERM for child processes (kill() terminates hard), so graceful shutdown is POSIX-only here.
  it.skipIf(process.platform === 'win32')('SIGTERM shuts down cleanly with exit code 0 and closes the health port', async () => {
    const exited = exitOf(proc, 30_000);
    proc.kill('SIGTERM');
    const { code } = await exited;
    expect(code).toBe(0);
    await expect(fetch(`${health}/health/live`)).rejects.toThrow();
  }, 40_000);
});

describe('worker startup fails closed', () => {
  it('refuses to start with production config that still uses development doubles', async () => {
    const { code, stderr } = await exitOf(runWorker(['--once'], { NODE_ENV: 'production', APP_ENV: 'production', PAYMENT_ADAPTER: 'dev' }));
    expect(code).not.toBe(0);
    expect(stderr).toContain('Production configuration blocked');
  }, 60_000);

  it('refuses to start with an invalid configuration value', async () => {
    const { code, stderr } = await exitOf(runWorker(['--once'], { OUTBOX_POLL_MS: '5' }));
    expect(code).not.toBe(0);
    expect(stderr).toContain('OUTBOX_POLL_MS');
  }, 60_000);
});
