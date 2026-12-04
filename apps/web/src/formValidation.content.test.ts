import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory } from 'vue-router';
import BroadcastAdminView from './views/BroadcastAdminView.vue';
import CaseView from './views/CaseView.vue';
import MatchRoomView from './views/MatchRoomView.vue';
import MessagesView from './views/MessagesView.vue';
import { createAppRouter } from './router';
import { resetSession, setMe } from './session';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const asUser = () => setMe({ principal: { id: 'usr_1', displayName: 'usr_1', locale: 'fa', timeZone: 'Asia/Tehran', kind: 'user' }, session: { id: 's1', principalId: 'usr_1', createdAt: '', expiresAt: '', lastSeenAt: '', revokedAt: null, userAgent: null, current: true }, grants: [] } as never);
/** routes by URL substring (first hit wins); anything unmatched answers an empty list */
function server(routes: Array<[string, unknown]>) {
  return vi.fn((url: string) => {
    const hit = routes.find(([k]) => url.includes(k));
    if (hit && hit[1] === undefined) return Promise.resolve(json(404, { error: { code: 'NOT_FOUND', message: url, requestId: 'r' } }));
    return Promise.resolve(json(200, hit ? hit[1] : { items: [] }));
  });
}
async function at(path: string, component: unknown) {
  asUser();
  const router = createAppRouter(createMemoryHistory());
  await router.push(path); await router.isReady();
  const w = mount(component as never, { attachTo: document.body, global: { plugins: [router] } });
  await flushPromises();
  return w;
}
const mutating = (f: ReturnType<typeof vi.fn>) => f.mock.calls.filter((c) => ['POST', 'PATCH', 'PUT', 'DELETE'].includes(String((c[1] as RequestInit | undefined)?.method)));
const bodyOf = (call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body));
afterEach(() => { vi.unstubAllGlobals(); resetSession(); document.body.innerHTML = ''; });

describe('MessagesView', () => {
  it('rejects a blank message, then sends the trimmed text exactly once', async () => {
    const fetchMock = server([['/chat/rooms/r1/messages', { items: [] }], ['/chat/rooms', { items: [{ id: 'r1', kind: 'dm', title: 'علی' }] }]]);
    vi.stubGlobal('fetch', fetchMock);
    const w = await at('/messages?room=r1', MessagesView);
    await w.get('#msg-t').setValue('   ');
    await w.get('form.p-msg-form').trigger('submit'); await flushPromises();
    expect(mutating(fetchMock)).toHaveLength(0);
    expect(w.get('#msg-t').attributes('aria-invalid')).toBe('true');
    await w.get('#msg-t').setValue('  سلام  ');
    await w.get('form.p-msg-form').trigger('submit');
    await w.get('form.p-msg-form').trigger('submit');
    await flushPromises();
    const posts = mutating(fetchMock);
    expect(posts).toHaveLength(1);
    expect(bodyOf(posts[0]!)).toEqual({ text: 'سلام' });
  });
});

describe('CaseView defence', () => {
  const kase = { _id: 'c1', eventId: 'e1', matchId: 'm1', category: 'result', claim: 'wrong score', state: 'filed', role: 'party', deadlines: { defenseBy: null, appealBy: null, fileBy: null }, decisions: [], defense: [], requests: [] };
  it('needs at least 10 characters before the defence is sent', async () => {
    const fetchMock = server([['/cases/c1', kase]]);
    vi.stubGlobal('fetch', fetchMock);
    const w = await at('/cases/c1', CaseView);
    await w.get('#cs-def').setValue('short');
    await w.get('#cs-def').element.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true })); await flushPromises();
    expect(mutating(fetchMock)).toHaveLength(0);
    expect(w.get('#cs-def').attributes('aria-invalid')).toBe('true');
    await w.get('#cs-def').setValue('  this is my full defence  ');
    await w.get('#cs-def').element.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true })); await flushPromises();
    const posts = mutating(fetchMock);
    expect(posts).toHaveLength(1);
    expect(bodyOf(posts[0]!)).toEqual({ text: 'this is my full defence', fileIds: [] });
  });
});

