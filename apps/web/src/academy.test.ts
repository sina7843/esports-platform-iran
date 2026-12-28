import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DOMWrapper, flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory } from 'vue-router';
import type { Role } from '@esp/contracts';
import { QDateField } from '@esp/ui';
import CourseView from './views/CourseView.vue';
import TeachCourseView from './views/TeachCourseView.vue';
import TeachView from './views/TeachView.vue';
import { t } from './i18n';
import { createAppRouter } from './router';
import { resetSession, setMe } from './session';
import { setLocale } from './settings';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
type Route = [RegExp, unknown, number?];
function server(routes: Route[]) {
  const f = vi.fn((url: string, init?: RequestInit) => {
    const call = `${init?.method ?? 'GET'} ${url}`;
    const hit = routes.find(([k]) => k.test(call));
    return Promise.resolve(hit ? json(hit[2] ?? 200, hit[1]) : json(200, { items: [] }));
  });
  vi.stubGlobal('fetch', f);
  return f;
}
const writes = (f: ReturnType<typeof server>) => f.mock.calls.filter((c) => (c[1]?.method ?? 'GET') !== 'GET').map((c) => ({ call: `${c[1]!.method} ${c[0]}`, body: c[1]!.body ? JSON.parse(String(c[1]!.body)) : null }));
async function at(path: string, component: unknown, user: string | null = 'usr_1', role: Role | null = null) {
  if (user) setMe({ principal: { id: user, displayName: user }, session: { id: 's1' }, grants: role ? [{ role, revokedAt: null, expiresAt: null }] : [] } as never);
  else setMe(null);
  const router = createAppRouter(createMemoryHistory());
  await router.push(path);
  await router.isReady();
  const w = mount(component as never, { attachTo: document.body, global: { plugins: [router] } });
  await flushPromises();
  return w;
}
type W = Awaited<ReturnType<typeof at>>;
const button = (w: W, label: string) => w.findAll('button, a.q-btn').find((b) => b.text().includes(label));
const submit = async (w: W, sel: string) => {
  w.get(sel).element.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  await flushPromises();
};

const session = (id: string, order: number) => ({ id, kind: 'live', title: `جلسه ${id}`, description: '', order, startsAt: '2027-01-10T15:00:00.000Z', liveState: 'idle', videoState: null, durationSeconds: null });
const course = {
  id: 'c1', title: 'آموزش CS2', description: 'از صفر تا رقابت', mode: 'online', gameId: null, coverFileId: null, coverUrl: null, capacity: 2, enrolledCount: 1, state: 'published',
  teacher: { id: 'usr_t', nickname: 'coach' }, publishedAt: null, version: 3, enrolled: false, canManage: false, sessions: [session('a', 1), session('b', 2)],
};

beforeEach(() => setLocale('fa'));
afterEach(() => {
  vi.unstubAllGlobals();
  resetSession();
  document.body.innerHTML = '';
});

