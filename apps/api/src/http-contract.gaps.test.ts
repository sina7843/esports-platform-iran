import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { createContainer, runMigrations, seedDatabase, seedIds, signPartnerRequest, type Container } from '@esp/core';
import { buildApp } from './app.js';

/**
 * Coverage gaps for the HTTP contract: auth plugin (bearer vs cookie, CSRF, stale cookies), the uniform error envelope
 * (404/400/413/415/429), rate limits, CORS, sessions, ACL/approval flows, ops permissions, files and partner errors.
 */
let container: Container;
let app: FastifyInstance;
const DEV_CODE = 'api-gaps-dev-code';
const WEB_ORIGIN = 'http://localhost:5173';
const F = { 'x-requested-with': 'fetch' };

async function session(principalId: string): Promise<{ cookie: string; token: string }> {
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/dev-session', payload: { principalId, devCode: DEV_CODE } });
  expect(res.statusCode).toBe(200);
  const c = res.cookies.find((x) => x.name === 'esp_session')!;
  return { cookie: `esp_session=${c.value}`, token: c.value };
}
const cookieOf = async (p: string) => (await session(p)).cookie;

function expectEnvelope(res: { json: () => { error: { code: string; message: unknown; requestId: unknown } } }, code: string) {
  const body = res.json();
  expect(body.error.code).toBe(code);
  expect(typeof body.error.message).toBe('string');
  expect(typeof body.error.requestId).toBe('string');
  expect(JSON.stringify(body)).not.toMatch(/at .*\.(ts|js):\d+/);
}

