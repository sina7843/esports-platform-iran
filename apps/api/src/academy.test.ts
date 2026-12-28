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

  it('takes a video in raw chunks, from the teacher only, and shows it to students only', async () => {
    const teacher = await as(seedIds.organizer);
    const player = await as(seedIds.player);
    const id = (await app.inject({ method: 'POST', url: url('/courses'), headers: teacher, payload: { ...course, mode: 'offline' } })).json().id as string;
    const sid = (await app.inject({ method: 'POST', url: url(`/courses/${id}/sessions`), headers: teacher, payload: { title: 'جلسه ۱', kind: 'video' } })).json().id as string;
    await app.inject({ method: 'POST', url: url(`/courses/${id}/state`), headers: teacher, payload: { state: 'published' } });
    const at = url(`/sessions/${sid}/video`);
    const raw = { 'content-type': 'application/octet-stream' };
    const size = 8 * 1024 * 1024 + 5; // one full chunk, above the 1 MB default limit, and a short one
    const bytes = Buffer.alloc(size);
    bytes.write('ftypisom', 4);

    expect((await app.inject({ method: 'POST', url: at, headers: teacher, payload: { filename: 'a.exe', size, contentType: 'application/x-msdownload' } })).statusCode).toBe(400);
    const started = await app.inject({ method: 'POST', url: at, headers: teacher, payload: { filename: 'a.mp4', size, contentType: 'video/mp4' } });
    expect(started.json(), started.body).toEqual({ offset: 0, chunkBytes: 8 * 1024 * 1024 });
    const send = (offset: number, headers: Record<string, string>, payload: Buffer) => app.inject({ method: 'PATCH', url: `${at}?offset=${offset}`, headers: { ...headers, ...raw }, payload });
    expect((await send(0, { 'x-requested-with': 'fetch' }, bytes.subarray(0, 100))).statusCode).toBe(401);
    expect((await send(0, player, bytes.subarray(0, 100))).statusCode).toBe(403);
    expect((await send(0, teacher, bytes)).statusCode).toBe(413);
    const first = await send(0, teacher, bytes.subarray(0, 8 * 1024 * 1024));
    expect(first.json(), first.body).toEqual({ offset: 8 * 1024 * 1024 });
    const repeat = await send(0, teacher, bytes.subarray(0, 100));
    expect([repeat.statusCode, repeat.json().error.details]).toEqual([409, { offset: 8 * 1024 * 1024 }]);
    expect((await app.inject({ method: 'POST', url: `${at}/complete`, headers: teacher })).statusCode).toBe(412);
    expect((await send(8 * 1024 * 1024, teacher, bytes.subarray(8 * 1024 * 1024))).json()).toEqual({ offset: size });
    expect((await app.inject({ method: 'POST', url: `${at}/complete`, headers: teacher })).statusCode).toBe(200);

    const page = url(`/sessions/${sid}`);
    expect((await app.inject(page)).statusCode).toBe(401);
    expect((await app.inject({ url: page, headers: player })).statusCode).toBe(403);
    await app.inject({ method: 'POST', url: url(`/courses/${id}/enrollment`), headers: player });
    const seen = await app.inject({ url: page, headers: player });
    expect(seen.json()).toMatchObject({ canManage: false, video: { state: 'processing' } });
    expect(seen.headers['cache-control']).toBe('no-store');
    expect(seen.body).not.toMatch(/uploadId|videoId/);
    expect((await app.inject({ method: 'DELETE', url: at, headers: player })).statusCode).toBe(403);
    expect((await app.inject({ method: 'DELETE', url: at, headers: teacher })).statusCode).toBe(200);
    expect((await app.inject({ url: page, headers: player })).json().video).toBeNull();
  });

  it('runs a live class: key for the teacher only, chat for members, mute and hide by the teacher', async () => {
    const teacher = await as(seedIds.organizer);
    const player = await as(seedIds.player);
    const admin = await as(seedIds.admin);
    const id = (await app.inject({ method: 'POST', url: url('/courses'), headers: teacher, payload: course })).json().id as string;
    const sid = (await app.inject({ method: 'POST', url: url(`/courses/${id}/sessions`), headers: teacher, payload: { title: 'جلسه ۱', kind: 'live', startsAt: '2027-01-10T15:00:00.000Z' } })).json().id as string;
    await app.inject({ method: 'POST', url: url(`/courses/${id}/state`), headers: teacher, payload: { state: 'published' } });
    const step = async (name: string, headers: Record<string, string>) => (await app.inject({ method: 'POST', url: url(`/sessions/${sid}/live/${name}`), headers })).statusCode;
    const ingest = (headers: Record<string, string>) => app.inject({ url: url(`/sessions/${sid}/live/ingest`), headers });
    const room = `/api/v1/chat/rooms/${encodeURIComponent(`cls:${sid}`)}/messages`;
    const say = (headers: Record<string, string>, text: string) => app.inject({ method: 'POST', url: room, headers, payload: { text } });

    expect([await step('prepare', { 'x-requested-with': 'fetch' }), await step('prepare', player), await step('prepare', admin), await step('start', teacher)]).toEqual([401, 403, 403, 409]);
    expect(await step('prepare', teacher)).toBe(200);
    const key = await ingest(teacher);
    expect(key.json().ingestUrl, key.body).toMatch(/^rtmp:/);
    expect(key.headers['cache-control']).toBe('no-store');
    expect([(await ingest(player)).statusCode, (await ingest(admin)).statusCode]).toEqual([403, 403]);
    expect(await step('start', teacher)).toBe(200);

    expect((await say(player, 'سلام')).statusCode).toBe(403);
    await app.inject({ method: 'POST', url: url(`/courses/${id}/enrollment`), headers: player });
    const sent = await say(player, 'سلام');
    expect(sent.statusCode, sent.body).toBe(200);
    const seen = await app.inject({ url: url(`/sessions/${sid}`), headers: player });
    expect(seen.json()).toMatchObject({ live: { state: 'live' }, muted: false, canChat: true, course: { teacherId: seedIds.organizer } });
    expect((await app.inject({ url: url(`/sessions/${sid}`), headers: admin })).json()).toMatchObject({ canManage: true, canChat: false });
    expect(seen.body).not.toMatch(/rtmp:|streamId|mutedIds/);

    const feed = await app.inject({ url: `/api/v1/realtime/events?after=0&channels=${encodeURIComponent(`chat:cls:${sid}`)}`, headers: player });
    expect(feed.json().events.length).toBeGreaterThan(0);
    expect(feed.body).not.toContain('principalIds');

    const mute = (headers: Record<string, string>, payload: unknown) => app.inject({ method: 'POST', url: url(`/sessions/${sid}/mute`), headers, payload: payload as object });
    expect([(await mute(player, { principalId: seedIds.player, muted: true })).statusCode, (await mute(teacher, { principalId: seedIds.player })).statusCode, (await mute(teacher, { principalId: seedIds.player, muted: true })).statusCode]).toEqual([403, 400, 200]);
    const silenced = await say(player, 'باز');
    expect([silenced.statusCode, silenced.json().error.details]).toEqual([403, { reason: 'muted' }]);
    const list = (await app.inject({ url: room, headers: player })).json().items as { _id: string }[];
    const hide = async (headers: Record<string, string>) => (await app.inject({ method: 'POST', url: url(`/sessions/${sid}/messages/${list[0]!._id}/hide`), headers })).statusCode;
    expect([list.length, await hide(player), await hide(teacher)]).toEqual([1, 403, 200]);
    expect((await app.inject({ url: room, headers: player })).json().items).toMatchObject([{ text: '', removed: true }]);

    expect([await step('finish', player), await step('finish', teacher), await step('finish', teacher)]).toEqual([403, 200, 409]);
    expect((await ingest(teacher)).statusCode).toBe(409);
    expect((await say(teacher, 'دیر')).statusCode).toBe(409);
  });

  it('a class behind one shared address is counted per person, and visitors per address', async () => {
    const [referee, captain] = [await as(seedIds.referee), await as(seedIds.captain)];
    const remoteAddress = '203.0.113.90'; // not on the development allow-list
    const left = async (path: string, headers: Record<string, string> = {}) => Number((await app.inject({ url: `/api/v1${path}`, headers, remoteAddress })).headers['x-ratelimit-remaining']);
    const poll = '/realtime/events?after=0&channels=system&limit=1';
    expect([await left(poll, referee), await left(poll, referee), await left(poll, captain), await left(poll), await left(poll)]).toEqual([4999, 4998, 4999, 4999, 4998]);
    expect([await left('/academy/courses', referee), await left('/academy/courses', captain)]).toEqual([4999, 4998]); // every other route stays per address
  });
});
