import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { createContainer, runMigrations, seedDatabase, seedIds, type Container } from '@esp/core';
import { clause, preparePublishable } from '@esp/core/testing';
import { buildApp } from './app.js';

/** Tournament (event) creation from the organizer panel: POST /events → discipline → stage → publish/schedule. */
let container: Container;
let app: FastifyInstance;
const DEV_CODE = 'api-tcreate-dev-code';
const cookies = new Map<string, string>();
async function as(principalId: string): Promise<Record<string, string>> {
  if (!cookies.has(principalId)) {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/dev-session', payload: { principalId, devCode: DEV_CODE } });
    expect(res.statusCode).toBe(200);
    cookies.set(principalId, `esp_session=${res.cookies.find((c) => c.name === 'esp_session')!.value}`);
  }
  return { cookie: cookies.get(principalId)!, 'x-requested-with': 'fetch' };
}
const call = async (who: string | null, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1${url}`, ...(who ? { headers: await as(who) } : {}), ...(payload ? { payload } : {}) });

const hours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
let n = 0;
const eventBody = (over: Record<string, unknown> = {}) => ({
  organizerOrgId: seedIds.orgA,
  name: 'جام قهرمانی دانشگاه‌های ایران ۱۴۰۵',
  slug: `tc-${Date.now().toString(36)}-${n++}`,
  startsAt: hours(4),
  endsAt: hours(8),
  description: 'توضیحات فارسی با عدد ۱۲۳ و English mix',
  cancellationTerms: 'شرایط لغو (TEST ONLY)',
  disputeTerms: 'شرایط اعتراض (TEST ONLY)',
  ...over,
});
const disciplineBody = (pkg: string) => ({ name: 'بخش انفرادی', gameId: 'game_seed_synthetic', gameVersion: 'test', platform: 'pc', mode: '5v5', rulesPackageId: pkg, participantKind: 'player', capacity: 16, registrationClosesAt: hours(2) });

beforeAll(async () => {
  const base = new URL(process.env['MONGO_URL'] ?? 'mongodb://127.0.0.1:27018/esports?directConnection=true');
  base.pathname = `/apitcreate_${Date.now().toString(36)}`;
  container = await createContainer({ serviceName: 'api-tcreate-test', env: { ...process.env, NODE_ENV: 'test', APP_ENV: 'ci', MONGO_URL: base.toString(), DATA_DIR: mkdtempSync(join(tmpdir(), 'esp-apitc-')), LOG_LEVEL: 'silent', AUTH_DEV_LOGIN_ENABLED: 'true', AUTH_DEV_CODE: DEV_CODE, RATE_LIMIT_MAX: '5000' } });
  await runMigrations(container.dbh.db);
  await seedDatabase(container.c, container.acl);
  app = await buildApp(container);
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await container.dbh.db.dropDatabase();
  await container.close();
});

describe('tournament creation over HTTP', () => {
  it('organizer creates a Persian-titled draft, adds a discipline and a stage, publishes, and it appears in the public listing', async () => {
    const pkg = await preparePublishable(container, [clause('roster.min', 1)]);
    const body = eventBody();
    const res = await call(seedIds.organizer, 'POST', '/events', body);
    expect(res.statusCode).toBe(201);
    const ev = res.json();
    expect(ev).toMatchObject({ name: body.name, slug: body.slug, state: 'draft', visibility: 'public', timeZone: 'Asia/Tehran', organizerOrgId: seedIds.orgA, version: 0, startsAt: body.startsAt, endsAt: body.endsAt });

    // persisted document: Persian text is stored byte-exact (no normalization/mojibake) and defaults applied
    const doc = await container.c.events.findOne({ _id: ev.id });
    expect(doc!.name).toBe(body.name);
    expect(doc!.config.description).toBe(body.description);
    expect(doc!.config.language).toBe('fa');
    expect(doc!.config.presence).toBe('online');
    expect(doc!.createdBy).toBe(seedIds.organizer);
    expect(await container.c.audit.findOne({ action: 'event.create', 'target.id': ev.id, actorPrincipalId: seedIds.organizer, outcome: 'success' })).toBeTruthy();

    // duplicate slug is a conflict
    expect((await call(seedIds.organizer, 'POST', '/events', { ...body, name: 'دیگر' })).statusCode).toBe(409);

    // optimistic concurrency: a stale expectedVersion is rejected
    const up = await call(seedIds.organizer, 'PATCH', `/events/${ev.id}`, { name: 'جام قهرمانی (ویرایش)', expectedVersion: 0 });
    expect(up.statusCode).toBe(200);
    expect(up.json().version).toBe(1);
    const stale = await call(seedIds.organizer, 'PATCH', `/events/${ev.id}`, { name: 'رقیب', expectedVersion: 0 });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('VERSION_CONFLICT');
    expect((await container.c.events.findOne({ _id: ev.id }))!.name).toBe('جام قهرمانی (ویرایش)');

    // not publishable yet: no discipline
    const pre = await call(seedIds.organizer, 'GET', `/events/${ev.id}/publish-check`);
    expect(pre.json().ok).toBe(false);
    expect(pre.json().problems.map((p: { code: string }) => p.code)).toContain('disciplines');
    expect((await call(seedIds.organizer, 'POST', `/events/${ev.id}/publish`)).statusCode).toBe(412);

    const d = await call(seedIds.organizer, 'POST', `/events/${ev.id}/disciplines`, disciplineBody(pkg));
    expect(d.statusCode).toBe(201);
    expect(d.json()).toMatchObject({ eventId: ev.id, name: 'بخش انفرادی', gameId: 'game_seed_synthetic', rulesFrozen: false });
    const st = await call(seedIds.organizer, 'POST', `/disciplines/${d.json().id}/stages`, { name: 'مرحله گروهی', order: 1, format: 'round_robin' });
    expect(st.statusCode).toBe(201);
    expect(st.json()).toMatchObject({ disciplineId: d.json().id, name: 'مرحله گروهی', order: 1, state: 'planned' });
    // same order in the same discipline is a conflict; dependency on a non-earlier stage is rejected
    expect((await call(seedIds.organizer, 'POST', `/disciplines/${d.json().id}/stages`, { name: 'تکراری', order: 1, format: 'swiss' })).statusCode).toBe(409);
    expect((await call(seedIds.organizer, 'POST', `/disciplines/${d.json().id}/stages`, { name: 'وابسته', order: 2, format: 'single_elim', dependsOnStageIds: ['stg_missing'] })).statusCode).toBe(400);

    const manage = await call(seedIds.organizer, 'GET', `/events/${ev.id}/manage`);
    expect(manage.statusCode).toBe(200);
    expect(manage.json().disciplines).toHaveLength(1);
    expect(manage.json().stages).toHaveLength(1);
    expect(manage.json().publishCheck.problems).toEqual([]);

    // draft is not public
    expect((await call(null, 'GET', '/events?limit=100')).json().items.map((x: { id: string }) => x.id)).not.toContain(ev.id);
    expect((await call(seedIds.player, 'POST', `/events/${ev.id}/publish`)).statusCode).toBe(403);

    const pub = await call(seedIds.organizer, 'POST', `/events/${ev.id}/publish`);
    expect(pub.statusCode).toBe(200);
    expect(pub.json().state).toBe('published');
    expect(await container.c.audit.findOne({ action: 'event.publish', 'target.id': ev.id })).toBeTruthy();
    expect((await container.c.disciplines.findOne({ _id: d.json().id }))!.rulesSnapshot).toBeTruthy();

    const list = await call(null, 'GET', '/events?limit=100');
    const listed = list.json().items.find((x: { id: string }) => x.id === ev.id);
    expect(listed).toBeTruthy();
    expect(listed.name).toBe('جام قهرمانی (ویرایش)');
    const detail = await call(null, 'GET', `/events/${ev.id}`);
    expect(detail.statusCode).toBe(200);
    expect(detail.json().disciplines[0].stages).toHaveLength(1);

    // after publication stages and competitive terms are frozen
    expect((await call(seedIds.organizer, 'POST', `/disciplines/${d.json().id}/stages`, { name: 'دیر', order: 2, format: 'swiss' })).statusCode).toBe(412);
    expect((await call(seedIds.organizer, 'PATCH', `/events/${ev.id}`, { startsAt: hours(10), expectedVersion: pub.json().version })).statusCode).toBe(412);
  });

  it('organizer schedules publication of a ready draft (EVT-006)', async () => {
    const pkg = await preparePublishable(container, [clause('roster.min', 1)]);
    const ev = (await call(seedIds.organizer, 'POST', '/events', eventBody())).json();
    await call(seedIds.organizer, 'POST', `/events/${ev.id}/disciplines`, disciplineBody(pkg));
    const version = (await call(seedIds.organizer, 'GET', `/events/${ev.id}/manage`)).json().event.version as number;
    expect((await call(seedIds.organizer, 'POST', `/events/${ev.id}/schedule`, { publishAt: hours(-1), expectedVersion: version })).statusCode).toBe(400);
    expect((await call(seedIds.organizer, 'POST', `/events/${ev.id}/schedule`, { publishAt: hours(1), expectedVersion: version + 5 })).statusCode).toBe(409);
    const s = await call(seedIds.organizer, 'POST', `/events/${ev.id}/schedule`, { publishAt: hours(1), expectedVersion: version });
    expect(s.statusCode).toBe(200);
    expect(s.json().state).toBe('draft');
    expect(s.json().config.publishAt).toBeTruthy();
    expect(await container.c.audit.findOne({ action: 'event.schedule', 'target.id': ev.id })).toBeTruthy();
  });

  it('validation errors: missing/short title, bad slug, malformed dates', async () => {
    const { name: _n, ...noName } = eventBody();
    void _n;
    const missing = await call(seedIds.organizer, 'POST', '/events', noName);
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error.code).toBe('VALIDATION_FAILED');
    expect(JSON.stringify(missing.json().error.details)).toContain('name');
    expect((await call(seedIds.organizer, 'POST', '/events', eventBody({ name: 'ج' }))).statusCode).toBe(400);
    expect((await call(seedIds.organizer, 'POST', '/events', eventBody({ slug: 'اسلاگ فارسی' }))).statusCode).toBe(400);
    expect((await call(seedIds.organizer, 'POST', '/events', eventBody({ startsAt: 'not-a-date' }))).statusCode).toBe(400);
    expect((await call(seedIds.organizer, 'POST', '/events', eventBody({ startsAt: '1405-01-01T10:00:00Z' }))).statusCode).not.toBe(500);
    expect((await call(seedIds.organizer, 'POST', '/events', eventBody({ organizerOrgId: '' }))).statusCode).toBe(400);
    const bad = eventBody();
    const d = (await call(seedIds.organizer, 'POST', '/events', bad)).json();
    expect((await call(seedIds.organizer, 'POST', `/events/${d.id}/disciplines`, { ...disciplineBody('rpk_x'), registrationOpensAt: hours(3), registrationClosesAt: hours(2) })).statusCode).toBe(400);
  });

  it('rejects an event whose end is before its start, on create and on update against stored values', async () => {
    const res = await call(seedIds.organizer, 'POST', '/events', eventBody({ startsAt: hours(8), endsAt: hours(4) }));
    expect(res.statusCode).toBe(400);
    expect(JSON.stringify(res.json().error.details)).toContain('endsAt');
    const ev = (await call(seedIds.organizer, 'POST', '/events', eventBody())).json();
    // only endsAt is sent; the stored startsAt (+4h) makes +2h invalid
    expect((await call(seedIds.organizer, 'PATCH', `/events/${ev.id}`, { endsAt: hours(2), expectedVersion: 0 })).statusCode).toBe(400);
    expect((await call(seedIds.organizer, 'PATCH', `/events/${ev.id}`, { startsAt: hours(9), expectedVersion: 0 })).statusCode).toBe(400);
    expect((await call(seedIds.organizer, 'PATCH', `/events/${ev.id}`, { endsAt: hours(12), expectedVersion: 0 })).statusCode).toBe(200);
  });

  it('a partial PATCH keeps the fields it does not mention', async () => {
    const body = eventBody();
    const ev = (await call(seedIds.organizer, 'POST', '/events', body)).json();
    expect((await call(seedIds.organizer, 'PATCH', `/events/${ev.id}`, { name: 'فقط نام', expectedVersion: 0 })).statusCode).toBe(200);
    const doc = await container.c.events.findOne({ _id: ev.id });
    expect(doc!.startsAt).toBe(body.startsAt);
    expect(doc!.config.cancellationTerms).toBe(body.cancellationTerms);
    expect(doc!.config.description).toBe(body.description);
    expect(doc!.visibility).toBe('public');
  });

  it('a partial discipline PATCH keeps the fields it does not mention', async () => {
    const ev = (await call(seedIds.organizer, 'POST', '/events', eventBody())).json();
    const body = { ...disciplineBody('rpk_x'), feeRial: 250_000, minParticipants: 4, registrationOpensAt: hours(1) };
    const d = (await call(seedIds.organizer, 'POST', `/events/${ev.id}/disciplines`, body)).json();
    const up = await call(seedIds.organizer, 'PATCH', `/disciplines/${d.id}`, { name: 'نام تازه', expectedVersion: d.version });
    expect(up.statusCode).toBe(200);
    const doc = (await container.c.disciplines.findOne({ _id: d.id }))!;
    expect(doc.name).toBe('نام تازه');
    expect(doc.config).toMatchObject({ feeRial: 250_000, minParticipants: 4, registrationOpensAt: body.registrationOpensAt, registrationClosesAt: body.registrationClosesAt, rulesPackageId: 'rpk_x' });
    // the window is checked against the stored opening time
    expect((await call(seedIds.organizer, 'PATCH', `/disciplines/${d.id}`, { registrationClosesAt: hours(0.5), expectedVersion: up.json().version })).statusCode).toBe(400);
  });

  it('a published event accepts a presentation-only PATCH and names the frozen fields otherwise', async () => {
    const pkg = await preparePublishable(container, [clause('roster.min', 1)]);
    const ev = (await call(seedIds.organizer, 'POST', '/events', eventBody())).json();
    await call(seedIds.organizer, 'POST', `/events/${ev.id}/disciplines`, disciplineBody(pkg));
    const pub = (await call(seedIds.organizer, 'POST', `/events/${ev.id}/publish`)).json();
    const r = await call(seedIds.organizer, 'PATCH', `/events/${ev.id}`, { description: 'توضیح تازه', expectedVersion: pub.version });
    expect(r.statusCode).toBe(200);
    const frozen = await call(seedIds.organizer, 'PATCH', `/events/${ev.id}`, { name: 'نام', expectedVersion: r.json().version });
    expect(frozen.statusCode).toBe(412);
    expect(frozen.json().error.details.blocked).toEqual(['name']);
  });

  it('permission: anonymous 401, player/other organizer 403 (denial audited); platform_admin has no event.manage', async () => {
    const eventsBefore = await container.c.events.countDocuments();
    expect((await call(null, 'POST', '/events', eventBody())).statusCode).toBe(401);
    const before = await container.c.audit.countDocuments({ outcome: 'denied', actorPrincipalId: seedIds.player });
    const p = await call(seedIds.player, 'POST', '/events', eventBody());
    expect(p.statusCode).toBe(403);
    expect(p.json().error.code).toBe('FORBIDDEN');
    expect(await container.c.audit.countDocuments({ outcome: 'denied', actorPrincipalId: seedIds.player })).toBeGreaterThan(before);
    expect((await call(seedIds.organizerB, 'POST', '/events', eventBody())).statusCode).toBe(403);
    // By design (SRS role table: platform admin manages catalog/policies/official accounts, not events) the
    // platform_admin role carries neither event.manage nor event.publish, so the admin cannot create events.
    const a = await call(seedIds.admin, 'POST', '/events', eventBody());
    expect(a.statusCode).toBe(403);
    expect(await container.c.events.countDocuments()).toBe(eventsBefore);
  });

  it('admin can create once given an explicit organizer grant on the organization', async () => {
    await container.acl.grant({ principalId: seedIds.admin, role: 'organizer', scope: { type: 'organization', id: seedIds.orgA }, expiresAt: null, reason: 'test: admin acting as organizer' }, { principalId: 'system:test', requestId: 'tc-grant' });
    const res = await call(seedIds.admin, 'POST', '/events', eventBody({ name: 'رویداد ساخته‌شده توسط مدیر' }));
    expect(res.statusCode).toBe(201);
    expect((await container.c.events.findOne({ _id: res.json().id }))!.createdBy).toBe(seedIds.admin);
  });
});
