import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory } from 'vue-router';
import { QDateField } from '@esp/ui';
import OrganizerEventsView from './views/OrganizerEventsView.vue';
import { createAppRouter } from './router';
import { resetSession, setMe } from './session';

/** Organizer panel create-event form (EVT-001/002) → POST /api/v1/events. */
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const grant = (role: string, scope: { type: string; id: string }) => ({ id: `g_${role}_${scope.id}`, principalId: 'usr_1', role, scope, grantedBy: 'x', grantedAt: '', expiresAt: null, revokedAt: null, reason: null });
const me = (grants: unknown[]) => ({
  principal: { id: 'usr_1', displayName: 'usr_1', locale: 'fa', timeZone: 'Asia/Tehran', kind: 'user' },
  session: { id: 's1', principalId: 'usr_1', createdAt: '', expiresAt: '', lastSeenAt: '', revokedAt: null, userAgent: null, current: true },
  grants,
});
type Call = { url: string; method: string; body: unknown };

function backend(createResponse: () => Response) {
  const calls: Call[] = [];
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (method === 'POST' && /\/api\/v1\/events$/.test(url)) return createResponse();
    if (url.includes('/organizations/org_a/events')) return json(200, { items: [{ id: 'evt_old', name: 'رویداد قبلی', state: 'draft', startsAt: null }] });
    return json(200, {});
  });
  return { calls, fetchMock };
}

async function mountView(fetchMock: ReturnType<typeof vi.fn>) {
  vi.stubGlobal('fetch', fetchMock);
  setMe(me([grant('organizer', { type: 'organization', id: 'org_a' })]) as never);
  const router = createAppRouter(createMemoryHistory());
  await router.push('/organizer');
  const w = mount(OrganizerEventsView, { global: { plugins: [router] }, attachTo: document.body });
  await flushPromises();
  return { w, router };
}

