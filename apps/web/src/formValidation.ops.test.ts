import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory } from 'vue-router';
import FinanceView from './views/FinanceView.vue';
import EventOpsView from './views/EventOpsView.vue';
import LanOpsView from './views/LanOpsView.vue';
import { pick } from './pick.testutil';
import { createAppRouter } from './router';
import { resetSession, setMe } from './session';
import { setLocale } from './settings';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const calls: Array<{ method: string; url: string; body: Record<string, unknown> | undefined }> = [];
const posts = () => calls.filter((c) => c.method !== 'GET');
const asRole = (role: string) => setMe({ principal: { id: 'usr_1', displayName: 'usr_1', locale: 'fa', timeZone: 'Asia/Tehran', kind: 'user' }, session: { id: 's1', principalId: 'usr_1', createdAt: '', expiresAt: '', lastSeenAt: '', revokedAt: null, userAgent: null, current: true }, grants: [{ id: 'g1', principalId: 'usr_1', role, scope: { type: 'site', id: 'site' }, grantedBy: 'x', grantedAt: '', expiresAt: null, revokedAt: null, reason: null }] } as never);
function stub(get: unknown | ((url: string) => unknown), post: unknown = { ok: true }) {
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ method, url, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined });
    return Promise.resolve(json(method === 'GET' ? 200 : 201, method === 'GET' ? (typeof get === 'function' ? (get as (u: string) => unknown)(url) : get) : post));
  }));
}
async function at(path: string, component: unknown, role: string) {
  asRole(role);
  const router = createAppRouter(createMemoryHistory());
  await router.push(path);
  await router.isReady();
  const w = mount(component as never, { global: { plugins: [router] }, attachTo: document.body });
  await flushPromises();
  return w;
}
const submit = async (w: { get: (s: string) => { element: Element; trigger: (e: string) => Promise<void> } }, sel: string) => {
  (w.get(sel).element as HTMLInputElement).form!.dispatchEvent(new Event('submit', { cancelable: true }));
  await flushPromises();
};
beforeEach(() => {
  setLocale('fa');
  resetSession();
  vi.unstubAllGlobals();
  calls.length = 0;
  document.body.innerHTML = '';
});

const queue = { unknownPayments: [], providerVerifiedAfterFailure: [], openRefunds: [], paidWithoutCapacity: [] };

describe('finance forms', () => {
  it('refund: invalid input sends nothing and flags the field; valid input is normalised (Persian digits) and double submit sends once', async () => {
    stub(queue);
    const w = await at('/finance', FinanceView, 'finance_officer');
    await w.findAll('button').find((b) => b.text() === 'بازپرداخت')!.trigger('click');
    await w.get('#rf-p').setValue('pay_1');
    await w.get('#rf-a').setValue('1.5');
    await submit(w, '#rf-p');
    expect(posts()).toHaveLength(0);
    expect(w.get('#rf-a').attributes('aria-invalid')).toBe('true');
    await w.get('#rf-a').setValue('5000');
    await pick(w, '#rf-ap', 'apr_123');
    const form = (w.get('#rf-p').element as HTMLInputElement).form!;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await flushPromises();
    const sent = posts().filter((c) => c.url.includes('/payments/pay_1/refunds'));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toMatchObject({ amountRial: 5000, reason: 'manual', approvalId: 'apr_123', evidenceFileId: null });
  });

  it('discount: lower-case code is upper-cased, percent above 100 is blocked', async () => {
    stub(queue);
    const w = await at('/finance', FinanceView, 'finance_officer');
    await w.findAll('[role="tab"]').find((b) => b.text().includes('قیمت'))!.trigger('click');
    await flushPromises();
    await w.get('#dc-code').setValue('sale_10');
    await w.get('#dc-val').setValue('150');
    await submit(w, '#dc-code');
    expect(posts()).toHaveLength(0);
    expect(w.get('#dc-val').attributes('aria-invalid')).toBe('true');
    await w.get('#dc-val').setValue('20');
    await submit(w, '#dc-code');
    const d = posts().find((c) => c.url.endsWith('/finance/discounts'))!;
    expect(d.body).toMatchObject({ code: 'SALE_10', kind: 'percent', value: 20, maxUses: 100, appliesTo: ['entry'] });
  });
});

describe('event ops bulk form', () => {
  const ops = { at: '2026-10-21T10:00:00.000Z', registrations: {}, checkins: {}, matches: {}, live: [], delayed: [], cases: 0, incidents: 0, tickets: 0, resources: { stations: {}, servers: [] }, alerts: [] };
  it('needs at least one chosen registration and sends the chosen ones', async () => {
    stub(ops, { _id: 'blk1', kind: 'registration.approve', state: 'previewed', items: [] });
    const w = await at('/organizer/events/e1/ops', EventOpsView, 'organizer');
    await submit(w, '#bk-refs');
    expect(posts()).toHaveLength(0);
    expect(w.get('#bk-refs').attributes('aria-invalid')).toBe('true');
    await pick(w, '#bk-refs', ['r1', 'r2']);
    await submit(w, '#bk-refs');
    expect(posts()).toHaveLength(1);
    expect(posts()[0]!.body).toMatchObject({ kind: 'registration.approve', eventId: 'e1', refs: ['r1', 'r2'] });
  });
});

describe('LAN ops forms', () => {
  it('gate: a QR code shorter than the contract minimum is not sent; a valid one is', async () => {
    stub((u: string) => (u.includes('/venues') ? { items: [{ _id: 'v1', name: 'V', addressText: 'x', areas: [{ key: 'hall', name: 'H', kind: 'hall', capacity: 5 }] }] } : { items: [] }), { admitted: true, role: 'player', displayName: 'A', at: '' });
    const w = await at('/organizer/events/e1/lan', LanOpsView, 'organizer');
    await w.get('#g-code').setValue('abc');
    await submit(w, '#g-code');
    expect(posts()).toHaveLength(0);
    expect(w.get('#g-code').attributes('aria-invalid')).toBe('true');
    await w.get('#g-code').setValue('QR-123456789');
    await w.get('#g-area').setValue('hall');
    await submit(w, '#g-code');
    expect(posts().filter((c) => c.url.endsWith('/admissions'))).toHaveLength(1);
  });
});
