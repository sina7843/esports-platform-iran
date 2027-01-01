import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory } from 'vue-router';
import { QDateField } from '@esp/ui';
import OrganizerEventsView from './views/OrganizerEventsView.vue';
import OrganizerEventView from './views/OrganizerEventView.vue';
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
    if (url.includes('/me/scopes')) return json(200, { items: [{ type: 'organization', id: 'org_a', label: 'سازمان الف', state: null, roles: ['organizer'] }] });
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
    await w.get('#ev-slug').setValue('valid-but-rejected');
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

  it('blocks an end date before the start date', async () => {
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
    expect(w.text()).toContain('زمان پایان باید پس از زمان شروع باشد.');
    w.unmount();
  });

  it('blocks an invalid slug, an out-of-range refund percent and a non-numeric prize without calling the API', async () => {
    const { calls, fetchMock } = backend(() => json(201, { id: 'evt_x' }));
    const { w } = await mountView(fetchMock);
    await w.get('#ev-name').setValue('جام');
    await w.get('#ev-slug').setValue('Bad Slug');
    await w.get('#ev-rt').setValue('متن بازپرداخت');
    await w.get('#ev-rb').setValue('150');
    await w.get('#ev-pt').setValue('قهرمان');
    await w.get('#ev-pr').setValue('abc');
    await w.get('form').trigger('submit');
    await flushPromises();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    for (const id of ['#ev-slug', '#ev-rb', '#ev-pr']) expect(w.get(id).attributes('aria-invalid')).toBe('true');
    // fixed values (Persian digits included) go out as numbers
    await w.get('#ev-slug').setValue('cup');
    await w.get('#ev-rb').setValue('۱۰۰');
    await w.get('#ev-pr').setValue('۲۰۰۰');
    await w.get('form').trigger('submit');
    await flushPromises();
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.body).toMatchObject({ slug: 'cup', refundPolicy: { beforeDeadlinePercent: 100 }, prizes: [{ amountRial: 2000, kind: 'cash' }] });
    w.unmount();
  });
});

