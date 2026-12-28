import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { SITE_SCOPE } from '@esp/contracts';
import { createContainer, runMigrations, seedDatabase, seedIds, type Container } from '@esp/core';
import { buildApp } from './app.js';

let container: Container;
let app: FastifyInstance;
const DEV_CODE = 'api-academy-dev-code';
const cookies = new Map<string, string>();
async function as(principalId: string): Promise<Record<string, string>> {
  if (!cookies.has(principalId)) {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/dev-session', payload: { principalId, devCode: DEV_CODE } });
    expect(res.statusCode).toBe(200);
    cookies.set(principalId, `esp_session=${res.cookies.find((c) => c.name === 'esp_session')!.value}`);
  }
  return { cookie: cookies.get(principalId)!, 'x-requested-with': 'fetch' };
}
beforeAll(async () => {
  const base = new URL(process.env['MONGO_URL'] ?? 'mongodb://127.0.0.1:27018/esports?directConnection=true');
  base.pathname = `/apitestac_${Date.now().toString(36)}`;
  container = await createContainer({ serviceName: 'api-academy-test', env: { ...process.env, NODE_ENV: 'test', APP_ENV: 'ci', MONGO_URL: base.toString(), DATA_DIR: mkdtempSync(join(tmpdir(), 'esp-apiac-')), LOG_LEVEL: 'silent', AUTH_DEV_LOGIN_ENABLED: 'true', AUTH_DEV_CODE: DEV_CODE, RATE_LIMIT_MAX: '5000', PUBLIC_WEB_ORIGIN: 'http://localhost:5173' } });
  await runMigrations(container.dbh.db);
  await seedDatabase(container.c, container.acl);
  await container.acl.grant({ principalId: seedIds.organizer, role: 'teacher', scope: SITE_SCOPE, expiresAt: null, reason: 'test' }, { principalId: seedIds.admin, requestId: 'req_test' });
  app = await buildApp(container);
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await container.dbh.db.dropDatabase();
  await container.close();
});

const course = { title: 'آموزش CS2', description: 'از صفر تا رقابت', mode: 'online' };
const url = (p: string) => `/api/v1/academy${p}`;

describe('academy over HTTP', () => {
  it('a teacher publishes a course, a player enrolls and withdraws, and visitors only see the public part', async () => {
    const teacher = await as(seedIds.organizer);
    const player = await as(seedIds.player);
    expect((await app.inject({ method: 'POST', url: url('/courses'), headers: player, payload: course })).statusCode).toBe(403);
    const made = await app.inject({ method: 'POST', url: url('/courses'), headers: teacher, payload: course });
    expect(made.statusCode, made.body).toBe(200);
    const id = made.json().id as string;

    expect((await app.inject(url(`/courses/${id}`))).statusCode).toBe(404); // draft
    expect((await app.inject({ method: 'POST', url: url(`/courses/${id}/sessions`), headers: teacher, payload: { title: 'جلسه ۱', kind: 'live' } })).statusCode).toBe(400);
    const s = await app.inject({ method: 'POST', url: url(`/courses/${id}/sessions`), headers: teacher, payload: { title: 'جلسه ۱', kind: 'live', startsAt: '2027-01-10T15:00:00.000Z' } });
    expect(s.statusCode, s.body).toBe(200);
    expect((await app.inject({ method: 'POST', url: url(`/courses/${id}/state`), headers: teacher, payload: { state: 'published' } })).statusCode).toBe(200);

    const list = await app.inject(url('/courses'));
    expect(list.json().items.map((c: { id: string }) => c.id)).toContain(id);
    const pub = await app.inject(url(`/courses/${id}`));
    expect(pub.json()).toMatchObject({ enrolled: false, canManage: false, sessions: [{ title: 'جلسه ۱', liveState: 'idle' }] });
    expect(pub.body).not.toMatch(/playerUrl|ingest|streamId/);

    expect((await app.inject({ method: 'POST', url: url(`/courses/${id}/enrollment`) })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: url(`/courses/${id}/enrollment`), headers: player })).statusCode).toBe(200);
    expect((await app.inject({ url: url('/my-courses'), headers: player })).json().items).toHaveLength(1);
    expect((await app.inject({ method: 'DELETE', url: url(`/courses/${id}/enrollment`), headers: player })).statusCode).toBe(200);
    expect((await app.inject({ url: url('/my-courses'), headers: player })).json().items).toHaveLength(0);
  });

  it('a partial edit keeps the rest, and a player cannot open the teacher list or edit', async () => {
    const teacher = await as(seedIds.organizer);
    const player = await as(seedIds.player);
    const id = (await app.inject({ method: 'POST', url: url('/courses'), headers: teacher, payload: { ...course, capacity: 7 } })).json().id as string;
    const e = await app.inject({ method: 'PATCH', url: url(`/courses/${id}`), headers: teacher, payload: { title: 'عنوان تازه', expectedVersion: 0 } });
    expect(e.json(), e.body).toMatchObject({ title: 'عنوان تازه', capacity: 7 });
    expect((await app.inject({ method: 'PATCH', url: url(`/courses/${id}`), headers: player, payload: { title: 'نفوذ', expectedVersion: 1 } })).statusCode).toBe(403);
    expect((await app.inject({ url: url('/teaching'), headers: player })).statusCode).toBe(403);
    expect((await app.inject({ url: url('/teaching'), headers: teacher })).json().items.length).toBeGreaterThan(0);
  });
});
