import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DOMWrapper, flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory } from 'vue-router';
import type { Role } from '@esp/contracts';
import { QDateField, QFileUpload } from '@esp/ui';
import ClassSessionView from './views/ClassSessionView.vue';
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

describe('session video', () => {
  const video = (videoState: string | null, extra = {}) => ({ ...course, mode: 'offline', canManage: true, sessions: [{ ...session('v', 1), kind: 'video', liveState: null, startsAt: null, videoState, ...extra }] });
  const choose = async (w: W, file: File) => {
    w.findAllComponents(QFileUpload).find((c) => c.props('id') === 'vu-v')!.vm.$emit('files', [file]);
    await flushPromises();
  };

  it('uploads the chosen file: start, chunk, complete', async () => {
    const f = server([[/POST .*video$/, { offset: 0, chunkBytes: 4 }], [/offset=0/, { offset: 4 }], [/offset=4/, { offset: 6 }], [/POST .*complete/, { ok: true }], [/courses\/c1/, video(null)]]);
    const w = await at('/teach/c1', TeachCourseView, 'usr_t', 'teacher');
    await choose(w, new File(['012345'], 'a.mp4', { type: 'video/mp4' }));
    const calls = f.mock.calls.filter((c) => (c[1]?.method ?? 'GET') !== 'GET');
    expect(calls.map((c) => `${c[1]!.method} ${c[0]}`)).toEqual(['POST /api/v1/academy/sessions/v/video', 'PATCH /api/v1/academy/sessions/v/video?offset=0', 'PATCH /api/v1/academy/sessions/v/video?offset=4', 'POST /api/v1/academy/sessions/v/video/complete']);
    expect((calls[1]![1]!.headers as Record<string, string>)['Content-Type']).toBe('application/octet-stream');
    expect((calls[2]![1]!.body as Blob).size).toBe(2);
  });

  it('refuses a wrong file before any request, and names the file of an unfinished upload', async () => {
    const f = server([[/courses\/c1/, video('uploading', { videoFile: 'lesson.mp4' })]]);
    const w = await at('/teach/c1', TeachCourseView, 'usr_t', 'teacher');
    expect(w.text()).toContain('lesson.mp4');
    await choose(w, new File(['x'], 'a.exe', { type: 'application/x-msdownload' }));
    expect(writes(f)).toHaveLength(0);
    expect(w.text()).toContain(t('acad.v.bad'));
  });

  it('links a ready video for students only', async () => {
    for (const [enrolled, links] of [[true, 1], [false, 0]] as const) {
      server([[/courses\/c1/, { ...video('ready'), canManage: false, enrolled }]]);
      const w = await at('/academy/c1', CourseView);
      expect(w.findAll('a[href="/academy/sessions/v"]')).toHaveLength(links);
      w.unmount();
    }
  });

  it('plays in a frame, says when playback is simulated, and sends others to the course', async () => {
    const watch = { id: 'v', title: 'جلسه', description: '', kind: 'video', startsAt: null, course: { id: 'c1', title: 'دوره', mode: 'offline', teacherId: 'usr_t' }, canManage: false, canChat: true, muted: false, video: { state: 'ready', playerUrl: 'https://player.test/v', durationSeconds: 60 }, live: null, simulated: false };
    server([[/sessions\/v/, watch]]);
    const w = await at('/academy/sessions/v', ClassSessionView);
    expect(w.get('iframe').attributes()).toMatchObject({ src: 'https://player.test/v', title: 'جلسه' });
    w.unmount();
    server([[/sessions\/v/, { ...watch, simulated: true, video: { ...watch.video, playerUrl: null } }]]);
    const dev = await at('/academy/sessions/v', ClassSessionView);
    expect(dev.find('iframe').exists()).toBe(false);
    expect(dev.text()).toContain(t('acad.s.simulated'));
    dev.unmount();
    server([[/sessions\/v/, { error: { code: 'FORBIDDEN', message: 'x', requestId: 'r', details: { courseId: 'c1' } } }, 403]]);
    const out = await at('/academy/sessions/v', ClassSessionView);
    expect(out.find('a[href="/academy/c1"]').exists()).toBe(true);
  });
});