beforeEach(() => {
  resetSession();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('organizer create-event form', () => {
  it('lists the organization events, submits the Persian form as the API payload and navigates to the new event', async () => {
    const { calls, fetchMock } = backend(() => json(201, { id: 'evt_new', name: 'جام', state: 'draft', version: 0 }));
    const { w, router } = await mountView(fetchMock);
    expect(w.text()).toContain('رویداد قبلی');
    const submit = w.get('form button[type=submit]');
    expect(submit.attributes('disabled')).toBeDefined(); // name + slug are required

    await w.get('#ev-name').setValue('جام قهرمانی ۱۴۰۵');
    await w.get('#ev-slug').setValue('cup-1405');
    await w.get('#ev-vis').setValue('private');
    await w.get('#ev-pres').setValue('hybrid');
    const dates = w.findAllComponents(QDateField);
    expect(dates).toHaveLength(2);
    dates[0]!.vm.$emit('update:modelValue', '2026-12-10T18:00:00+03:30');
    dates[1]!.vm.$emit('update:modelValue', '2026-12-11T22:30:00+03:30');
    await w.get('#ev-desc').setValue('توضیحات رویداد');
    await w.get('#ev-ct').setValue('شرایط لغو');
    await w.get('#ev-dt').setValue('شرایط اعتراض');
    await w.get('#ev-rt').setValue('بازپرداخت کامل تا پایان مهلت');
    await w.get('#ev-pt').setValue('قهرمان');
    await w.get('#ev-pr').setValue('5000000');
    await flushPromises();
    expect(w.get('form button[type=submit]').attributes('disabled')).toBeUndefined();

    await w.get('form').trigger('submit');
    await flushPromises();

    const post = calls.find((c) => c.method === 'POST' && c.url.endsWith('/api/v1/events'));
    expect(post).toBeTruthy();
    expect(post!.body).toEqual({
      organizerOrgId: 'org_a',
      name: 'جام قهرمانی ۱۴۰۵',
      slug: 'cup-1405',
      visibility: 'private',
      presence: 'hybrid',
      startsAt: '2026-12-10T14:30:00.000Z', // Tehran wall time 18:00 (+03:30) → UTC
      endsAt: '2026-12-11T19:00:00.000Z',
      description: 'توضیحات رویداد',
      contact: null,
      refundPolicy: { beforeDeadlinePercent: 100, afterDeadlinePercent: 50, onEventCancelPercent: 100, onDisqualificationPercent: 0, text: 'بازپرداخت کامل تا پایان مهلت' },
      cancellationTerms: 'شرایط لغو',
      disputeTerms: 'شرایط اعتراض',
      prizes: [{ key: 'first', title: 'قهرمان', kind: 'cash', amountRial: 5_000_000, responsible: 'organizer' }],
    });
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/organizer/events/evt_new'), { timeout: 5000 });
    expect(w.find('.q-alert').exists()).toBe(false);
    w.unmount();
  });

  it('omits empty optional fields (null dates, no refund policy, no prizes)', async () => {
    const { calls, fetchMock } = backend(() => json(201, { id: 'evt_min' }));
    const { w } = await mountView(fetchMock);
    await w.get('#ev-name').setValue('لیگ');
    await w.get('#ev-slug').setValue('  league  ');
    await w.get('form').trigger('submit');
    await flushPromises();
    const post = calls.find((c) => c.method === 'POST' && c.url.endsWith('/api/v1/events'))!;
    expect(post.body).toMatchObject({ name: 'لیگ', slug: 'league', startsAt: null, endsAt: null, refundPolicy: null, prizes: [], description: null, cancellationTerms: null });
    w.unmount();
  });

  it('renders the server validation error and stays on the form', async () => {
    const { fetchMock } = backend(() => json(400, { error: { code: 'VALIDATION_FAILED', message: 'request validation failed', requestId: 'r1', details: [{ path: '/slug', message: 'Invalid string' }] } }));
    const { w, router } = await mountView(fetchMock);
    await w.get('#ev-name').setValue('جام');
    await w.get('#ev-slug').setValue('Bad Slug');
    await w.get('form').trigger('submit');
    await flushPromises();
    const alert = w.find('.q-alert');
    expect(alert.exists()).toBe(true);
    expect(alert.text().length).toBeGreaterThan(0);
    expect(router.currentRoute.value.fullPath).toBe('/organizer');
    expect((w.get('#ev-name').element as HTMLInputElement).value).toBe('جام'); // input kept
    w.unmount();
  });

  it('renders a slug conflict (409) without navigating', async () => {
    const { fetchMock } = backend(() => json(409, { error: { code: 'CONFLICT', message: 'slug already in use', requestId: 'r2' } }));
    const { w, router } = await mountView(fetchMock);
    await w.get('#ev-name').setValue('جام');
    await w.get('#ev-slug').setValue('taken');
    await w.get('form').trigger('submit');
    await flushPromises();
    expect(w.find('.q-alert').exists()).toBe(true);
    expect(router.currentRoute.value.fullPath).toBe('/organizer');
    w.unmount();
  });

  // BUG: the form has no client-side (and the API no server-side) check that the end is after the start;
  // the request goes out and the API accepts it. Unskip once a date-order check exists.
  it.skip('BUG: blocks an end date before the start date', async () => {
    const { calls, fetchMock } = backend(() => json(201, { id: 'evt_x' }));
    const { w } = await mountView(fetchMock);
    await w.get('#ev-name').setValue('جام');
    await w.get('#ev-slug').setValue('cup');
    const dates = w.findAllComponents(QDateField);
    dates[0]!.vm.$emit('update:modelValue', '2026-12-11T18:00:00+03:30');
    dates[1]!.vm.$emit('update:modelValue', '2026-12-10T18:00:00+03:30');
    await w.get('form').trigger('submit');
    await flushPromises();
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/api/v1/events'))).toBe(false);
    w.unmount();
  });
});

describe('who reaches the organizer panel', () => {
  it('organizer reaches /organizer; platform_admin and player are sent to forbidden (admin has no event.manage)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json(200, { items: [] })));
    setMe(me([grant('organizer', { type: 'organization', id: 'org_a' })]) as never);
    let router = createAppRouter(createMemoryHistory());
    await router.push('/organizer');
    expect(router.currentRoute.value.name).toBe('organizer');

    resetSession();
    setMe(me([grant('platform_admin', { type: 'site', id: 'site' })]) as never);
    router = createAppRouter(createMemoryHistory());
    await router.push('/admin');
    expect(router.currentRoute.value.name).toBe('admin');
    await router.push('/organizer');
    expect(router.currentRoute.value.name).toBe('forbidden');

    resetSession();
    setMe(me([grant('player', { type: 'site', id: 'site' })]) as never);
    router = createAppRouter(createMemoryHistory());
    await router.push('/organizer');
    expect(router.currentRoute.value.name).toBe('forbidden');
  });
});
