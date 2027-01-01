import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory } from 'vue-router';
import BroadcastAdminView from './views/BroadcastAdminView.vue';
import CaseView from './views/CaseView.vue';
import MatchRoomView from './views/MatchRoomView.vue';
import MessagesView from './views/MessagesView.vue';
import RefereeView from './views/RefereeView.vue';
import ResultsAdminView from './views/ResultsAdminView.vue';
import NewsroomView from './views/NewsroomView.vue';
import ArticleView from './views/ArticleView.vue';
import { pick } from './pick.testutil';
import { createAppRouter } from './router';
import { resetSession, setMe } from './session';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const asUser = (role?: string) => setMe({ principal: { id: 'usr_1', displayName: 'usr_1', locale: 'fa', timeZone: 'Asia/Tehran', kind: 'user' }, session: { id: 's1', principalId: 'usr_1', createdAt: '', expiresAt: '', lastSeenAt: '', revokedAt: null, userAgent: null, current: true }, grants: role ? [{ id: 'g1', principalId: 'usr_1', role, scope: { type: 'site', id: 'site' }, grantedBy: 'x', grantedAt: '', expiresAt: null, revokedAt: null, reason: null }] : [] } as never);
/** routes by URL substring (first hit wins); anything unmatched answers an empty list */
function server(routes: Array<[string, unknown]>) {
  return vi.fn((url: string) => {
    const hit = routes.find(([k]) => url.includes(k));
    if (hit && hit[1] === undefined) return Promise.resolve(json(404, { error: { code: 'NOT_FOUND', message: url, requestId: 'r' } }));
    return Promise.resolve(json(200, hit ? hit[1] : { items: [] }));
  });
}
async function at(path: string, component: unknown, role?: string) {
  asUser(role);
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
    // the sent text is cleared, so a second click cannot resend the same defence
    expect((w.get('#cs-def').element as HTMLTextAreaElement).value).toBe('');
    await w.get('#cs-def').element.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true })); await flushPromises();
    expect(mutating(fetchMock)).toHaveLength(1);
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
  it('opens a match that was made before its rules were set (no configuration)', async () => {
    vi.stubGlobal('fetch', server([['/room', { public: { ...pub, config: null }, private: { ...priv, config: null } }], ['/selection', undefined], ['/messages', { items: [] }], ['/realtime/events', { events: [], cursor: 1, serverTime: new Date().toISOString() }], ['/results', pub]]));
    const w = await at('/matches/m1', MatchRoomView);
    expect(w.find('h1').exists()).toBe(true);
  });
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
  it('refuses a winner that contradicts the maps and a best-of-3 score the winner cannot have', async () => {
    const { w, fetchMock } = await mountRoom();
    const form = () => w.get('#res-a').element.closest('form')!;
    await w.get('#res-w').setValue('1');
    await w.get('#res-a').setValue('2');
    await w.get('#res-b').setValue('0');
    form().dispatchEvent(new Event('submit', { cancelable: true })); await flushPromises();
    expect(mutating(fetchMock)).toHaveLength(0);
    expect(w.get('#res-w').attributes('aria-invalid')).toBe('true');
    await w.get('#res-w').setValue('0');
    await w.get('#res-a').setValue('1');
    form().dispatchEvent(new Event('submit', { cancelable: true })); await flushPromises();
    expect(mutating(fetchMock)).toHaveLength(0); // BO3: the winner needs exactly 2 maps
    expect(w.get('#res-w').attributes('aria-invalid')).toBe('true');
  });
});