describe('live class', () => {
  const cls = (state: string, extra = {}) => ({ id: 'a', title: 'جلسه', description: '', kind: 'live', startsAt: null, course: { id: 'c1', title: 'دوره', mode: 'online', teacherId: 'usr_t' }, canManage: false, canChat: true, muted: false, video: null, live: { state, playerUrl: state === 'live' ? 'https://player.test/a' : null, startedAt: null }, simulated: false, ...extra });
  const message = { _id: 'm1', principalId: 'usr_2', nickname: 'ali', text: 'سلام', removed: false, blocked: false, createdAt: '2027-01-10T15:00:00.000Z' };
  const open = async (s: unknown, user: string, events: unknown[] = []) => {
    const f = server([[/realtime/, { events, cursor: 1 }], [/GET .*ingest/, { ingestUrl: 'rtmp://in.test/live/abc-1', status: 'offline' }], [/GET .*messages/, { items: [message] }], [/sessions\/a$/, s], [/POST/, { ok: true }]]);
    return { f, w: await at('/academy/sessions/a', ClassSessionView, user) };
  };

  it('opens the chat input only while the class is live and the viewer may write', async () => {
    const cases = [
      [cls('idle'), 'acad.c.soon', 'acad.s.liveSoon'], [cls('ended'), 'acad.c.over', 'acad.s.liveOver'],
      [cls('live', { muted: true }), 'acad.c.muted', null], [cls('live', { canChat: false, canManage: true }), 'acad.c.readOnly', null],
    ] as const;
    for (const [s, reason, stage] of cases) {
      const { w } = await open(s, 'usr_1');
      expect(w.text()).toContain(t(reason));
      if (stage) expect(w.text()).toContain(t(stage));
      expect(w.find('#cc-text').exists(), reason).toBe(false);
      w.unmount();
    }
    const { w, f } = await open(cls('live'), 'usr_1');
    expect(w.get('iframe').attributes('src')).toBe('https://player.test/a');
    await submit(w, '#cc-text');
    expect(writes(f)).toEqual([]);
    await w.get('#cc-text').setValue(' سلام ');
    await submit(w, '#cc-text');
    expect(writes(f)).toEqual([{ call: 'POST /api/v1/chat/rooms/cls%3Aa/messages', body: { text: 'سلام' } }]);
    w.unmount();
  });

  it('gives moderation and class controls to the teacher, and reporting to students', async () => {
    const student = await open(cls('live'), 'usr_1');
    for (const k of ['acad.c.hide', 'acad.c.mute', 'acad.l.finish'] as const) expect(button(student.w, t(k)), k).toBeUndefined();
    await button(student.w, t('live.report'))!.trigger('click');
    expect(writes(student.f)[0]!.body).toMatchObject({ targetType: 'chat', targetId: 'm1' });
    student.w.unmount();

    const teacher = await open(cls('live', { canManage: true, mutedIds: [] }), 'usr_t');
    expect(button(teacher.w, t('live.report'))).toBeUndefined();
    expect(button(teacher.w, t('acad.l.finish'))).toBeDefined();
    await button(teacher.w, t('acad.c.mute'))!.trigger('click');
    await flushPromises();
    await button(teacher.w, t('acad.c.hide'))!.trigger('click');
    await flushPromises();
    expect(writes(teacher.f)).toEqual([
      { call: 'POST /api/v1/academy/sessions/a/mute', body: { principalId: 'usr_2', muted: true } },
      { call: 'POST /api/v1/academy/sessions/a/messages/m1/hide', body: null },
    ]);
    teacher.w.unmount();

    const admin = await open(cls('live', { canManage: true, canChat: false }), 'usr_9');
    expect(button(admin.w, t('acad.l.finish'))).toBeDefined();
    expect(button(admin.w, t('acad.l.showKey'))).toBeUndefined();
    expect(admin.f.mock.calls.some((c) => c[0].includes('ingest'))).toBe(false);
    admin.w.unmount();
  });

  it('keeps the stream key covered until asked, and starts only after a confirmation', async () => {
    const { w, f } = await open(cls('ready', { canManage: true, mutedIds: [] }), 'usr_t');
    expect(w.text()).toContain('rtmp://in.test/live');
    expect(w.html()).not.toContain('abc-1');
    await button(w, t('acad.l.showKey'))!.trigger('click');
    expect(w.text()).toContain('abc-1');
    await button(w, t('acad.l.start'))!.trigger('click');
    await flushPromises();
    expect(writes(f)).toEqual([]);
    expect(document.body.textContent).toContain(t('acad.l.startNoSignal'));
    const dialog = new DOMWrapper(document.body).get('[role=dialog], [role=alertdialog], dialog');
    await dialog.findAll('button').find((b) => b.text().includes(t('acad.l.start')))!.trigger('click');
    await flushPromises();
    expect(writes(f).map((c) => c.call)).toEqual(['POST /api/v1/academy/sessions/a/live/start']);
    w.unmount();
  });

  it('loads the page and the chat again when the feed reports a change, and stops after leaving', async () => {
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const { w, f } = await open(cls('live'), 'usr_1', [{ type: 'class.changed' }]);
    const loads = () => ['/sessions/a', '/messages'].map((p) => f.mock.calls.filter((c) => c[0].endsWith(p)).length);
    const beat = () => timers.mock.calls.filter((c) => c[1] === 2500).at(-1)![0] as () => void;
    expect(loads()).toEqual([1, 1]);
    beat()();
    await flushPromises();
    expect(loads()).toEqual([2, 2]);
    w.unmount();
    beat()();
    await flushPromises();
    expect(loads()).toEqual([2, 2]);
    timers.mockRestore();
  });
});
