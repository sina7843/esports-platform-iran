import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DOMWrapper, flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory } from 'vue-router';
import { QDateField } from '@esp/ui';
import TeamView from './views/TeamView.vue';
import TeamPanelView from './views/TeamPanelView.vue';
import TeamsView from './views/TeamsView.vue';
import ProfileView from './views/ProfileView.vue';
import RecruitmentView from './views/RecruitmentView.vue';
import MyRegistrationsView from './views/MyRegistrationsView.vue';
import { t } from './i18n';
import { pick } from './pick.testutil';
import { createAppRouter } from './router';
import { resetSession, setMe } from './session';
import { setLocale } from './settings';

/** Team / profile / recruitment / registration forms: invalid → no request + inline error; valid → one normalised request. */
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
type Route = [RegExp, unknown, number?];
/** matches `${METHOD} ${url}`; an unmatched GET answers an empty list, anything else 404 */
function server(routes: Route[]) {
  return vi.fn((url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    const hit = routes.find(([k]) => k.test(key));
    if (hit) return Promise.resolve(json(hit[2] ?? 200, hit[1]));
    return Promise.resolve(key.startsWith('GET') ? json(200, { items: [] }) : json(404, { error: { code: 'NOT_FOUND', message: url, requestId: 'r' } }));
  });
}
const mutating = (f: ReturnType<typeof server>) => f.mock.calls.filter((c) => ['POST', 'PATCH', 'PUT', 'DELETE'].includes(String((c[1] as RequestInit | undefined)?.method)));
const bodyOf = (c: unknown[]) => JSON.parse(String((c[1] as RequestInit).body));
async function at(path: string, component: unknown) {
  setMe({ principal: { id: 'usr_1', displayName: 'usr_1', locale: 'fa', timeZone: 'Asia/Tehran', kind: 'user' }, session: { id: 's1', principalId: 'usr_1', createdAt: '', expiresAt: '', lastSeenAt: '', revokedAt: null, userAgent: null, current: true }, grants: [] } as never);
  const router = createAppRouter(createMemoryHistory());
  await router.push(path); await router.isReady();
  const w = mount(component as never, { attachTo: document.body, global: { plugins: [router] } });
  await flushPromises();
  return w;
}
type W = Awaited<ReturnType<typeof at>>;
const submitOf = (w: W, sel: string) => w.get(sel).element.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
const button = (w: W, label: string) => w.findAll('button').find((b) => b.text().includes(label))!;
const date = (w: W, id: string) => w.findAllComponents(QDateField).find((c) => c.props('id') === id)!;

const member = (principalId: string, nickname: string, role: string) => ({ principalId, nickname, avatarUrl: null, role, from: '2026-01-01T00:00:00Z', to: null });
const team = {
  id: 't1', name: 'Alpha', tag: 'ALP', gameId: 'g1', organizationId: null, description: null, city: null, links: [], sponsors: [], logoUrl: null, coverUrl: null, version: 1, nameHistory: [],
  currentMembers: [member('usr_1', 'me', 'owner'), member('usr_2', 'bob', 'player')], pastMembers: [],
  record: { source: 'none_yet' }, standings: { source: 'none_yet', items: [] }, honors: { source: 'none_yet', items: [] },
};

beforeEach(() => setLocale('fa'));
afterEach(() => { vi.unstubAllGlobals(); resetSession(); document.body.innerHTML = ''; });

describe('TeamView roster and invitation', () => {
  it('never offers the owner role in a role change, and invites with a trimmed, digit-normalised id exactly once', async () => {
    const f = server([[/GET .*\/teams\/t1\/profile/, team], [/POST .*\/teams\/t1\/invitations/, { id: 'inv1' }]]);
    vi.stubGlobal('fetch', f);
    const w = await at('/teams/t1', TeamView);
    const roles = w.get('#rc-usr_2').findAll('option').map((o) => o.attributes('value'));
    expect(roles).toContain('captain');
    expect(roles).not.toContain('owner');

    submitOf(w, '#inv-p'); await flushPromises();
    expect(mutating(f)).toHaveLength(0);
    expect(w.get('#inv-p').attributes('aria-invalid')).toBe('true');

    await w.get('#inv-p').setValue('  usr_۹  ');
    submitOf(w, '#inv-p'); submitOf(w, '#inv-p'); await flushPromises();
    const posts = mutating(f);
    expect(posts).toHaveLength(1);
    expect(bodyOf(posts[0]!)).toEqual({ principalId: 'usr_9', role: 'player', message: null });
  });
});