describe('BroadcastAdminView', () => {
  it('only accepts https addresses for archive videos', async () => {
    const fetchMock = server([['/broadcast/events/e1/media', { ok: true }]]);
    vi.stubGlobal('fetch', fetchMock);
    const w = await at('/organizer/events/e1/broadcast', BroadcastAdminView);
    await w.get('#vd-t').setValue('Grand final');
    await w.get('#vd-u').setValue('http://cdn.example.ir/final.mp4');
    await w.get('#vd-u').element.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true })); await flushPromises();
    expect(mutating(fetchMock)).toHaveLength(0);
    expect(w.get('#vd-u').attributes('aria-invalid')).toBe('true');
    await w.get('#vd-u').setValue('https://cdn.example.ir/final.mp4');
    await w.get('#vd-u').element.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true })); await flushPromises();
    const posts = mutating(fetchMock).filter((c) => String(c[0]).includes('/media'));
    expect(posts).toHaveLength(1);
    expect(bodyOf(posts[0]!)).toMatchObject({ title: 'Grand final', url: 'https://cdn.example.ir/final.mp4', matchId: null });
  });
  it('rejects a stream delay outside 0..3600', async () => {
    const fetchMock = server([]);
    vi.stubGlobal('fetch', fetchMock);
    const w = await at('/organizer/events/e1/broadcast', BroadcastAdminView);
    await w.get('#bs-l').setValue('Main');
    await w.get('#bs-k').setValue('abc');
    await w.get('#bs-d').setValue('9999');
    await w.get('#bs-l').element.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true })); await flushPromises();
    expect(mutating(fetchMock)).toHaveLength(0);
    expect(w.get('#bs-d').attributes('aria-invalid')).toBe('true');
  });
});

describe('MatchRoomView result entry', () => {
  const pub = { id: 'm1', eventId: 'e1', stageId: 's1', kind: 'head_to_head', state: 'live', scheduledAt: null, estimated: false, slot: null, sides: [{ displayName: 'تیم الف', roster: [] }, { displayName: 'تیم ب', roster: [] }], config: { bestOf: 3, mode: '5v5', gameVersion: 'test', mapPool: [], override: null }, outcome: null, provisional: false, publicNotice: null, stationLabel: null, version: 3, stage: null, timeline: [], serverTime: new Date().toISOString() };
  const priv = { side: 0, official: false, config: { vetoSequence: [], undecided: [], pauses: {}, disconnect: {}, bestOf: 3 }, ready: [], countdownTo: null, referees: [], run: null, lobbyAvailable: false, calls: [], result: null, openCaseId: null };
  const mountRoom = async () => {
    const fetchMock = server([['/room', { public: pub, private: priv }], ['/selection', undefined], ['/messages', { items: [] }], ['/realtime/events', { events: [], cursor: 1, serverTime: new Date().toISOString() }], ['/results', pub]]);
    vi.stubGlobal('fetch', fetchMock);
    return { fetchMock, w: await at('/matches/m1', MatchRoomView) };
  };
  it('blocks negative / fractional scores and sends integers with Persian digits normalised', async () => {
    const { w, fetchMock } = await mountRoom();
    const form = () => w.get('#res-a').element.closest('form')!;
    await w.get('#res-a').setValue('-1');
    await w.get('#res-b').setValue('1.5');
    form().dispatchEvent(new Event('submit', { cancelable: true })); await flushPromises();
    expect(mutating(fetchMock)).toHaveLength(0);
    expect(w.get('#res-a').attributes('aria-invalid')).toBe('true');
    expect(w.get('#res-b').attributes('aria-invalid')).toBe('true');
    await w.get('#res-a').setValue('۲');
    await w.get('#res-b').setValue('1');
    form().dispatchEvent(new Event('submit', { cancelable: true }));
    form().dispatchEvent(new Event('submit', { cancelable: true }));
    await flushPromises();
    const posts = mutating(fetchMock).filter((c) => String(c[0]).endsWith('/matches/m1/results'));
    expect(posts).toHaveLength(1);
    expect(bodyOf(posts[0]!)).toEqual({ outcome: { kind: 'win', winnerSide: 0, maps: [2, 1] }, evidenceFileIds: [] });
  });
});
