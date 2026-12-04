import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory } from 'vue-router';
import AdminUsersView from './views/AdminUsersView.vue';
import AdminSettingsView from './views/AdminSettingsView.vue';
import AdminRatingsView from './views/AdminRatingsView.vue';
import AdminReviewsView from './views/AdminReviewsView.vue';
import AdminIntegrationsView from './views/AdminIntegrationsView.vue';
import AdminTasksView from './views/AdminTasksView.vue';
import AdminPrivacyView from './views/AdminPrivacyView.vue';
import AdminTicketsView from './views/AdminTicketsView.vue';
import AdminReportsView from './views/AdminReportsView.vue';
import GamesView from './views/GamesView.vue';
import GameView from './views/GameView.vue';
import RulesView from './views/RulesView.vue';
import RulesPackageView from './views/RulesPackageView.vue';
import { t } from './i18n';
import { createAppRouter } from './router';
import { resetSession, setMe } from './session';
import { setLocale } from './settings';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const calls: Array<{ method: string; url: string; body: Record<string, unknown> | undefined }> = [];
const asAdmin = () => setMe({ principal: { id: 'usr_a', displayName: 'admin', locale: 'fa', timeZone: 'Asia/Tehran', kind: 'user' }, session: { id: 's1', principalId: 'usr_a', createdAt: '', expiresAt: '', lastSeenAt: '', revokedAt: null, userAgent: null, current: true }, grants: [{ id: 'g1', principalId: 'usr_a', role: 'platform_admin', scope: { type: 'site', id: 'site' }, grantedBy: 'x', grantedAt: '', expiresAt: null, revokedAt: null, reason: null }] } as never);
function stub(get: (url: string) => unknown, post: (url: string) => unknown = () => ({ ok: true })) {
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ method, url: String(url), body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined });
    return Promise.resolve(json(200, method === 'GET' ? get(String(url)) : post(String(url))));
  }));
}
const writes = (path: string) => calls.filter((c) => c.method !== 'GET' && c.url.includes(path));
const reads = (path: string) => calls.filter((c) => c.method === 'GET' && c.url.includes(path));
/** Dispatches submit on the form that holds `sel` — twice, synchronously, to prove the double-submit guard. */
async function submit(w: { get(s: string): { element: Element } }, sel: string, times = 1) {
  const form = (w.get(sel).element as HTMLInputElement).form!;
  for (let i = 0; i < times; i++) form.dispatchEvent(new Event('submit', { cancelable: true }));
  await flushPromises();
}
const invalid = (w: { get(s: string): { attributes(a: string): string | undefined } }, sel: string) => w.get(sel).attributes('aria-invalid') === 'true';
const items = () => ({ items: [] });
async function at(path: string, component: unknown) {
  asAdmin();
  const router = createAppRouter(createMemoryHistory());
  await router.push(path);
  await router.isReady();
  const w = mount(component as never, { global: { plugins: [router] }, attachTo: document.body });
  await flushPromises();
  return w;
}
beforeEach(() => {
  setLocale('fa');
  resetSession();
  vi.unstubAllGlobals();
  calls.length = 0;
  document.body.innerHTML = '';
});