describe('TeamPanelView calendar entry', () => {
  const mineRoute: Route = [/GET .*\/me\/teams/, { items: [{ teamId: 't1', name: 'Alpha', tag: 'ALP', role: 'owner', gameId: 'g1' }] }];
  it('blocks an empty title / missing times, then sends UTC instants once', async () => {
    const f = server([mineRoute, [/GET .*\/teams\/t1\/activity/, { registrations: [], matches: [] }], [/GET .*\/teams\/t1\/profile/, team], [/POST .*\/teams\/t1\/calendar/, { id: 'c1' }]]);
    vi.stubGlobal('fetch', f);
    const w = await at('/teams?team=t1', TeamPanelView);
    await button(w, t('tp.addCal')).trigger('click');
    submitOf(w, '#tp-c-t'); await flushPromises();
    expect(mutating(f)).toHaveLength(0);
    expect(w.get('#tp-c-t').attributes('aria-invalid')).toBe('true');

    await w.get('#tp-c-t').setValue('  تمرین  ');
    date(w, 'tp-c-s').vm.$emit('update:modelValue', '2030-01-10T12:00:00+03:30');
    date(w, 'tp-c-e').vm.$emit('update:modelValue', '2030-01-10T10:00:00+03:30');
    await flushPromises();
    submitOf(w, '#tp-c-t'); await flushPromises();
    expect(mutating(f)).toHaveLength(0); // end before start

    date(w, 'tp-c-e').vm.$emit('update:modelValue', '2030-01-10T14:00:00+03:30');
    await flushPromises();
    submitOf(w, '#tp-c-t'); submitOf(w, '#tp-c-t'); await flushPromises();
    const posts = mutating(f);
    expect(posts).toHaveLength(1);
    expect(bodyOf(posts[0]!)).toEqual({ kind: 'practice', title: 'تمرین', startsAt: '2030-01-10T08:30:00.000Z', endsAt: '2030-01-10T10:30:00.000Z', note: null });
    expect(w.find('#tp-c-t').exists()).toBe(false); // dialog closed on success
  });
  it('keeps the dialog and the typed values when the server refuses the entry', async () => {
    const f = server([mineRoute, [/GET .*\/teams\/t1\/activity/, { registrations: [], matches: [] }], [/GET .*\/teams\/t1\/profile/, team], [/POST .*\/teams\/t1\/calendar/, { error: { code: 'FORBIDDEN', message: 'no', requestId: 'r' } }, 403]]);
    vi.stubGlobal('fetch', f);
    const w = await at('/teams?team=t1', TeamPanelView);
    await button(w, t('tp.addCal')).trigger('click');
    await w.get('#tp-c-t').setValue('جلسه');
    date(w, 'tp-c-s').vm.$emit('update:modelValue', '2030-01-10T12:00:00+03:30');
    date(w, 'tp-c-e').vm.$emit('update:modelValue', '2030-01-10T13:00:00+03:30');
    await flushPromises();
    submitOf(w, '#tp-c-t'); await flushPromises();
    expect(mutating(f)).toHaveLength(1);
    expect((w.get('#tp-c-t').element as HTMLInputElement).value).toBe('جلسه');
  });
});

describe('TeamsView team creation', () => {
  it('rejects a bad tag and an empty name, then creates once with Persian digits normalised', async () => {
    const f = server([[/POST .*\/teams$/, { id: 't9' }], [/GET .*\/teams\/t9/, team]]);
    vi.stubGlobal('fetch', f);
    const w = await at('/teams', TeamsView);
    await w.get('#t-tag').setValue('A!');
    submitOf(w, '#t-name'); await flushPromises();
    expect(mutating(f)).toHaveLength(0);
    expect(w.get('#t-name').attributes('aria-invalid')).toBe('true');
    expect(w.get('#t-tag').attributes('aria-invalid')).toBe('true');
    expect(w.get('#t-game').attributes('aria-invalid')).toBe('true');

    await w.get('#t-name').setValue('  Alpha Team ');
    await w.get('#t-tag').setValue('AB۱');
    await pick(w, '#t-game', 'g1');
    submitOf(w, '#t-name'); submitOf(w, '#t-name'); await flushPromises();
    const posts = mutating(f);
    expect(posts).toHaveLength(1);
    expect(bodyOf(posts[0]!)).toEqual({ name: 'Alpha Team', tag: 'AB1', gameId: 'g1', organizationId: null, city: null });
  });
});

describe('ProfileView', () => {
  const profile = {
    id: 'usr_1', nickname: 'player_one', realName: null, bio: null, province: null, city: null, links: [], avatarUrl: null, games: [],
    privacy: { realName: 'private', bio: 'public', province: 'public', city: 'public', links: 'public', games: 'public', activityHours: 'public', equipment: 'public' },
    messagePolicy: 'everyone', lookingForTeam: { active: false, resume: null, gameIds: [], since: null }, version: 4,
  };
  it('refuses a too-short nickname without a request', async () => {
    const f = server([[/GET .*\/me\/profile/, profile], [/PATCH .*\/me\/profile/, profile]]);
    vi.stubGlobal('fetch', f);
    const w = await at('/account/profile', ProfileView);
    await w.get('#nick').setValue('ab');
    submitOf(w, '#nick'); await flushPromises();
    expect(mutating(f)).toHaveLength(0);
    expect(w.get('#nick').attributes('aria-invalid')).toBe('true');
    await w.get('#nick').setValue('player_two');
    submitOf(w, '#nick'); submitOf(w, '#nick'); await flushPromises();
    expect(mutating(f)).toHaveLength(1);
    expect(bodyOf(mutating(f)[0]!)).toMatchObject({ nickname: 'player_two', expectedVersion: 4 });
  });
  it('a game identity needs game/platform/value and is sent once with Latin digits', async () => {
    const f = server([[/GET .*\/me\/profile/, profile], [/POST .*\/me\/game-identities/, { id: 'gi1', verification: { state: 'unverified' } }]]);
    vi.stubGlobal('fetch', f);
    const w = await at('/account/profile', ProfileView);
    submitOf(w, '#gid-game'); await flushPromises();
    expect(mutating(f)).toHaveLength(0);
    expect(w.get('#gid-val').attributes('aria-invalid')).toBe('true');
    await pick(w, '#gid-game', 'g1');
    await w.get('#gid-plat').setValue('steam');
    await w.get('#gid-val').setValue(' ۷۶۵۶۱ ');
    submitOf(w, '#gid-game'); submitOf(w, '#gid-game'); await flushPromises();
    expect(mutating(f)).toHaveLength(1);
    expect(bodyOf(mutating(f)[0]!)).toEqual({ gameId: 'g1', platform: 'steam', value: '76561', visibility: 'public', method: 'manual' });
  });
});

