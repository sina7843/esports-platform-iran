import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { createContainer, runMigrations, type Container } from '@esp/core';
import Fastify from 'fastify';
import { buildApp } from './app.js';
import { smsWebhookRoutes } from './routes/sms-webhooks.js';

let container: Container;
let app: FastifyInstance;
const TOKEN = 'cb-token-0123456789abcdefghij';
const URL_OK = `/api/v1/sms/kavenegar/delivery/${TOKEN}`;

async function seedNotification(id: string, providerRef: string) {
  const now = new Date().toISOString();
  await container.c.notifications.insertOne({
    _id: id,
    principalId: 'usr_seed_player',
    category: 'system',
    title: 't',
    body: 'b',
    link: null,
    essential: false,
    count: 1,
    deliverAt: now,
    readAt: null,
    ackRequired: false,
    ackAt: null,
    channels: [{ channel: 'sms', status: 'sent', attempts: 1, nextAttemptAt: null, lastError: null, providerRef, sentAt: now, deliveredAt: null, reason: null }],
    createdAt: now,
  } as never);
}
const channel = async (id: string) => (await container.c.notifications.findOne({ _id: id }))!.channels[0]!;

beforeAll(async () => {
  const base = new URL(process.env['MONGO_URL'] ?? 'mongodb://127.0.0.1:27018/esports?directConnection=true');
  base.pathname = `/smshook_${Date.now().toString(36)}`;
  container = await createContainer({ serviceName: 'api-test', env: { ...process.env, NODE_ENV: 'test', APP_ENV: 'ci', MONGO_URL: base.toString(), DATA_DIR: mkdtempSync(join(tmpdir(), 'esp-sms-')), LOG_LEVEL: 'silent', RATE_LIMIT_MAX: '1000', KAVENEGAR_CALLBACK_TOKEN: TOKEN } });
  await runMigrations(container.dbh.db);
  app = await buildApp(container);
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await container.dbh.db.dropDatabase();
  await container.close();
});

describe('Kavenegar delivery webhook', () => {
  it('rejects a wrong or missing token with 404', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/v1/sms/kavenegar/delivery/wrong-token', payload: 'messageid=1&status=10', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/v1/sms/kavenegar/delivery/${TOKEN}x?messageid=1&status=10` })).statusCode).toBe(404);
  });

  it('marks a tracked notification SMS delivered from a form POST', async () => {
    await seedNotification('ntf_hook_1', '111222333');
    const res = await app.inject({ method: 'POST', url: URL_OK, payload: 'messageid=111222333&status=10', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    expect(res.statusCode).toBe(200);
    const ch = await channel('ntf_hook_1');
    expect(ch.status).toBe('delivered');
    expect(ch.deliveredAt).toBeTruthy();
  });

  it('marks undelivered from a GET query and ignores in-flight statuses', async () => {
    await seedNotification('ntf_hook_2', '444555666');
    expect((await app.inject({ method: 'GET', url: `${URL_OK}?messageid=444555666&status=4` })).statusCode).toBe(200);
    expect((await channel('ntf_hook_2')).status).toBe('sent');
    expect((await app.inject({ method: 'GET', url: `${URL_OK}?messageid=444555666&status=11` })).statusCode).toBe(200);
    const ch = await channel('ntf_hook_2');
    expect(ch.status).toBe('failed');
    expect(ch.lastError).toContain('11');
  });

  it('audits reports for untracked messages (OTP) and validates input', async () => {
    expect((await app.inject({ method: 'POST', url: URL_OK, payload: { messageid: '999000111', status: 10 } })).statusCode).toBe(200);
    const a = await container.c.audit.findOne({ action: 'sms.delivery_report', 'target.id': '999000111' });
    expect(a?.outcome).toBe('success');
    expect((await app.inject({ method: 'GET', url: `${URL_OK}?messageid=abc&status=10` })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: URL_OK })).statusCode).toBe(400);
  });

  it('keeps the callback token out of info-level request logs', async () => {
    const lines: string[] = [];
    const mini = Fastify({ logger: { level: 'info', stream: { write: (l: string) => void lines.push(l) } } });
    smsWebhookRoutes(mini, { c: {}, audit: {}, config: { KAVENEGAR_CALLBACK_TOKEN: TOKEN, LOG_LEVEL: 'info' } } as unknown as Container);
    mini.get('/other', async () => ({ ok: true }));
    expect((await mini.inject({ method: 'GET', url: `/sms/kavenegar/delivery/${TOKEN}` })).statusCode).toBe(400);
    await mini.inject({ method: 'GET', url: '/other' });
    await mini.close();
    expect(lines.join('')).toContain('/other'); // request logging stays on for ordinary routes
    expect(lines.join('')).not.toContain(TOKEN);
  });
});