describe('admin forms', () => {
  it('users search: a one-character query is blocked with an error; a valid query is sent once', async () => {
    stub(() => ({ items: [] }));
    const w = await at('/admin/users', AdminUsersView);
    const input = w.get('#u-q');
    await input.setValue('a');
    (input.element as HTMLInputElement).form!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flushPromises();
    expect(calls.filter((c) => c.url.includes('/admin/users'))).toHaveLength(0);
    expect(w.find('#u-q-error').exists()).toBe(true);
    await input.setValue('رضا');
    (input.element as HTMLInputElement).form!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flushPromises();
    const sent = calls.filter((c) => c.url.includes('/admin/users'));
    expect(sent).toHaveLength(1);
    expect(decodeURIComponent(sent[0]!.url)).toContain('q=رضا');
    expect(w.find('#u-q-error').exists()).toBe(false);
  });

  it('settings save stays disabled without a 5+ character reason and sends nothing', async () => {
    stub((url) => (url.includes('/admin/health') ? { at: '2026-12-04T00:00:00Z', alerts: [], providers: [], outbox: {}, outboxLagSeconds: 0, realtime: { lastSeq: 0, lastAt: null, floor: 0 }, notifications: { pending: 0, failed: 0 }, webhooks: { pending: 0, dead: 0 }, lastBackup: null, disk: null } : { keys: ['maintenance.banner'], items: [] }));
    const w = await at('/admin/settings', AdminSettingsView);
    const fields = w.findAll('input');
    const saveBtn = () => w.findAll('button').find((b) => b.text() === 'ذخیره')!;
    await fields[0]!.setValue('"hello"');
    await fields[1]!.setValue('کم');
    expect(saveBtn().attributes('disabled')).toBeDefined();
    await saveBtn().trigger('click');
    await flushPromises();
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
    await fields[1]!.setValue('اعلام تعمیرات شبانه');
    expect(saveBtn().attributes('disabled')).toBeUndefined();
    await saveBtn().trigger('click');
    await flushPromises();
    const put = calls.filter((c) => c.method === 'PUT');
    expect(put).toHaveLength(1);
    expect(put[0]!.body).toMatchObject({ reason: 'اعلام تعمیرات شبانه' });
  });

  it('settings: a count key rejects text and sends Persian digits as an integer, once', async () => {
    stub((url) => (url.includes('/admin/health') ? { at: '2026-12-04T00:00:00Z', alerts: [], providers: [], outbox: {}, outboxLagSeconds: 0, realtime: { lastSeq: 0, lastAt: null, floor: 0 }, notifications: { pending: 0, failed: 0 }, webhooks: { pending: 0, dead: 0 }, lastBackup: null, disk: null } : { keys: ['support.sla_hours'], items: [] }));
    const w = await at('/admin/settings', AdminSettingsView);
    const [value, reason] = w.findAll('input');
    const saveBtn = () => w.findAll('button').find((b) => b.text() === 'ذخیره')!;
    await value!.setValue('بیست');
    await reason!.setValue('تغییر زمان پاسخگویی');
    expect(value!.attributes('aria-invalid')).toBe('true');
    expect(saveBtn().attributes('disabled')).toBeDefined();
    await value!.setValue('۲۴');
    expect(value!.attributes('aria-invalid')).toBeUndefined();
    await saveBtn().trigger('click');
    await saveBtn().trigger('click');
    await flushPromises();
    expect(writes('/admin/settings/')).toHaveLength(1);
    expect(writes('/admin/settings/')[0]!.body).toEqual({ value: 24, reason: 'تغییر زمان پاسخگویی' });
  });

  it('rating system: empty form sends nothing; valid form posts once with Latin-digit numbers', async () => {
    stub(items);
    const w = await at('/admin/ratings', AdminRatingsView);
    await submit(w, '#rs-g');
    expect(writes('/ratings/systems')).toHaveLength(0);
    expect(invalid(w, '#rs-g')).toBe(true);
    expect(invalid(w, '#rs-rb')).toBe(true);
    await w.get('#rs-g').setValue('cs2');
    await w.get('#rs-m').setValue('5v5');
    await w.get('#rs-r').setValue('۱۶۰۰');
    await w.get('#rs-in').setValue('۹۰');
    await w.get('#rs-rb').setValue('استان محل سکونت');
    await w.get('#rs-el').setValue('بازیکنان ثبت‌نام‌شده');
    await submit(w, '#rs-g', 2);
    const sent = writes('/ratings/systems');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toMatchObject({ gameId: 'cs2', mode: '5v5', platform: null, inactivityDays: 90, params: { initialRating: 1600 } });
  });

  it('reviews: verified level needs a principal; sends normalized ids once', async () => {
    stub(items);
    const w = await at('/admin/reviews', AdminReviewsView);
    await w.findAll('[role="tab"]').find((b) => b.attributes('data-key') === 'levels')!.trigger('click');
    await submit(w, '#vl-p');
    expect(writes('/verified-level')).toHaveLength(0);
    expect(invalid(w, '#vl-p')).toBe(true);
    await w.get('#vl-p').setValue('usr_۱۲');
    await w.get('#vl-g').setValue('cs2');
    await w.get('#vl-v').setValue('Level ۱۰');
    await submit(w, '#vl-p', 2);
    const sent = writes('/verified-level');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toContain('/admin/players/usr_12/verified-level');
    expect(sent[0]!.body).toEqual({ gameId: 'cs2', value: 'Level 10' });
  });

  it('integrations: non-http origins and short partner names are blocked; partner is created once', async () => {
    stub((url) => (url.includes('/readiness') ? { at: '', ready: false, rows: [] } : url.includes('/allowlist') ? { origins: [] } : items()), () => ({ id: 'pc1', keyId: 'k1', secret: 's1' }));
    const w = await at('/admin/integrations', AdminIntegrationsView);
    await w.get('#pv-n').setValue('پیامک');
    await w.get('#pv-o').setValue('mailto:a@b.ir');
    await submit(w, '#pv-n');
    expect(writes('/admin/providers')).toHaveLength(0);
    expect(invalid(w, '#pv-o')).toBe(true);
    await w.get('#pt-n').setValue('ab');
    await submit(w, '#pt-n');
    expect(writes('/admin/partners')).toHaveLength(0);
    expect(invalid(w, '#pt-n')).toBe(true);
    await w.get('#pt-n').setValue('شریک رسانه‌ای');
    await w.get('#pt-q').setValue('۱۲۰');
    await w.get('#pt-e').setValue('ev_1, ev_2');
    await submit(w, '#pt-n', 2);
    const sent = writes('/admin/partners');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toEqual({ name: 'شریک رسانه‌ای', scopes: ['events:read', 'results:read'], eventIds: ['ev_1', 'ev_2'], quotaPerMinute: 120 });
  });

  it('tasks: short title sends nothing; create and handover send normalized ids once each', async () => {
    const task = { _id: 'tsk_1', title: 'بررسی', description: '', ownerId: null, dueAt: null, priority: 'normal', state: 'open', notes: [], handovers: [], version: 1 };
    stub(() => ({ items: [task] }));
    const w = await at('/admin/tasks', AdminTasksView);
    await w.get('#tk-t').setValue('ab');
    await submit(w, '#tk-t');
    expect(writes('/admin/tasks')).toHaveLength(0);
    expect(invalid(w, '#tk-t')).toBe(true);
    await w.get('#tk-t').setValue('بررسی سرورها');
    await w.get('#tk-o').setValue('usr_۲');
    await submit(w, '#tk-t', 2);
    expect(writes('/admin/tasks')).toHaveLength(1);
    expect(writes('/admin/tasks')[0]!.body).toMatchObject({ scope: { type: 'site', id: 'site' }, title: 'بررسی سرورها', ownerId: 'usr_2', dueAt: null });
    const inputs = w.findAll('input');
    await inputs.find((i) => i.attributes('placeholder') === t('a7.tasks.to'))!.setValue('usr_۳');
    await inputs.find((i) => i.attributes('placeholder') === t('a7.tasks.handNote'))!.setValue('تحویل شیفت شب');
    const btn = w.findAll('button').find((b) => b.text() === t('a7.tasks.handover'))!;
    await btn.trigger('click');
    await btn.trigger('click');
    await flushPromises();
    expect(writes('/handover')).toHaveLength(1);
    expect(writes('/handover')[0]!.body).toEqual({ to: 'usr_3', note: 'تحویل شیفت شب' });
  });

  it('privacy: hold needs a 5+ character reason; legal publish reloads the version history', async () => {
    stub(items);
    const w = await at('/admin/privacy', AdminPrivacyView);
    await w.get('#hd-i').setValue('usr_۵');
    await w.get('#hd-r').setValue('کم');
    await submit(w, '#hd-i');
    expect(writes('/admin/holds')).toHaveLength(0);
    expect(invalid(w, '#hd-r')).toBe(true);
    await w.get('#hd-r').setValue('پرونده حقوقی باز');
    await submit(w, '#hd-i', 2);
    expect(writes('/admin/holds')).toHaveLength(1);
    expect(writes('/admin/holds')[0]!.body).toEqual({ kind: 'principal', id: 'usr_5', reason: 'پرونده حقوقی باز' });
    await w.get('#lg-t').setValue('شرایط استفاده');
    await w.get('#lg-b').setValue('متن کامل شرایط استفاده از سامانه برای همه کاربران');
    await submit(w, '#lg-t', 2);
    expect(writes('/admin/legal')).toHaveLength(1);
    expect(reads('/admin/legal/terms/history')).toHaveLength(1);
  });

  it('tickets: an empty reply is blocked; reply and assignee are sent once with a normalized id', async () => {
    const row = { _id: 'tkt_1', subject: 'مشکل پرداخت', state: 'open', priority: 'normal', category: 'payment', assigneeId: null, slaDueAt: '2026-12-05T00:00:00Z', overdue: false, links: { eventId: null, matchId: null, paymentId: null } };
    stub((url) => (url.includes('/support/tickets/tkt_1') ? { ...row, links: {}, messages: [], history: [], version: 1 } : url.includes('/admin/tickets') ? { items: [row] } : items()));
    const w = await at('/admin/tickets', AdminTicketsView);
    await w.get('.p-tk-item').trigger('click');
    await flushPromises();
    await submit(w, 'textarea');
    expect(writes('/reply')).toHaveLength(0);
    expect(invalid(w, 'textarea')).toBe(true);
    await w.get('textarea').setValue('پرداخت شما بررسی شد');
    await submit(w, 'textarea', 2);
    expect(writes('/reply')).toHaveLength(1);
    expect(writes('/reply')[0]!.body).toEqual({ text: 'پرداخت شما بررسی شد', internal: false });
    await w.get('#tk-as').setValue('usr_۷');
    const btn = w.findAll('button').find((b) => b.text() === t('a7.tickets.assign'))!;
    await btn.trigger('click');
    await btn.trigger('click');
    await flushPromises();
    expect(writes('/admin/tickets/tkt_1')).toHaveLength(1);
    expect(writes('/admin/tickets/tkt_1')[0]!.body).toEqual({ assigneeId: 'usr_7' });
  });

  it('reports: the range is sent as UTC instants and a double submit runs once', async () => {
    stub(() => ({}));
    const w = await at('/admin/reports', AdminReportsView);
    expect(reads('/admin/reports')).toHaveLength(1);
    const u = new URL(reads('/admin/reports')[0]!.url, 'http://x');
    expect(u.searchParams.get('from')).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(Date.parse(u.searchParams.get('to')!)).toBeGreaterThan(Date.parse(u.searchParams.get('from')!));
    const form = w.get('form').element as HTMLFormElement;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await flushPromises();
    expect(reads('/admin/reports')).toHaveLength(2);
  });

  it('games: an invalid slug is blocked; a valid game posts once with Latin digits and split lists', async () => {
    stub((url) => (url.includes('/catalog/modules') ? { items: [{ id: 'team', family: 'team', label: 'Team', testOnly: false, resultFields: [], scoringModel: '', tieBreakOrder: [] }] } : items()));
    const w = await at('/games', GamesView);
    await w.get('#ng-slug').setValue('CS 2');
    await submit(w, '#ng-slug');
    expect(writes('/catalog/games')).toHaveLength(0);
    expect(invalid(w, '#ng-slug')).toBe(true);
    await w.get('#ng-slug').setValue('cs۲');
    await w.get('#ng-title').setValue('Counter-Strike 2');
    await w.get('#ng-pub').setValue('Valve');
    await w.get('#ng-plat').setValue('pc، ps5');
    await w.get('#ng-modes').setValue('5v5');
    await submit(w, '#ng-slug', 2);
    expect(writes('/catalog/games')).toHaveLength(1);
    expect(writes('/catalog/games')[0]!.body).toMatchObject({ slug: 'cs2', platforms: ['pc', 'ps5'], modes: ['5v5'], moduleId: 'team' });
  });

  it('game readiness: missing version is blocked; Persian-digit version is sent once in Latin digits', async () => {
    const game = { id: 'g1', slug: 'cs2', title: 'CS2', publisher: 'Valve', platforms: ['pc'], modes: ['5v5'], regions: [], family: 'team', moduleId: 'team', references: [], capabilities: {}, state: 'proposed', readiness: [], version: 3 };
    stub((url) => (url.includes('/catalog/modules') ? items() : game));
    const w = await at('/games/g1', GameView);
    await submit(w, '#gr-v');
    expect(writes('/readiness')).toHaveLength(0);
    expect(invalid(w, '#gr-v')).toBe(true);
    await w.get('#gr-v').setValue('۱.۲');
    await w.get('#gr-p').setValue('pc');
    await w.get('#gr-m').setValue('5v5');
    await submit(w, '#gr-v', 2);
    expect(writes('/readiness')).toHaveLength(1);
    expect(writes('/readiness')[0]!.body).toEqual({ version: '1.2', platform: 'pc', mode: '5v5', state: 'ready', evidence: null });
  });

  it('new rules package: a source URL is required; clauses with Persian digits are sent once as numbers', async () => {
    stub(items);
    const w = await at('/rules', RulesView);
    await w.get('#nr-game').setValue('cs2');
    await w.get('#nr-title').setValue('قوانین لیگ');
    await w.get('#nr-ver').setValue('۲.۰');
    await w.get('#nr-app').setValue('همه رویدادهای ۵ نفره');
    await w.get('#nr-cl').setValue('[{"key":"match.bo","kind":"mandatory","value":۳,"citation":"بند ۱"}]');
    await submit(w, '#nr-game');
    expect(writes('/rules')).toHaveLength(0);
    expect(invalid(w, '#nr-src')).toBe(true);
    await w.get('#nr-src').setValue('https://example.ir/rules.pdf');
    await submit(w, '#nr-game', 2);
    const sent = writes('/rules');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toMatchObject({ gameId: 'cs2', version: '2.0', sourceUrl: 'https://example.ir/rules.pdf', scope: { kind: 'catalog', ref: 'cs2' } });
    expect((sent[0]!.body!['clauses'] as Array<Record<string, unknown>>)[0]).toMatchObject({ key: 'match.bo', value: 3, citation: 'بند 1' });
  });

  it('rules settings check: values outside the contract are blocked; valid settings are sent once', async () => {
    const pkg = { id: 'rp1', gameId: 'cs2', scope: { kind: 'catalog', ref: 'cs2' }, title: 'قوانین', versionLabel: '1', state: 'published', testOnly: false, label: null, sourceUrl: null, reviewedAt: null, nextReviewDueAt: null, applicability: 'همه', translationFa: { reviewed: true, text: null }, clauses: [], clausesHash: 'h', publisherRights: { reviewed: true, restrictions: null }, adaptedFrom: null, supersededBy: null, version: 1, blockers: [] };
    stub(() => pkg, () => ({ ok: true, violations: [] }));
    const w = await at('/rules/rp1', RulesPackageView);
    const btn = () => w.findAll('button').find((b) => b.text() === t('adm.validate'))!;
    await w.get('#vs-json').setValue('{"match.bo": null}');
    await btn().trigger('click');
    await flushPromises();
    expect(writes('/validate-settings')).toHaveLength(0);
    expect(invalid(w, '#vs-json')).toBe(true);
    await w.get('#vs-json').setValue('{"match.bo": ۳}');
    await btn().trigger('click');
    await btn().trigger('click');
    await flushPromises();
    expect(writes('/validate-settings')).toHaveLength(1);
    expect(writes('/validate-settings')[0]!.body).toEqual({ settings: { 'match.bo': 3 } });
  });
});