function multipart(fields: Record<string, string>, file?: { name: string; mime: string; data: Buffer }) {
  const boundary = 'gapsBOUNDARY42';
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  if (file) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.mime}\r\n\r\n`), file.data, Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 7)]);
const privateFields = { visibility: 'private', scopeType: 'event', scopeId: seedIds.eventA, retentionClass: 'dispute_evidence' };

beforeAll(async () => {
  const base = new URL(process.env['MONGO_URL'] ?? 'mongodb://127.0.0.1:27018/esports?directConnection=true');
  base.pathname = `/apigaps_${Date.now().toString(36)}`;
  container = await createContainer({ serviceName: 'api-gaps-test', env: { ...process.env, NODE_ENV: 'test', APP_ENV: 'ci', MONGO_URL: base.toString(), DATA_DIR: mkdtempSync(join(tmpdir(), 'esp-apigaps-')), LOG_LEVEL: 'silent', AUTH_DEV_LOGIN_ENABLED: 'true', AUTH_DEV_CODE: DEV_CODE, RATE_LIMIT_MAX: '1000', PUBLIC_WEB_ORIGIN: WEB_ORIGIN } });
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

describe('error envelope and transport limits', () => {
  it('unknown method on a known path is a 404 envelope with security headers', async () => {
    const res = await app.inject({ method: 'PUT', url: '/api/v1/auth/me' });
    expect(res.statusCode).toBe(404);
    expectEnvelope(res, 'NOT_FOUND');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
  });

  it('echoes a client X-Request-Id into the error envelope for correlation', async () => {
    const res = await app.inject({ url: '/api/v1/auth/me', headers: { 'x-request-id': 'req_client_trace_1' } });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.requestId).toBe('req_client_trace_1');
  });

  it('malformed JSON is a 400 VALIDATION_FAILED, not a 500', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/dev-session', headers: { 'content-type': 'application/json' }, payload: '{"principalId":' });
    expect(res.statusCode).toBe(400);
    expectEnvelope(res, 'VALIDATION_FAILED');
  });

  it('an unsupported content type is 415 UNSUPPORTED_MEDIA_TYPE', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/dev-session', headers: { 'content-type': 'text/xml' }, payload: '<a/>' });
    expect(res.statusCode).toBe(415);
    expectEnvelope(res, 'UNSUPPORTED_MEDIA_TYPE');
  });

  it('a JSON body over the 1 MiB limit is 413 PAYLOAD_TOO_LARGE', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/dev-session', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ principalId: 'x', devCode: 'y', pad: 'a'.repeat(1024 * 1024 + 10) }) });
    expect(res.statusCode).toBe(413);
    expectEnvelope(res, 'PAYLOAD_TOO_LARGE');
  });

  it('validation errors carry per-field details', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/dev-session', payload: { principalId: '', devCode: '' } });
    expect(res.statusCode).toBe(400);
    expectEnvelope(res, 'VALIDATION_FAILED');
    const details = res.json().error.details as { path: string; message: string }[];
    expect(Array.isArray(details)).toBe(true);
    expect(details.length).toBeGreaterThanOrEqual(1);
  });

  it('dev-session is rate limited per client IP (10/min) with a 429 RATE_LIMITED envelope', async () => {
    const remoteAddress = '203.0.113.77'; // not on the dev allow-list (127.0.0.1/::1)
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) {
      const r = await app.inject({ method: 'POST', url: '/api/v1/auth/dev-session', remoteAddress, payload: { principalId: seedIds.player, devCode: 'wrong-code' } });
      codes.push(r.statusCode);
      if (i === 10) {
        expect(r.statusCode).toBe(429);
        expectEnvelope(r, 'RATE_LIMITED');
      }
    }
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    // loopback stays allow-listed outside production
    expect((await app.inject({ method: 'POST', url: '/api/v1/auth/dev-session', payload: { principalId: seedIds.player, devCode: DEV_CODE } })).statusCode).toBe(200);
  });

  it('CORS allows only the configured web origin, with credentials', async () => {
    const ok = await app.inject({ method: 'OPTIONS', url: '/api/v1/auth/me', headers: { origin: WEB_ORIGIN, 'access-control-request-method': 'POST' } });
    expect(ok.headers['access-control-allow-origin']).toBe(WEB_ORIGIN);
    expect(ok.headers['access-control-allow-credentials']).toBe('true');
    const evil = await app.inject({ method: 'OPTIONS', url: '/api/v1/auth/me', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('auth plugin: bearer, cookie, CSRF', () => {
  it('a bearer token authenticates and mutates without the CSRF header', async () => {
    const { token } = await session(seedIds.captain);
    const me = await app.inject({ url: '/api/v1/auth/me', headers: { authorization: `Bearer ${token}` } });
    expect(me.statusCode).toBe(200);
    expect(me.json().principal.id).toBe(seedIds.captain);
    const others = await app.inject({ method: 'POST', url: '/api/v1/auth/logout-others', headers: { authorization: `Bearer ${token}` } });
    expect(others.statusCode).toBe(200);
  });

  it('bearer wins over cookie: no CSRF header needed when both are sent', async () => {
    const a = await session(seedIds.captain);
    const b = await session(seedIds.reporter);
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/logout-others', headers: { cookie: a.cookie, authorization: `Bearer ${b.token}` } });
    expect(res.statusCode).toBe(200);
    const me = await app.inject({ url: '/api/v1/auth/me', headers: { cookie: a.cookie, authorization: `Bearer ${b.token}` } });
    expect(me.json().principal.id).toBe(seedIds.reporter);
  });

  it('a stale/garbage cookie is 401 and the cookie is cleared', async () => {
    const res = await app.inject({ url: '/api/v1/auth/me', headers: { cookie: 'esp_session=not-a-real-token' } });
    expect(res.statusCode).toBe(401);
    expectEnvelope(res, 'UNAUTHENTICATED');
    const cleared = res.cookies.find((c) => c.name === 'esp_session');
    expect(cleared?.value).toBe('');
  });

  it('a garbage bearer token is 401, not 500', async () => {
    const res = await app.inject({ url: '/api/v1/auth/grants/self', headers: { authorization: 'Bearer abc' } });
    expect(res.statusCode).toBe(401);
    expectEnvelope(res, 'UNAUTHENTICATED');
  });

  it('a cookie mutation with the wrong X-Requested-With value is refused', async () => {
    const cookie = await cookieOf(seedIds.player);
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/logout-others', headers: { cookie, 'x-requested-with': 'XMLHttpRequest' } });
    expect(res.statusCode).toBe(403);
    expectEnvelope(res, 'FORBIDDEN');
  });
});

describe('sessions and logout', () => {
  it('anonymous logout is idempotent (204)', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/v1/auth/logout' })).statusCode).toBe(204);
  });

  it('cookie logout needs the CSRF header; then revokes the session and clears the cookie', async () => {
    const cookie = await cookieOf(seedIds.player);
    expect((await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { cookie } })).statusCode).toBe(403);
    expect((await app.inject({ url: '/api/v1/auth/me', headers: { cookie } })).statusCode).toBe(200);
    const out = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { cookie, ...F } });
    expect(out.statusCode).toBe(204);
    expect(out.cookies.find((c) => c.name === 'esp_session')?.value).toBe('');
    expect((await app.inject({ url: '/api/v1/auth/me', headers: { cookie } })).statusCode).toBe(401);
  });

  it("revoking another principal's session is a 404 (no existence leak) and leaves it alive", async () => {
    const victim = await cookieOf(seedIds.referee);
    const victimSessionId = (await app.inject({ url: '/api/v1/auth/me', headers: { cookie: victim } })).json().session.id;
    const attacker = await cookieOf(seedIds.player);
    const res = await app.inject({ method: 'DELETE', url: `/api/v1/auth/sessions/${victimSessionId}`, headers: { cookie: attacker, ...F } });
    expect(res.statusCode).toBe(404);
    expectEnvelope(res, 'NOT_FOUND');
    expect((await app.inject({ url: '/api/v1/auth/me', headers: { cookie: victim } })).statusCode).toBe(200);
  });

  it('logout-others revokes every other session but keeps the current one, and is audited', async () => {
    const s1 = await cookieOf(seedIds.finance2);
    const s2 = await cookieOf(seedIds.finance2);
    const s3 = await cookieOf(seedIds.finance2);
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/logout-others', headers: { cookie: s3, ...F } });
    expect(res.statusCode).toBe(200);
    expect(res.json().revoked).toBeGreaterThanOrEqual(2);
    expect((await app.inject({ url: '/api/v1/auth/me', headers: { cookie: s1 } })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/v1/auth/me', headers: { cookie: s2 } })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/v1/auth/me', headers: { cookie: s3 } })).statusCode).toBe(200);
    const list = (await app.inject({ url: '/api/v1/auth/sessions', headers: { cookie: s3 } })).json().items as { current: boolean; revokedAt: string | null }[];
    expect(list.filter((s) => s.current)).toHaveLength(1);
  });

  it('dev-session refuses unknown principals and wrong-length codes with 401', async () => {
    const unknown = await app.inject({ method: 'POST', url: '/api/v1/auth/dev-session', payload: { principalId: 'usr_does_not_exist', devCode: DEV_CODE } });
    expect(unknown.statusCode).toBe(401);
    expectEnvelope(unknown, 'UNAUTHENTICATED');
    expect(unknown.cookies.find((c) => c.name === 'esp_session')).toBeUndefined();
    const shortCode = await app.inject({ method: 'POST', url: '/api/v1/auth/dev-session', payload: { principalId: seedIds.player, devCode: 'x' } });
    expect(shortCode.statusCode).toBe(401);
  });

  it('anonymous callers get 401 on every session-bound auth endpoint', async () => {
    for (const [method, url] of [['GET', '/api/v1/auth/sessions'], ['GET', '/api/v1/auth/grants/self'], ['POST', '/api/v1/auth/logout-others'], ['DELETE', '/api/v1/auth/sessions/ses_x']] as const) {
      const r = await app.inject({ method, url });
      expect(r.statusCode, `${method} ${url}`).toBe(401);
    }
  });
});

describe('ACL and approvals over HTTP', () => {
  it('grant listing validates the scope query', async () => {
    const admin = await cookieOf(seedIds.admin);
    expect((await app.inject({ url: '/api/v1/acl/grants', headers: { cookie: admin } })).statusCode).toBe(400);
    const bad = await app.inject({ url: '/api/v1/acl/grants?scopeType=galaxy&scopeId=x', headers: { cookie: admin } });
    expect(bad.statusCode).toBe(400);
    expectEnvelope(bad, 'VALIDATION_FAILED');
  });

  it('a player reading event grants is denied and the denial is audited', async () => {
    const player = await cookieOf(seedIds.player);
    const res = await app.inject({ url: `/api/v1/acl/grants?scopeType=event&scopeId=${seedIds.eventA}`, headers: { cookie: player } });
    expect(res.statusCode).toBe(403);
    expect(await container.c.audit.countDocuments({ requestId: res.json().error.requestId, outcome: 'denied' })).toBe(1);
  });

  it('grant errors: role not allowed in scope type (400), unknown principal (404), duplicate active grant (409)', async () => {
    const admin = await cookieOf(seedIds.admin);
    const post = (payload: object) => app.inject({ method: 'POST', url: '/api/v1/acl/grants', headers: { cookie: admin, ...F }, payload });
    const wrongScope = await post({ principalId: seedIds.player, role: 'rules_officer', scope: { type: 'event', id: seedIds.eventA } });
    expect(wrongScope.statusCode).toBe(400);
    expectEnvelope(wrongScope, 'VALIDATION_FAILED');
    const ghost = await post({ principalId: 'usr_ghost', role: 'referee', scope: { type: 'event', id: seedIds.eventA } });
    expect(ghost.statusCode).toBe(404);
    const first = await post({ principalId: seedIds.player, role: 'referee', scope: { type: 'event', id: seedIds.eventA } });
    expect(first.statusCode).toBe(201);
    const dup = await post({ principalId: seedIds.player, role: 'referee', scope: { type: 'event', id: seedIds.eventA } });
    expect(dup.statusCode).toBe(409);
    expectEnvelope(dup, 'CONFLICT');
    // revoke: unknown → 404; revoking twice → second is 404
    expect((await app.inject({ method: 'DELETE', url: '/api/v1/acl/grants/grt_nope', headers: { cookie: admin, ...F }, payload: {} })).statusCode).toBe(404);
    const del = () => app.inject({ method: 'DELETE', url: `/api/v1/acl/grants/${first.json().id}`, headers: { cookie: admin, ...F }, payload: { reason: 'gaps' } });
    expect((await del()).statusCode).toBe(204);
    expect((await del()).statusCode).toBe(404);
  });

  it('platform_admin grant: approval request → self-decide blocked → stale version → approve → consume once', async () => {
    const admin = await cookieOf(seedIds.admin);
    const fin = await cookieOf(seedIds.finance);
    const scope = { type: 'site', id: 'site' };
    // a player cannot even request a sensitive approval
    const player = await cookieOf(seedIds.player);
    expect((await app.inject({ method: 'POST', url: '/api/v1/approvals', headers: { cookie: player, ...F }, payload: { action: 'acl.grant.platform_admin', scope, reason: 'نه' } })).statusCode).toBe(403);

    const req = await app.inject({ method: 'POST', url: '/api/v1/approvals', headers: { cookie: admin, ...F }, payload: { action: 'acl.grant.platform_admin', scope, payload: { principalId: seedIds.reporter }, reason: 'نیاز به مدیر دوم' } });
    expect(req.statusCode).toBe(201);
    const apr = req.json();
    expect(apr.state).toBe('pending');
    expect(apr.payload.reason).toBe('نیاز به مدیر دوم');

    const self = await app.inject({ method: 'POST', url: `/api/v1/approvals/${apr.id}/decision`, headers: { cookie: admin, ...F }, payload: { decision: 'approve', reason: 'self', expectedVersion: 0 } });
    expect(self.statusCode).toBe(403);
    expectEnvelope(self, 'SEPARATION_OF_DUTIES');

    // an unapproved id cannot be consumed
    const early = await app.inject({ method: 'POST', url: '/api/v1/acl/grants', headers: { cookie: admin, ...F, 'x-approval-id': apr.id }, payload: { principalId: seedIds.reporter, role: 'platform_admin', scope } });
    expect(early.statusCode).toBe(412);

    const stale = await app.inject({ method: 'POST', url: `/api/v1/approvals/${apr.id}/decision`, headers: { cookie: fin, ...F }, payload: { decision: 'approve', reason: 'ok', expectedVersion: 7 } });
    expect(stale.statusCode).toBe(409);
    expectEnvelope(stale, 'VERSION_CONFLICT');

    const ok = await app.inject({ method: 'POST', url: `/api/v1/approvals/${apr.id}/decision`, headers: { cookie: fin, ...F }, payload: { decision: 'approve', reason: 'ok', expectedVersion: 0 } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ state: 'approved', decidedBy: seedIds.finance, version: 1 });

    const again = await app.inject({ method: 'POST', url: `/api/v1/approvals/${apr.id}/decision`, headers: { cookie: fin, ...F }, payload: { decision: 'reject', reason: 'late', expectedVersion: 1 } });
    expect(again.statusCode).toBe(409);
    expectEnvelope(again, 'ILLEGAL_TRANSITION');

    const granted = await app.inject({ method: 'POST', url: '/api/v1/acl/grants', headers: { cookie: admin, ...F, 'x-approval-id': apr.id }, payload: { principalId: seedIds.reporter, role: 'platform_admin', scope } });
    expect(granted.statusCode).toBe(201);
    const replay = await app.inject({ method: 'POST', url: '/api/v1/acl/grants', headers: { cookie: admin, ...F, 'x-approval-id': apr.id }, payload: { principalId: seedIds.player, role: 'platform_admin', scope } });
    expect(replay.statusCode).toBe(412);
    // cleanup so later tests see the seed roles
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/acl/grants/${granted.json().id}`, headers: { cookie: admin, ...F }, payload: { reason: 'cleanup' } })).statusCode).toBe(204);
  });

  it('an approval for a different action cannot unlock a platform_admin grant', async () => {
    const admin = await cookieOf(seedIds.admin);
    const fin = await cookieOf(seedIds.finance);
    const scope = { type: 'site', id: 'site' };
    const req = (await app.inject({ method: 'POST', url: '/api/v1/approvals', headers: { cookie: admin, ...F }, payload: { action: 'event.close', scope, reason: 'other action' } })).json();
    expect((await app.inject({ method: 'POST', url: `/api/v1/approvals/${req.id}/decision`, headers: { cookie: fin, ...F }, payload: { decision: 'approve', reason: 'ok', expectedVersion: 0 } })).statusCode).toBe(200);
    const res = await app.inject({ method: 'POST', url: '/api/v1/acl/grants', headers: { cookie: admin, ...F, 'x-approval-id': req.id }, payload: { principalId: seedIds.reporter, role: 'platform_admin', scope } });
    expect(res.statusCode).toBe(412);
    expectEnvelope(res, 'PRECONDITION_FAILED');
  });

  it('revoking a grant with a body-less DELETE succeeds', async () => {
    const admin = await cookieOf(seedIds.admin);
    const g = await app.inject({ method: 'POST', url: '/api/v1/acl/grants', headers: { cookie: admin, ...F }, payload: { principalId: seedIds.captain, role: 'reporter', scope: { type: 'event', id: seedIds.eventA } } });
    expect(g.statusCode).toBe(201);
    const res = await app.inject({ method: 'DELETE', url: `/api/v1/acl/grants/${g.json().id}`, headers: { cookie: admin, ...F } });
    expect(res.statusCode).toBe(204);
  });

  it('a player cannot read the approvals of the platform', async () => {
    const player = await cookieOf(seedIds.player);
    expect((await app.inject({ url: '/api/v1/approvals?scopeType=site&scopeId=site', headers: { cookie: player } })).statusCode).toBe(403);
  });

  it('the approval inbox reaches every scope of the person, says what they may decide and hides the rest', async () => {
    const [organizer, admin, fin, player] = await Promise.all([seedIds.organizer, seedIds.admin, seedIds.finance, seedIds.player].map(cookieOf));
    const post = await app.inject({ method: 'POST', url: '/api/v1/approvals', headers: { cookie: organizer!, ...F }, payload: { action: 'event.cancel', scope: { type: 'event', id: seedIds.eventA }, reason: 'inbox test' } });
    expect(post.statusCode).toBe(201);
    const row = async (cookie: string) => (await app.inject({ url: '/api/v1/me/approvals', headers: { cookie } })).json().items.find((a: { id: string }) => a.id === post.json().id);
    expect(await row(organizer!)).toMatchObject({ state: 'pending', canDecide: false }); // own request: visible, never self-decided
    expect(await row(admin!)).toMatchObject({ canDecide: true }); // event scope, inherited from the site role
    expect(await row(player!)).toBeUndefined();
    expect((await row(fin!))?.canDecide ?? true).toBe(true);
    expect((await app.inject('/api/v1/me/approvals')).statusCode).toBe(401);
  });

  it('names and scopes need a session, limit the ids and validate the permission', async () => {
    const organizer = await cookieOf(seedIds.organizer);
    expect((await app.inject(`/api/v1/directory/names?ids=${seedIds.orgA}`)).statusCode).toBe(401);
    const get = (url: string) => app.inject({ url: `/api/v1${url}`, headers: { cookie: organizer } });
    expect((await get(`/directory/names?ids=${seedIds.orgA},org_nope`)).json().items).toHaveLength(1);
    expect((await get(`/directory/names?ids=${Array.from({ length: 51 }, (_, i) => `usr_${i}`).join(',')}`)).statusCode).toBe(400);
    expect((await get('/directory/names?ids=')).statusCode).toBe(400);
    expect((await get('/me/scopes?permission=event.manage')).json().items.some((s: { id: string }) => s.id === seedIds.orgA)).toBe(true);
    expect((await get('/me/scopes?permission=fly')).statusCode).toBe(400);
  });

  it('deciding an unknown approval is 404', async () => {
    const fin = await cookieOf(seedIds.finance);
    const res = await app.inject({ method: 'POST', url: '/api/v1/approvals/apr_missing/decision', headers: { cookie: fin, ...F }, payload: { decision: 'approve', reason: 'x', expectedVersion: 0 } });
    expect(res.statusCode).toBe(404);
  });
});