describe('RefereeView integrity step', () => {
  it('closing a report needs a documented outcome (>= 5 chars) and sends it once', async () => {
    const fetchMock = server([['/integrity-reports/ir1/steps', { ok: true }], ['/integrity-reports', { items: [{ _id: 'ir1', category: 'cheating', state: 'investigating', description: 'aimbot' }] }]]);
    vi.stubGlobal('fetch', fetchMock);
    const w = await at('/referee', RefereeView, 'referee');
    await pick(w, '#ref-ev', 'e1');
    await w.get('#ref-ev').element.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true })); await flushPromises();
    const close = () => w.get('#n-ir1').element.closest('.p-ref-form')!.querySelector('button')!;
    expect(w.get('#n-ir1').element.closest('.p-ref-form')!.querySelectorAll('button')).toHaveLength(1); // only "close" from investigating
    close().click(); await flushPromises();
    expect(mutating(fetchMock)).toHaveLength(0);
    expect(w.get('#n-ir1').attributes('aria-invalid')).toBe('true');
    await w.get('#n-ir1').setValue('  no evidence found  ');
    close().click(); close().click(); await flushPromises();
    const posts = mutating(fetchMock);
    expect(posts).toHaveLength(1);
    expect(bodyOf(posts[0]!)).toEqual({ action: 'close', note: 'no evidence found', outcome: 'no evidence found' });
  });
});

describe('ResultsAdminView sanctions', () => {
  it('a temporary suspension without an end is refused before any request', async () => {
    const blockers = { unfinishedStages: [], openMatches: [], openCases: [], corrections: [], openObligationsRial: 0, canFinish: false, canClose: false };
    const fetchMock = server([['/events/e1/manage', { event: { version: 2 } }], ['/close-blockers', blockers], ['/sanctions', { ok: true }]]);
    vi.stubGlobal('fetch', fetchMock);
    const w = await at('/events/e1/live', ResultsAdminView);
    await w.findAll('[role="tab"]').find((b) => b.attributes('data-key') === 'sanctions')!.trigger('click');
    await pick(w, '#snc-r', 'part_1');
    await w.get('#snc-c').setValue('conduct.1');
    await w.get('#snc-re').setValue('repeated abuse in chat');
    await w.get('#snc-t').setValue('suspension_temporary');
    await w.get('#snc-r').element.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true })); await flushPromises();
    expect(mutating(fetchMock)).toHaveLength(0);
    await w.get('#snc-t').setValue('warning');
    await w.get('#snc-r').element.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await w.get('#snc-r').element.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true })); await flushPromises();
    const posts = mutating(fetchMock);
    expect(posts).toHaveLength(1);
    expect(bodyOf(posts[0]!)).toMatchObject({ subject: { kind: 'participation', ref: 'part_1', displayName: 'part_1' }, type: 'warning', until: null, clauseKey: 'conduct.1', reason: 'repeated abuse in chat' });
  });
});

describe('ResultsAdminView approvals', () => {
  it('asks for approval of exactly what will be done: this outcome, or reopening', async () => {
    const blockers = { unfinishedStages: [], openMatches: [], openCases: [], corrections: [], openObligationsRial: 0, canFinish: false, canClose: false };
    const match = { id: 'm1', state: 'final', sides: [{ displayName: 'A', roster: [] }, { displayName: 'B', roster: [] }] };
    const fetchMock = server([['/events/e1/manage', { event: { version: 2 } }], ['/close-blockers', blockers], ['/events/e1/schedule', { items: [match] }], ['/approvals', { id: 'apr_1', state: 'pending' }]]);
    vi.stubGlobal('fetch', fetchMock);
    const w = await at('/events/e1/live', ResultsAdminView);
    await w.findAll('[role="tab"]').find((b) => b.attributes('data-key') === 'correction')!.trigger('click');
    await w.get('#cor-m').setValue('m1');
    await w.get('#cor-w').setValue('0');
    await w.get('#cor-r').setValue('wrong winner recorded');
    for (const label of ['درخواست تأیید', 'درخواست تأیید بازگشایی']) { await w.findAll('button').find((b) => b.text() === label)!.trigger('click'); await flushPromises(); }
    expect(mutating(fetchMock).map(bodyOf)).toEqual([
      { action: 'match.result.correct', scope: { type: 'match', id: 'm1' }, payload: { outcome: { kind: 'win', winnerSide: 0, scores: null, maps: null } }, reason: 'wrong winner recorded' },
      { action: 'match.result.correct', scope: { type: 'match', id: 'm1' }, payload: { reopen: true }, reason: 'wrong winner recorded' },
    ]);
  });
});

