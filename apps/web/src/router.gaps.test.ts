import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import { createAppRouter, routes } from './router';
import { resetSession } from './session';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const me = (role: string, extra: Record<string, unknown> = {}) => ({
  principal: { id: 'usr_x', displayName: 'X', locale: 'fa', timeZone: 'Asia/Tehran', kind: 'user' },
  session: { id: 's', principalId: 'usr_x', createdAt: '', expiresAt: '', lastSeenAt: '', revokedAt: null, userAgent: null, current: true },
  grants: [{ id: 'g', principalId: 'usr_x', role, scope: { type: 'site', id: 'site' }, grantedBy: 'a', grantedAt: '', expiresAt: null, revokedAt: null, revokedBy: null, reason: null, ...extra }],
});
const anon = () => vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json(401, { error: { code: 'UNAUTHENTICATED', message: 'no', requestId: 'r' } })));

beforeEach(() => resetSession());
afterEach(() => vi.unstubAllGlobals());

describe('router guard gaps', () => {
  it('an anonymous visitor to a permission route goes to login (not 403) with the full deep link incl. query', async () => {
    anon();
    const router = createAppRouter(createMemoryHistory());
    await router.push('/organizer/events/evt_1/results?tab=disputes');
    expect(router.currentRoute.value.name).toBe('login');
    expect(router.currentRoute.value.query.redirect).toBe('/organizer/events/evt_1/results?tab=disputes');
  });

  it('a revoked admin grant is sent to 403 with the original path in `from`', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json(200, me('platform_admin', { revokedAt: '2026-01-01T00:00:00Z' }))));
    const router = createAppRouter(createMemoryHistory());
    await router.push('/admin/settings');
    expect(router.currentRoute.value.name).toBe('forbidden');
    expect(router.currentRoute.value.query.from).toBe('/admin/settings');
  });

  it('an expired grant does not open a permission route', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json(200, me('finance_officer', { expiresAt: '2000-01-01T00:00:00Z' }))));
    const router = createAppRouter(createMemoryHistory());
    await router.push('/finance');
    expect(router.currentRoute.value.name).toBe('forbidden');
  });

  it('requiresAuth-only routes open for any signed-in user, even with no grants', async () => {
    const m = me('player');
    m.grants = [];
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json(200, m)));
    const router = createAppRouter(createMemoryHistory());
    await router.push('/account/settings');
    expect(router.currentRoute.value.name).not.toBe('login');
    await router.push('/support');
    expect(router.currentRoute.value.name).toBe('support');
    await router.push('/team');
    expect(router.currentRoute.value.name).toBe('forbidden');
  });

  it('public pages and the 403/offline/login pages never require /me to succeed', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('down')));
    const router = createAppRouter(createMemoryHistory());
    for (const [path, name] of [['/', 'home'], ['/login', 'login'], ['/403', 'forbidden'], ['/offline', 'offline'], ['/verify/abc', 'verify']] as const) {
      await router.push(path);
      expect(router.currentRoute.value.name, path).toBe(name);
    }
  });

  it('an unreachable /me on a protected deep link goes to offline with `from`; the next try succeeds once /me is back', async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError('down')).mockResolvedValue(json(200, me('platform_admin')));
    vi.stubGlobal('fetch', fetchMock);
    const router = createAppRouter(createMemoryHistory());
    await router.push('/admin/ops?page=2');
    expect(router.currentRoute.value.name).toBe('offline');
    expect(router.currentRoute.value.query.from).toBe('/admin/ops?page=2');
    await router.push(String(router.currentRoute.value.query.from));
    expect(router.currentRoute.value.name).toBe('admin-ops');
  });

  it('unknown paths resolve to not-found without consulting the session', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('down'));
    vi.stubGlobal('fetch', fetchMock);
    const router = createAppRouter(createMemoryHistory());
    await router.push('/no/such/page');
    expect(router.currentRoute.value.name).toBe('not-found');
  });
});

describe('route table invariants', () => {
  it('every permission route also requires auth, and every admin/organizer/finance route is guarded', () => {
    for (const r of routes) {
      if (r.meta?.permission) expect(r.meta.requiresAuth, r.path).toBe(true);
      if (/^\/(admin|organizer|finance|newsroom)(\/|$)/.test(r.path)) expect(r.meta?.permission, r.path).toBeTruthy();
    }
  });

  it('route names are unique and every route has a title key', () => {
    const names = routes.map((r) => r.name);
    expect(new Set(names).size).toBe(names.length);
    for (const r of routes) expect(r.meta?.title, r.path).toBeTruthy();
  });

  it('the catch-all is the last route so it cannot shadow real pages', () => {
    expect(routes.at(-1)?.name).toBe('not-found');
  });
});