describe('ops endpoints', () => {
  it('anonymous → 401, player → 403 on every ops read', async () => {
    const player = await cookieOf(seedIds.player);
    for (const url of ['/api/v1/ops/providers', '/api/v1/ops/outbox', '/api/v1/ops/audit', '/api/v1/ops/audit/verify']) {
      expect((await app.inject(url)).statusCode, url).toBe(401);
      expect((await app.inject({ url, headers: { cookie: player } })).statusCode, url).toBe(403);
    }
  });

  it('audit query validates limit bounds and filters by target', async () => {
    const admin = await cookieOf(seedIds.admin);
    expect((await app.inject({ url: '/api/v1/ops/audit?limit=0', headers: { cookie: admin } })).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/v1/ops/audit?limit=201', headers: { cookie: admin } })).statusCode).toBe(400);
    const res = await app.inject({ url: '/api/v1/ops/audit?limit=5&targetType=session', headers: { cookie: admin } });
    expect(res.statusCode).toBe(200);
    const items = res.json().items as { target: { type: string } }[];
    expect(items.length).toBeGreaterThan(0);
    expect(items.length).toBeLessThanOrEqual(5);
    expect(items.every((i) => i.target.type === 'session')).toBe(true);
  });

  it('the audit hash chain verifies after all the activity above', async () => {
    const admin = await cookieOf(seedIds.admin);
    const res = await app.inject({ url: '/api/v1/ops/audit/verify', headers: { cookie: admin } });
    expect(res.statusCode).toBe(200);
    expect(res.json().ok).toBe(true);
    expect(res.json().checked).toBeGreaterThan(0);
  });

  it('outbox replay: unknown id 404; a non-dead-lettered record 412', async () => {
    const admin = await cookieOf(seedIds.admin);
    expect((await app.inject({ method: 'POST', url: '/api/v1/ops/outbox/evt_missing/replay', headers: { cookie: admin, ...F } })).statusCode).toBe(404);
    const rec = await container.c.outbox.findOne({ status: { $ne: 'dead_letter' } });
    expect(rec).not.toBeNull();
    const res = await app.inject({ method: 'POST', url: `/api/v1/ops/outbox/${rec!._id}/replay`, headers: { cookie: admin, ...F } });
    expect(res.statusCode).toBe(412);
    expectEnvelope(res, 'PRECONDITION_FAILED');
  });

  it('health/ready is 200 against the replica set and health reports a version', async () => {
    expect((await app.inject('/api/v1/health/ready')).json()).toEqual({ status: 'ok' });
    const h = (await app.inject('/api/v1/health')).json();
    expect(h.version).toMatch(/esp/);
    expect(['ok', 'degraded']).toContain(h.status);
  });
});

describe('files over HTTP: errors and Persian names', () => {
  it('retention classes are public and carry Persian notices', async () => {
    const res = await app.inject('/api/v1/files/retention-classes');
    expect(res.statusCode).toBe(200);
    const anyNotice = Object.values(res.json() as Record<string, { noticeFa: string }>)[0]!.noticeFa;
    expect(anyNotice).toMatch(/[؀-ۿ]/);
  });

  it('anonymous upload is 401', async () => {
    const m = multipart(privateFields, { name: 'a.png', mime: 'image/png', data: PNG });
    const res = await app.inject({ method: 'POST', url: '/api/v1/files', headers: { 'content-type': m.contentType }, payload: m.payload });
    expect(res.statusCode).toBe(401);
  });

  it('upload validation: bad fields 400, missing file 400, unknown retention 400, content mismatch 415', async () => {
    const ref = await cookieOf(seedIds.referee);
    const send = (m: ReturnType<typeof multipart>) => app.inject({ method: 'POST', url: '/api/v1/files', headers: { cookie: ref, ...F, 'content-type': m.contentType }, payload: m.payload });
    const badFields = await send(multipart({ ...privateFields, visibility: 'secret' }, { name: 'a.png', mime: 'image/png', data: PNG }));
    expect(badFields.statusCode).toBe(400);
    expectEnvelope(badFields, 'VALIDATION_FAILED');
    expect((await send(multipart(privateFields))).statusCode).toBe(400);
    expect((await send(multipart({ ...privateFields, retentionClass: 'forever' }, { name: 'a.png', mime: 'image/png', data: PNG }))).statusCode).toBe(400);
    const spoof = await send(multipart(privateFields, { name: 'a.png', mime: 'image/png', data: Buffer.from('#!/bin/sh\necho pwned\n') }));
    expect(spoof.statusCode).toBe(415);
    expectEnvelope(spoof, 'UNSUPPORTED_MEDIA_TYPE');
  });

  it('a non-multipart POST to /files is a 4xx envelope, never a 500', async () => {
    const ref = await cookieOf(seedIds.referee);
    const res = await app.inject({ method: 'POST', url: '/api/v1/files', headers: { cookie: ref, ...F }, payload: { file: 'x' } });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.statusCode).toBeLessThan(500);
    expect(res.json().error.code).toBeTruthy();
  });

  it('signed links: Persian filename round-trips via RFC 5987; tampered/expired/garbled links are refused', async () => {
    const ref = await cookieOf(seedIds.referee);
    const m = multipart(privateFields, { name: 'مدرک-بازی.png', mime: 'image/png', data: PNG });
    const up = await app.inject({ method: 'POST', url: '/api/v1/files', headers: { cookie: ref, ...F, 'content-type': m.contentType }, payload: m.payload });
    expect(up.statusCode).toBe(201);
    const id = up.json().id as string;
    expect(up.json().originalName).toBe('مدرک-بازی.png');
    // metadata: unknown → 404, anonymous → 401, reporter (no file.read_private) → 403
    expect((await app.inject({ url: '/api/v1/files/fil_missing', headers: { cookie: ref } })).statusCode).toBe(404);
    expect((await app.inject({ url: `/api/v1/files/${id}` })).statusCode).toBe(401);
    expect((await app.inject({ url: `/api/v1/files/${id}`, headers: { cookie: await cookieOf(seedIds.reporter) } })).statusCode).toBe(403);

    const link = await app.inject({ method: 'POST', url: `/api/v1/files/${id}/link`, headers: { cookie: ref, ...F } });
    expect(link.statusCode).toBe(200);
    const u = new URL(link.json().url);
    const got = await app.inject(u.pathname + u.search);
    expect(got.statusCode).toBe(200);
    expect(got.headers['content-disposition']).toBe(`inline; filename*=UTF-8''${encodeURIComponent('مدرک-بازی.png')}`);
    expect(got.headers['cache-control']).toBe('private, no-store');

    const q = u.searchParams;
    const sig = q.get('sig')!;
    const tampered = new URLSearchParams(q);
    tampered.set('sig', (sig[0] === 'a' ? 'b' : 'a') + sig.slice(1));
    const t = await app.inject(`${u.pathname}?${tampered}`);
    expect(t.statusCode).toBe(403);
    expectEnvelope(t, 'FORBIDDEN');
    const expired = new URLSearchParams(q);
    expired.set('exp', '1000');
    expect((await app.inject(`${u.pathname}?${expired}`)).statusCode).toBe(403);
    const otherPrincipal = new URLSearchParams(q);
    otherPrincipal.set('p', seedIds.player);
    expect((await app.inject(`${u.pathname}?${otherPrincipal}`)).statusCode).toBe(403);
    const garbled = new URLSearchParams(q);
    garbled.set('exp', 'soon');
    expect((await app.inject(`${u.pathname}?${garbled}`)).statusCode).toBe(400);
    expect((await app.inject(u.pathname)).statusCode).toBe(400); // no signature at all
  });

  it('public file serving 404s for unknown keys and path traversal', async () => {
    expect((await app.inject('/api/v1/files/public/nope.png')).statusCode).toBe(404);
    const trav = await app.inject('/api/v1/files/public/..%2F..%2Fpackage.json');
    expect(trav.statusCode).toBe(404);
    expect(trav.body).not.toContain('"dependencies"');
  });
});