describe('NewsroomView post editing', () => {
  const draftPost = { _id: 'p1', title: 'Final day', body: 'original body', state: 'draft', version: 3, kind: 'text', spoiler: false, source: 'reporter', visibility: [], internalNotes: [], reviewNote: null };
  const published = { ...draftPost, _id: 'p2', body: 'live body', state: 'published' };
  it('loads the ?event deep link, seeds the edit box from the post, and a published correction needs a reason', async () => {
    const fetchMock = server([['/news/p', { ok: true }], ['/queue', { items: [draftPost, published] }]]);
    vi.stubGlobal('fetch', fetchMock);
    const w = await at('/teams?event=e1', NewsroomView);
    expect((w.get('#eb-p1').element as HTMLTextAreaElement).value).toBe('original body');
    const save = (id: string) => w.get(`#eb-${id}`).element.closest('.k-stack')!.querySelector('.k-row button') as HTMLButtonElement;
    save('p2').click(); await flushPromises();
    expect(mutating(fetchMock)).toHaveLength(0);
    expect(w.get('#er-p2').attributes('aria-invalid')).toBe('true');
    save('p1').click(); save('p1').click(); await flushPromises();
    const patches = mutating(fetchMock);
    expect(patches).toHaveLength(1);
    expect(String(patches[0]![0])).toContain('/news/p1');
    expect(bodyOf(patches[0]!)).toEqual({ body: 'original body', reason: '', expectedVersion: 3 });
  });
});

describe('ArticleView comments', () => {
  it('a blank comment is refused; a real one is posted trimmed once', async () => {
    const post = { id: 'n1', slug: 'final', title: 'Final', body: 'b', media: [], format: 'article', category: 'news', tags: [], publishedAt: '2026-11-01T00:00:00Z' };
    const fetchMock = server([['/news/final/meta', { title: 'Final', description: '', canonical: 'https://x.ir/news/final', image: '', jsonLd: '{}' }], ['/news/final', post], ['/news/n1/comments', { items: [] }]]);
    vi.stubGlobal('fetch', fetchMock);
    const w = await at('/news/final', ArticleView);
    const box = w.find('textarea').exists() ? w.get('textarea') : w.get('form input');
    await box.setValue('   ');
    box.element.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true })); await flushPromises();
    expect(mutating(fetchMock)).toHaveLength(0);
    expect(box.attributes('aria-invalid')).toBe('true');
    await box.setValue('  great match  ');
    box.element.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    box.element.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true })); await flushPromises();
    expect(mutating(fetchMock)).toHaveLength(1);
    expect(bodyOf(mutating(fetchMock)[0]!)).toEqual({ text: 'great match' });
  });
});

describe('ArticleView links', () => {
  it('links to the public pages of the teams and players the story is about', async () => {
    const post = { id: 'n1', slug: 'final', title: 'Final', body: 'b', media: [], format: 'article', category: 'news', tags: [], publishedAt: '2026-11-01T00:00:00Z', teams: [{ id: 'team_1', name: 'تیم الف' }], players: [{ id: 'usr_2', nickname: 'علی رضا' }] };
    vi.stubGlobal('fetch', server([['/news/final/meta', { title: 'Final', description: '', canonical: 'https://x.ir/news/final', image: '', jsonLd: '{}' }], ['/news/final', post], ['/news/n1/comments', { items: [] }]]));
    const w = await at('/news/final', ArticleView);
    expect(w.findAll('.p-article-about a').map((a) => [a.text(), a.attributes('href')])).toEqual([['تیم الف', '/teams/team_1'], ['علی رضا', `/players/${encodeURIComponent('علی رضا')}`]]);
  });
});
