import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory } from 'vue-router';
import PrivacyView from './views/PrivacyView.vue';
import OrganizersView from './views/OrganizersView.vue';
import SecurityView from './views/SecurityView.vue';
import { createAppRouter } from './router';
import { resetSession, setMe } from './session';
import { setLocale } from './settings';

/** Account-side forms: invalid input → no mutating request + accessible inline error; valid → normalised payload. */
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
type Route = [RegExp, unknown];
function server(routes: Route[]) {
  return vi.fn((url: string, init?: RequestInit) => {
    const hit = routes.find(([k]) => k.test(`${init?.method ?? 'GET'} ${url}`));
    return Promise.resolve(hit ? json(200, hit[1]) : json(404, { error: { code: 'NOT_FOUND', message: url, requestId: 'r' } }));
  });
}
const mutating = (f: ReturnType<typeof server>) => f.mock.calls.filter((c) => !!(c[1] as RequestInit | undefined)?.method && (c[1] as RequestInit).method !== 'GET');
const bodyOf = (c: unknown[]) => JSON.parse(String((c[1] as RequestInit).body));
async function at(path: string, component: unknown) {
  setMe({ principal: { id: 'usr_1', displayName: 'usr_1', locale: 'fa', timeZone: 'Asia/Tehran', kind: 'user' }, session: { id: 's1', principalId: 'usr_1', createdAt: '', expiresAt: '', lastSeenAt: '', revokedAt: null, userAgent: null, current: true }, grants: [] } as never);
  const router = createAppRouter(createMemoryHistory());
  await router.push(path); await router.isReady();
  const w = mount(component as never, { attachTo: document.body, global: { plugins: [router] } });
  await flushPromises();
  return w;
}
const submitOf = (w: Awaited<ReturnType<typeof at>>, id: string) => w.get(id).element.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }));

beforeEach(() => setLocale('fa'));
afterEach(() => { vi.unstubAllGlobals(); resetSession(); document.body.innerHTML = ''; });

describe('PrivacyView appeal and correction', () => {
  const routes: Route[] = [
    [/GET .*\/legal\/pending/, { items: [] }], [/GET .*\/legal\/consents/, { items: [] }], [/GET .*\/privacy\/requests/, { items: [] }], [/GET .*\/legal\/consent_marketing/, null],
    [/POST .*\/appeal/, { ok: true }], [/POST .*\/privacy\/requests/, { request: { _id: 'd1', state: 'completed' }, export: null }],
  ];
  it('an appeal with a short text and no decision id is blocked with inline errors', async () => {
    const f = server(routes); vi.stubGlobal('fetch', f);
    const w = await at('/account/privacy', PrivacyView);
    await w.get('#pr-atext').setValue('کوتاه');
    submitOf(w, '#pr-atext'); await flushPromises();
    expect(mutating(f)).toHaveLength(0);
    expect(w.get('#pr-aid').attributes('aria-invalid')).toBe('true');
    expect(w.get('#pr-atext').attributes('aria-describedby')).toContain('pr-atext-error');
    expect(w.text()).toContain('دست‌کم ۱۰ نویسه وارد کنید.');
  });
  it('a valid appeal is sent once and trimmed', async () => {
    const f = server(routes); vi.stubGlobal('fetch', f);
    const w = await at('/account/privacy', PrivacyView);
    await w.get('#pr-aid').setValue('  rep_1 ');
    await w.get('#pr-atext').setValue('  این تصمیم با قوانین نسخه‌ی ۲ مغایر است ');
    submitOf(w, '#pr-atext'); submitOf(w, '#pr-atext'); await flushPromises();
    const posts = mutating(f);
    expect(posts).toHaveLength(1);
    expect(String(posts[0]![0])).toContain('/community/reports/rep_1/appeal');
    expect(bodyOf(posts[0]!)).toEqual({ text: 'این تصمیم با قوانین نسخه‌ی ۲ مغایر است' });
  });
  it('a correction request under 5 characters is not sent', async () => {
    const f = server(routes); vi.stubGlobal('fetch', f);
    const w = await at('/account/privacy', PrivacyView);
    await w.get('#pr-corr').setValue('اسم');
    submitOf(w, '#pr-corr'); await flushPromises();
    expect(mutating(f)).toHaveLength(0);
    expect(w.get('#pr-corr').attributes('aria-invalid')).toBe('true');
  });
});

describe('OrganizersView application', () => {
  const routes: Route[] = [[/GET .*\/organizers/, { items: [] }], [/GET .*\/me\/organizer-applications/, { items: [] }], [/POST .*\/organizers\/applications/, { id: 'a1' }]];
  it('an over-long organization id is blocked', async () => {
    const f = server(routes); vi.stubGlobal('fetch', f);
    const w = await at('/organizers', OrganizersView);
    await w.get('#ap-org').setValue('x'.repeat(65));
    await w.get('#ap-desc').setValue('یک توضیح کامل درباره‌ی برگزارکننده و سوابق آن');
    submitOf(w, '#ap-org'); await flushPromises();
    expect(mutating(f)).toHaveLength(0);
    expect(w.get('#ap-org').attributes('aria-invalid')).toBe('true');
  });
});

describe('SecurityView account deletion re-auth code', () => {
  it('a non-numeric code is rejected inline; Persian digits are accepted', async () => {
    const f = server([[/GET .*\/mfa/, { enabled: false, sessionVerified: false, required: false }], [/POST .*\/reauth\/otp\/request/, { expiresAt: '2030-01-01T00:00:00Z' }]]);
    vi.stubGlobal('fetch', f);
    const w = await at('/account/security', SecurityView);
    const send = w.findAll('button').find((b) => b.text().includes('ارسال کد تأیید هویت'))!;
    await send.trigger('click'); await flushPromises();
    await w.get('#reauth').setValue('abc');
    submitOf(w, '#reauth'); await flushPromises();
    expect(w.get('#reauth').attributes('aria-invalid')).toBe('true');
    await w.get('#reauth').setValue('۱۲۳۴۵۶');
    submitOf(w, '#reauth'); await flushPromises();
    expect(w.get('#reauth').attributes('aria-invalid')).toBeUndefined();
  });
});