describe('CourseView enrollment', () => {
  it('sends a visitor to sign-in with a way back', async () => {
    server([[/courses\/c1/, course]]);
    const w = await at('/academy/c1', CourseView, null);
    expect(decodeURIComponent(button(w, t('acad.signIn'))!.attributes('href')!)).toBe('/login?redirect=/academy/c1');
    expect(button(w, t('acad.enroll'))).toBeUndefined();
  });

  it('enrolls with one request', async () => {
    const f = server([[/POST .*enrollment/, { ok: true }], [/courses\/c1/, course]]);
    const w = await at('/academy/c1', CourseView);
    await button(w, t('acad.enroll'))!.trigger('click');
    await flushPromises();
    expect(writes(f).map((x) => x.call)).toEqual(['POST /api/v1/academy/courses/c1/enrollment']);
  });

  it('shows a full course as full, before the click and after losing the last seat', async () => {
    server([[/courses\/c1/, { ...course, enrolledCount: 2 }]]);
    const w = await at('/academy/c1', CourseView);
    expect(button(w, t('acad.full'))!.attributes('disabled')).toBeDefined();
    w.unmount();
    server([[/POST .*enrollment/, { error: { code: 'CONFLICT', message: 'x', requestId: 'r', details: { reason: 'full' } } }, 409], [/courses\/c1/, course]]);
    const late = await at('/academy/c1', CourseView);
    await button(late, t('acad.enroll'))!.trigger('click');
    await flushPromises();
    expect(late.text()).toContain(t('acad.full'));
  });

  it('withdraws only after confirmation', async () => {
    const f = server([[/DELETE .*enrollment/, { ok: true }], [/courses\/c1/, { ...course, enrolled: true }]]);
    const w = await at('/academy/c1', CourseView);
    await button(w, t('acad.withdraw'))!.trigger('click');
    await flushPromises();
    expect(writes(f)).toHaveLength(0);
    const same = new DOMWrapper(document.body).findAll('button').filter((b) => b.text().trim() === t('acad.withdraw'));
    expect(same).toHaveLength(2); // the page button and the dialog's confirm button
    await same[1]!.trigger('click');
    await flushPromises();
    expect(writes(f).map((x) => x.call)).toEqual(['DELETE /api/v1/academy/courses/c1/enrollment']);
  });

  it('offers the teacher management instead of enrollment', async () => {
    server([[/courses\/c1/, { ...course, canManage: true }]]);
    const w = await at('/academy/c1', CourseView, 'usr_t', 'teacher');
    expect(button(w, t('acad.enroll'))).toBeUndefined();
    expect(button(w, t('acad.manage'))!.attributes('href')).toBe('/teach/c1');
  });
});

describe('teaching panel', () => {
  it('sends nothing until the course form is valid, then one normalised request', async () => {
    const f = server([[/POST .*academy\/courses/, { ...course, id: 'c9' }]]);
    const w = await at('/teach', TeachView, 'usr_t', 'teacher');
    await w.get('#co-title').setValue('ab');
    await w.get('#co-cap').setValue('۰');
    await submit(w, '#co-title');
    expect(writes(f)).toHaveLength(0);
    expect(w.text()).toContain(t('acad.f.capacityErr'));
    await w.get('#co-title').setValue('  دوره‌ی تازه ');
    await w.get('#co-desc').setValue('توضیح کافی دوره');
    await w.get('#co-cap').setValue('۲۰');
    await submit(w, '#co-title');
    expect(writes(f)).toEqual([{ call: 'POST /api/v1/academy/courses', body: { title: 'دوره‌ی تازه', description: 'توضیح کافی دوره', mode: 'online', gameId: null, coverFileId: null, capacity: 20 } }]);
  });

  it('requires a start time for a live session and sends a UTC instant', async () => {
    const f = server([[/POST .*sessions/, { id: 's9' }], [/courses\/c1/, { ...course, canManage: true }]]);
    const w = await at('/teach/c1', TeachCourseView, 'usr_t', 'teacher');
    await w.get('#se-title').setValue('جلسه سوم');
    await submit(w, '#se-title');
    expect(writes(f)).toHaveLength(0);
    w.findComponent(QDateField).vm.$emit('update:modelValue', '2027-01-12T18:00:00+03:30');
    await submit(w, '#se-title');
    expect(writes(f)).toEqual([{ call: 'POST /api/v1/academy/courses/c1/sessions', body: { title: 'جلسه سوم', description: '', startsAt: '2027-01-12T14:30:00.000Z', kind: 'live' } }]);
  });

  it('reorders by swapping two order numbers', async () => {
    const f = server([[/PATCH/, { ok: true }], [/courses\/c1/, { ...course, canManage: true }]]);
    const w = await at('/teach/c1', TeachCourseView, 'usr_t', 'teacher');
    await w.get(`[aria-label="${t('acad.down', { name: 'جلسه a' })}"]`).trigger('click');
    await flushPromises();
    expect(writes(f).map((x) => x.body)).toEqual([{ order: 2 }, { order: 1 }]);
  });

  it('gives someone who does not manage the course no controls', async () => {
    server([[/courses\/c1/, course]]);
    const w = await at('/teach/c1', TeachCourseView);
    expect(w.find('#se-title').exists()).toBe(false);
    expect(w.find('#co-title').exists()).toBe(false);
  });
});