describe('RecruitmentView application', () => {
  const ad = { id: 'ad1', team: { id: 't2', name: 'Beta', tag: 'BET', logoUrl: null }, kind: 'player', gameId: 'g1', role: 'entry', level: null, city: null, activityHours: null, description: 'need a player', state: 'open', createdAt: '2026-11-01T00:00:00Z' };
  it('a message over 2000 characters is refused; a valid one is sent trimmed exactly once', async () => {
    const f = server([[/GET .*\/recruitment\/ads/, { items: [ad], nextCursor: null }], [/POST .*\/recruitment\/ads\/ad1\/applications/, { id: 'app1' }]]);
    vi.stubGlobal('fetch', f);
    const w = await at('/recruitment', RecruitmentView);
    await button(w, t('rec.apply')).trigger('click');
    const box = () => new DOMWrapper(document.querySelector('.q-dialog textarea')!);
    await box().setValue('x'.repeat(2001));
    await button(w, t('rc.send')).trigger('click'); await flushPromises();
    expect(mutating(f)).toHaveLength(0);
    expect(box().attributes('aria-invalid')).toBe('true');
    await box().setValue('  سلام، آماده‌ام  ');
    const send = button(w, t('rc.send'));
    await send.trigger('click'); await send.trigger('click'); await flushPromises();
    expect(mutating(f)).toHaveLength(1);
    expect(bodyOf(mutating(f)[0]!)).toEqual({ message: 'سلام، آماده‌ام' });
  });
});

describe('MyRegistrationsView substitution', () => {
  const reg = {
    id: 'r1', trackingCode: 'TRK1', eventId: 'e1', disciplineId: 'd1', kind: 'team', teamId: 't1', displayName: 'Alpha', quotaKind: 'open', state: 'confirmed',
    roster: [{ principalId: 'usr_1', displayName: 'me', role: 'player', status: 'confirmed' }, { principalId: 'usr_2', displayName: 'bob', role: 'player', status: 'confirmed' }],
    formAnswers: {}, eligibility: { ok: true, issues: [] }, reservationExpiresAt: null, waitlisted: false, waitlistSeq: null, feeRial: 0, orderId: null, participationId: null, late: false,
    history: [], createdAt: '2026-11-01T00:00:00Z', version: 2,
  };
  it('a between-map swap needs its match, an emergency needs a reason, someone new must come in; a valid swap is sent once', async () => {
    const f = server([[/GET .*\/me\/registrations/, { items: [reg] }], [/POST .*\/registrations\/r1\/substitutions/, { ok: true }]]);
    vi.stubGlobal('fetch', f);
    const w = await at('/account/registrations', MyRegistrationsView);
    await w.get('#sb-o-r1').setValue('usr_2');
    await w.get('#sb-i-r1').setValue('usr_2');
    await w.get('#sb-k-r1').setValue('between_maps');
    submitOf(w, '#sb-i-r1'); await flushPromises();
    expect(mutating(f)).toHaveLength(0);
    expect(w.get('#sb-i-r1').attributes('aria-invalid')).toBe('true');
    expect(w.get('#sb-m-r1').attributes('aria-invalid')).toBe('true');

    await w.get('#sb-k-r1').setValue('emergency');
    await w.get('#sb-i-r1').setValue(' usr_۳ ');
    await w.get('#sb-r-r1').setValue('sick');
    submitOf(w, '#sb-i-r1'); await flushPromises();
    expect(mutating(f)).toHaveLength(0);
    expect(w.get('#sb-r-r1').attributes('aria-invalid')).toBe('true');

    await w.get('#sb-r-r1').setValue('player is sick');
    submitOf(w, '#sb-i-r1'); submitOf(w, '#sb-i-r1'); await flushPromises();
    const posts = mutating(f);
    expect(posts).toHaveLength(1);
    expect(bodyOf(posts[0]!)).toEqual({ kind: 'emergency', outPrincipalId: 'usr_2', inPrincipalId: 'usr_3', matchId: null, reason: 'player is sick', approvalId: null });
  });
});