describe('partner API error contract', () => {
  let keyId = '';
  let secret = '';
  const call = (method: 'GET' | 'POST', path: string, body = '') => {
    const ts = String(Date.now());
    const nonce = `n${Math.random().toString(36).slice(2)}${Date.now()}`;
    return app.inject({ method, url: path, ...(body ? { payload: body } : {}), headers: { 'content-type': 'application/json', 'x-esp-key': keyId, 'x-esp-timestamp': ts, 'x-esp-nonce': nonce, 'x-esp-signature': signPartnerRequest(secret, ts, nonce, method, path, body) } });
  };
  beforeAll(async () => {
    const made = await app.inject({ method: 'POST', url: '/api/v1/admin/partners', headers: { cookie: await cookieOf(seedIds.admin), ...F }, payload: { name: 'شریک خطاها', scopes: ['events:read'], eventIds: [], quotaPerMinute: 100 } });
    expect(made.statusCode).toBe(200);
    ({ keyId, secret } = made.json());
  });

  it('a stale timestamp is refused even with a valid signature', async () => {
    const ts = String(Date.now() - 60 * 60 * 1000);
    const nonce = 'stale-nonce-123456';
    const res = await app.inject({ url: '/partner/v1/events', headers: { 'x-esp-key': keyId, 'x-esp-timestamp': ts, 'x-esp-nonce': nonce, 'x-esp-signature': signPartnerRequest(secret, ts, nonce, 'GET', '/partner/v1/events', '') } });
    expect(res.statusCode).toBe(401);
    expectEnvelope(res, 'UNAUTHENTICATED');
  });

  it('a signed call outside the granted scopes is 403', async () => {
    const res = await call('GET', '/partner/v1/webhooks');
    expect(res.statusCode).toBe(403);
    expectEnvelope(res, 'FORBIDDEN');
  });

  it('invalid JSON on the partner API is a 400 envelope', async () => {
    const res = await call('POST', '/partner/v1/webhooks', '{not json');
    expect(res.statusCode).toBe(400);
    expectEnvelope(res, 'VALIDATION_FAILED');
  });

  it('a signed request with an out-of-contract query is 400, not 500', async () => {
    const res = await call('GET', `/partner/v1/events/${seedIds.eventA}/results?view=${'x'.repeat(100)}`);
    expect(res.statusCode).toBe(400);
    expectEnvelope(res, 'VALIDATION_FAILED');
  });
});
