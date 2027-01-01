import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createMemoryHistory } from 'vue-router';
import { ProfileUpdateSchema, GameIdentityCreateSchema } from '@esp/contracts';
import { clean, cleanOrNull, contractErrors, fileProblem, isEmail, isHttpsUrl, isSlug, toInstant, toInt } from './validators';
import { setLocale } from './settings';
import SupportView from './views/SupportView.vue';
import { createAppRouter } from './router';
import { resetSession, setMe } from './session';

beforeEach(() => setLocale('fa'));

describe('validators', () => {
  it('clean normalises Persian/Arabic digits and trims', () => {
    expect(clean(' ۰۹۱۲٣٤٥ ')).toBe('0912345');
    expect(cleanOrNull('   ')).toBeNull();
  });
  it('email / https url / slug', () => {
    expect(isEmail('a@b.ir')).toBe(true);
    expect(isEmail('a@b')).toBe(false);
    expect(isHttpsUrl('https://x.ir/p')).toBe(true);
    expect(isHttpsUrl('http://x.ir')).toBe(false);
    expect(isHttpsUrl('javascript:alert(1)')).toBe(false);
    expect(isSlug('my-team-1')).toBe(true);
    expect(isSlug('My Team')).toBe(false);
  });
  it('toInt: integers in range only, any digit script', () => {
    expect(toInt('۱۲۰۰۰')).toBe(12000);
    expect(toInt('-1')).toBeNull();
    expect(toInt('1.5')).toBeNull();
    expect(toInt('12', 1, 10)).toBeNull();
    expect(toInt('')).toBeNull();
  });
  it('toInstant', () => {
    expect(toInstant('2026-12-31T10:00')).toMatch(/^2026-12-31T/);
    expect(toInstant('nope')).toBeNull();
    expect(toInstant('')).toBeNull();
  });
  it('fileProblem checks type and size', () => {
    const f = new File(['x'.repeat(10)], 'a.png', { type: 'image/png' });
    expect(fileProblem(f, ['image/*'], 100)).toBeNull();
    expect(fileProblem(f, ['application/pdf'], 100)).toBe('type');
    expect(fileProblem(f, ['.png'], 5)).toBe('size');
  });
  it('contractErrors maps zod issues to Persian field messages', () => {
    const e = contractErrors(ProfileUpdateSchema, { nickname: 'a', links: [{ label: 'x', url: 'nope' }], expectedVersion: 1 });
    expect(e.nickname).toContain('۳');
    expect(e['links.0.url']).toBe('نشانی اینترنتی معتبر نیست.');
    expect(contractErrors(GameIdentityCreateSchema, { gameId: '', platform: 'pc', value: 'x' }).gameId).toBe('این فیلد الزامی است.');
    expect(contractErrors(ProfileUpdateSchema, { expectedVersion: 1 })).toEqual({});
  });
});

// ---- forms: invalid input → no request + inline error; valid → normalised payload

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const asUser = () => setMe({ principal: { id: 'usr_1', displayName: 'usr_1', locale: 'fa', timeZone: 'Asia/Tehran', kind: 'user' }, session: { id: 's1', principalId: 'usr_1', createdAt: '', expiresAt: '', lastSeenAt: '', revokedAt: null, userAgent: null, current: true }, grants: [] } as never);
async function at(path: string, component: unknown) {
  asUser();
  const router = createAppRouter(createMemoryHistory());
  await router.push(path); await router.isReady();
  const w = mount(component as never, { attachTo: document.body, global: { plugins: [router] } });
  await flushPromises();
  return w;
}
const posts = (f: ReturnType<typeof vi.fn>) => f.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST');
afterEach(() => { vi.unstubAllGlobals(); resetSession(); document.body.innerHTML = ''; });

describe('SupportView ticket form', () => {
  const ticketForm = (w: VueWrapper) => w.findAll('form').find((f) => f.find('#st-s').exists())!;
  it('blocks a too-short subject/text with accessible inline errors and sends nothing', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(200, { items: [] }));
    vi.stubGlobal('fetch', fetchMock);
    const w = await at('/support', SupportView);
    await w.get('#st-s').setValue('ab');
    await w.get('#st-t').setValue('');
    await ticketForm(w).trigger('submit'); await flushPromises();
    expect(posts(fetchMock)).toHaveLength(0);
    expect(w.get('#st-s').attributes('aria-invalid')).toBe('true');
    expect(w.get('#st-s').attributes('aria-describedby')).toContain('st-s-error');
    expect(w.text()).toContain('دست‌کم ۳ نویسه وارد کنید.');
    expect(w.text()).toContain('این فیلد الزامی است.');
  });

  it('a valid ticket is sent once, trimmed, with empty links as null', async () => {
    let release!: () => void;
    const fetchMock = vi.fn((url: string, init?: RequestInit) => (init?.method === 'POST'
      ? new Promise<Response>((r) => { release = () => r(json(200, { _id: 't1' })); })
      : Promise.resolve(json(200, { items: [] }))));
    vi.stubGlobal('fetch', fetchMock);
    const w = await at('/support', SupportView);
    await w.get('#st-s').setValue('  مشکل پرداخت ');
    await w.get('#st-t').setValue('پرداخت انجام شد ولی ثبت نشد');
    const form = ticketForm(w);
    await form.trigger('submit'); await form.trigger('submit'); await flushPromises();
    expect(posts(fetchMock as never)).toHaveLength(1);
    release(); await flushPromises();
    const body = JSON.parse(String((posts(fetchMock as never)[0]![1] as RequestInit).body));
    expect(body).toMatchObject({ subject: 'مشکل پرداخت', text: 'پرداخت انجام شد ولی ثبت نشد', links: { paymentId: null, matchId: null, registrationId: null } });
  });
});
