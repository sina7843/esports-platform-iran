import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { can, ensureMe, resetSession, session, setMe } from './session';
import { ApiClientError } from './api/client';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const grant = (role: string, extra: Record<string, unknown> = {}) => ({
  id: `g_${role}`, principalId: 'usr_x', role, scope: { type: 'site', id: 'site' }, grantedBy: 'a', grantedAt: '', expiresAt: null, revokedAt: null, revokedBy: null, reason: null, ...extra,
});
const me = (...grants: unknown[]) => ({
  principal: { id: 'usr_x', displayName: 'X', locale: 'fa', timeZone: 'Asia/Tehran', kind: 'user' },
  session: { id: 's', principalId: 'usr_x', createdAt: '', expiresAt: '', lastSeenAt: '', revokedAt: null, userAgent: null, current: true },
  grants,
});

beforeEach(() => resetSession());
afterEach(() => vi.unstubAllGlobals());

describe('can() permission hint', () => {
  it('is false for an anonymous session', () => {
    expect(can('platform.settings')).toBe(false);
  });

  it('ignores revoked and expired grants but honours a future expiry', () => {
    setMe(me(grant('platform_admin', { revokedAt: '2026-01-01T00:00:00Z' })) as never);
    expect(can('platform.settings')).toBe(false);
    setMe(me(grant('platform_admin', { expiresAt: new Date(Date.now() - 1000).toISOString() })) as never);
    expect(can('platform.settings')).toBe(false);
    setMe(me(grant('platform_admin', { expiresAt: new Date(Date.now() + 60_000).toISOString() })) as never);
    expect(can('platform.settings')).toBe(true);
  });

  it('unions permissions across live grants only', () => {
    setMe(me(grant('player'), grant('team_owner', { revokedAt: '2026-01-01T00:00:00Z' })) as never);
    expect(can('file.upload_private')).toBe(true);
    expect(can('approval.read')).toBe(false); // approvals show amounts, payees and reasons: staff only
    expect(can('team.read_private')).toBe(false);
    expect(can('platform.settings')).toBe(false);
  });
});

describe('ensureMe()', () => {
  it('concurrent callers share one /auth/me request', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(200, me()));
    vi.stubGlobal('fetch', fetchMock);
    const [a, b] = await Promise.all([ensureMe(), ensureMe()]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
    expect(session.loaded).toBe(true);
    await ensureMe();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('401 resolves to anonymous and is cached', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(401, { error: { code: 'UNAUTHENTICATED', message: 'no', requestId: 'r' } }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await ensureMe()).toBeNull();
    expect(session).toMatchObject({ me: null, loaded: true });
    await ensureMe();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a server error propagates, leaves the session undecided and is retried next time', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(500, { error: { code: 'INTERNAL', message: 'boom', requestId: 'r9' } }))
      .mockResolvedValueOnce(json(200, me(grant('player'))));
    vi.stubGlobal('fetch', fetchMock);
    const err = await ensureMe().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiClientError);
    expect((err as ApiClientError).code).toBe('INTERNAL');
    expect(session.loaded).toBe(false);
    const m = await ensureMe();
    expect(m?.principal.id).toBe('usr_x');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('resetSession forgets the cached principal (sign-out)', async () => {
    setMe(me(grant('platform_admin')) as never);
    expect(can('platform.settings')).toBe(true);
    resetSession();
    expect(session).toMatchObject({ me: null, loaded: false });
    expect(can('platform.settings')).toBe(false);
  });
});