describe('organizer event edit form (EVT-001/005)', () => {
  const manage = (state: string, disciplines: unknown[] = []) => ({
    event: { id: 'evt_1', name: 'جام', slug: 'cup', state, visibility: 'public', timeZone: 'Asia/Tehran', startsAt: '2026-12-20T14:30:00.000Z', endsAt: '2026-12-21T14:30:00.000Z', organizerOrgId: 'org_a', version: 3,
      config: { linkToken: null, prizes: [], posterFileId: null, presence: 'online', description: 'قدیم', contact: null, cancellationTerms: 'لغو', disputeTerms: 'اعتراض' } },
    disciplines, stages: [], publishCheck: { ok: false, problems: [] },
  });
  async function mountEdit(state: string, patch: () => Response = () => json(200, {}), disciplines: unknown[] = []) {
    const calls: Call[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (method === 'PATCH') return patch();
      if (url.includes('/events/evt_1/manage')) return json(200, manage(state, disciplines));
      return json(200, { items: [] });
    }));
    setMe(me([grant('organizer', { type: 'organization', id: 'org_a' })]) as never);
    const router = createAppRouter(createMemoryHistory());
    await router.push('/organizer/events/evt_1');
    await router.isReady();
    const w = mount(OrganizerEventView, { global: { plugins: [router] }, attachTo: document.body });
    await flushPromises();
    const date = (id: string) => w.findAllComponents(QDateField).find((c) => c.props('id') === id)!;
    const patches = () => calls.filter((c) => c.method === 'PATCH');
    return { w, date, patches };
  }

  it('published: competitive fields are disabled with a warning, and the PATCH carries only the changed presentation field', async () => {
    const { w, date, patches } = await mountEdit('published');
    expect(w.text()).toContain('شرایط رقابتی پس از انتشار قفل شده‌اند');
    for (const id of ['#ee-name', '#ee-slug', '#ee-ct', '#ee-dt']) expect(w.get(id).attributes('disabled')).toBeDefined();
    expect(date('ee-start').props('disabled')).toBe(true);
    expect(w.get('#ee-desc').attributes('disabled')).toBeUndefined();
    await w.get('#ee-desc').setValue('توضیح تازه');
    await w.get('#ee-desc').element.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flushPromises();
    expect(patches()).toHaveLength(1);
    expect(patches()[0]!.body).toEqual({ description: 'توضیح تازه', expectedVersion: 3 });
    w.unmount();
  });

  it('published: a server refusal naming frozen fields is shown in Persian', async () => {
    const { w } = await mountEdit('published', () => json(412, { error: { code: 'PRECONDITION_FAILED', message: 'published events only allow presentation changes', requestId: 'r', details: { blocked: ['name', 'startsAt'] } } }));
    await w.get('#ee-contact').setValue('info@example.test');
    await w.get('#ee-contact').element.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flushPromises();
    expect(w.text()).toContain('این فیلدها پس از انتشار قابل تغییر نیستند: نام، زمان شروع');
    w.unmount();
  });

  it('disciplines: published hides add forms behind a notice; in draft an invalid discipline is not sent', async () => {
    const pub = await mountEdit('published');
    await pub.w.get('[role=tab][data-key=disciplines]').trigger('click');
    expect(pub.w.text()).toContain('رشته‌ها و مراحل این رویداد پس از انتشار قفل شده‌اند');
    expect(pub.w.find('#dc-n').exists()).toBe(false);
    pub.w.unmount();

    const { w, date } = await mountEdit('draft');
    await w.get('[role=tab][data-key=disciplines]').trigger('click');
    await w.get('#dc-n').setValue('انفرادی');
    await w.get('#dc-g').setValue('game_x');
    await w.get('#dc-gv').setValue('1.0');
    await w.get('#dc-m').setValue('5v5');
    await w.get('#dc-f').setValue('-10');
    await w.get('#dc-mn').setValue('40'); // above capacity 16
    date('dc-cl').vm.$emit('update:modelValue', '2026-12-21T18:00:00+03:30'); // after the event start
    await flushPromises();
    w.get('#dc-n').element.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flushPromises();
    const calls = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST');
    expect(calls).toHaveLength(0);
    for (const id of ['#dc-f', '#dc-mn']) expect(w.get(id).attributes('aria-invalid')).toBe('true');
    expect(w.text()).toContain('ثبت‌نام باید پیش از شروع رویداد بسته شود.');
    expect(w.text()).toContain('حداقل شرکت‌کننده نمی‌تواند بیشتر از ظرفیت باشد.');
    w.unmount();
  });

  it('draft: an end before the stored start is blocked; a valid edit sends only what changed', async () => {
    const { w, date, patches } = await mountEdit('draft');
    expect(w.text()).not.toContain('شرایط رقابتی پس از انتشار قفل شده‌اند');
    date('ee-end').vm.$emit('update:modelValue', '2026-12-19T18:00:00+03:30');
    await flushPromises();
    const form = w.get('#ee-name').element.closest('form')!;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await flushPromises();
    expect(patches()).toHaveLength(0);
    expect(w.text()).toContain('زمان پایان باید پس از زمان شروع باشد.');
    date('ee-end').vm.$emit('update:modelValue', '2026-12-22T18:00:00+03:30');
    await w.get('#ee-name').setValue('جام تازه');
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await flushPromises();
    expect(patches()[0]!.body).toEqual({ name: 'جام تازه', endsAt: '2026-12-22T14:30:00.000Z', expectedVersion: 3 });
    w.unmount();
  });

  const discipline = {
    id: 'dsc_1', name: 'تیمی', gameId: 'game_x', gameVersion: '1.0', platform: 'pc', mode: '5v5', rulesFrozen: false, version: 2,
    config: { participantKind: 'team', capacity: 16, minParticipants: 2, feeRial: 0, rulesPackageId: null, registrationOpensAt: '2026-12-10T08:00:00.000Z', registrationClosesAt: '2026-12-19T08:00:00.000Z', withdrawalDeadline: null, autoApprove: false,
      checkin: { opensMinutesBefore: 60, closesMinutesBefore: 10, graceMinutes: 5, policy: 'captain', minMembers: null }, quotas: [], formFields: [] },
  };

  it('discipline edit: draft opens a prefilled form, blocks invalid values and PATCHes only what changed', async () => {
    const { w, date, patches } = await mountEdit('draft', () => json(200, {}), [discipline]);
    await w.get('[role=tab][data-key=disciplines]').trigger('click');
    await w.get('#dc-edit-dsc_1').trigger('click');
    expect((w.get('#de-n').element as HTMLInputElement).value).toBe('تیمی');
    expect((w.get('#de-c').element as HTMLInputElement).value).toBe('16');
    expect(w.text()).toContain('game_x');
    const form = w.get('#de-n').element.closest('form')!;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await flushPromises();
    expect(patches()).toHaveLength(0);
    await flushPromises();
    await w.get('#de-mn').setValue('40');
    date('de-cl').vm.$emit('update:modelValue', '2026-12-21T18:00:00+03:30');
    await flushPromises();
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await flushPromises();
    expect(patches()).toHaveLength(0);
    expect(w.get('#de-mn').attributes('aria-invalid')).toBe('true');
    expect(w.text()).toContain('ثبت‌نام باید پیش از شروع رویداد بسته شود.');
    await w.get('#de-mn').setValue('۴');
    await w.get('#de-c').setValue('۳۲');
    date('de-cl').vm.$emit('update:modelValue', '2026-12-19T11:30:00+03:30');
    await flushPromises();
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await flushPromises();
    expect(patches()).toHaveLength(1);
    expect(patches()[0]!.url).toContain('/disciplines/dsc_1');
    expect(patches()[0]!.body).toEqual({ capacity: 32, minParticipants: 4, expectedVersion: 2 });
    w.unmount();
  });

  it('discipline edit: published shows no edit button', async () => {
    const { w } = await mountEdit('published', () => json(200, {}), [discipline]);
    await w.get('[role=tab][data-key=disciplines]').trigger('click');
    expect(w.text()).toContain('تیمی');
    expect(w.find('#dc-edit-dsc_1').exists()).toBe(false);
    expect(w.find('#de-n').exists()).toBe(false);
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
