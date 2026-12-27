import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter, RouterLink } from 'vue-router';
import { QLinkKey } from '@esp/ui';
import LoginView from './views/LoginView.vue';
import ForbiddenView from './views/ForbiddenView.vue';
import { setLocale } from './settings';
import { resetSession, session } from './session';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const errBody = (code: string, requestId = 'req_1') => ({ error: { code, message: code, requestId } });
const me = { principal: { id: 'usr_x', displayName: 'سارا', locale: 'fa', timeZone: 'Asia/Tehran', kind: 'user' }, session: { id: 's', principalId: 'usr_x', createdAt: '', expiresAt: '', lastSeenAt: '', revokedAt: null, userAgent: null, current: true }, grants: [] };

async function mountAt(component: object, path: string) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:p(.*)*', component: { template: '<i />' } }] });
  await router.push(path); await router.isReady();
  return { router, w: mount(component, { attachTo: document.body, global: { plugins: [router], provide: { [QLinkKey as symbol]: RouterLink } } }) };
}
async function submitPhone(w: Awaited<ReturnType<typeof mountAt>>['w'], phone: string) {
  await w.get('#otp-phone').setValue(phone);
  await w.get('form').trigger('submit'); await flushPromises();
}
const otpInputs = (w: Awaited<ReturnType<typeof mountAt>>['w']) => w.findAll('input').filter((i) => i.attributes('id') !== 'otp-phone' && !['dev-principal', 'dev-code'].includes(i.attributes('id') ?? ''));

beforeEach(() => { setLocale('fa'); resetSession(); document.body.innerHTML = ''; });
afterEach(() => vi.unstubAllGlobals());

describe('LoginView gaps', () => {
  it('the phone field has an accessible label and is LTR inside the RTL page', async () => {
    const { w } = await mountAt(LoginView, '/login');
    const input = w.get('#otp-phone');
    const label = w.find('label[for="otp-phone"]');
    expect(label.exists() || !!input.attributes('aria-label') || !!input.attributes('aria-labelledby')).toBe(true);
    expect(input.attributes('type')).toBe('tel');
    expect(input.attributes('dir') ?? input.element.closest('[dir]')?.getAttribute('dir')).toBe('ltr');
    expect(document.documentElement.dir).toBe('rtl');
  });

  it('an invalid (non-empty) number shows the invalid message, not the empty one, and sends nothing', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { w } = await mountAt(LoginView, '/login');
    await submitPhone(w, '۰۲۱۱۲۳۴۵۶۷۸');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(w.text()).toContain('شماره موبایل ایران معتبر نیست.');
    expect(w.text()).not.toContain('شماره موبایل را وارد کنید.');
  });

  it('accepts +98 / 0098 / spaced forms and normalises them to +98', async () => {
    for (const input of ['+98 912 345 6789', '00989123456789', '۹۱۲۳۴۵۶۷۸۹']) {
      const fetchMock = vi.fn().mockResolvedValue(json(200, { challengeId: 'c', expiresAt: '', message: 'ok', resendAfterSeconds: 60 }));
      vi.stubGlobal('fetch', fetchMock);
      const { w } = await mountAt(LoginView, '/login');
      await submitPhone(w, input);
      expect(JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit).body)), input).toEqual({ phone: '+989123456789' });
      w.unmount();
    }
  });

  it('provider down shows the service alert with the request id; network failure shows offline; both stay on the phone step', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json(503, errBody('PROVIDER_UNAVAILABLE', 'req_sms_9'))));
    const { w } = await mountAt(LoginView, '/login');
    await submitPhone(w, '09123456789');
    expect(w.text()).toContain('ارسال پیامک موقتاً ممکن نیست');
    expect(w.text()).toContain('req_sms_9');
    expect(w.get('h1').text()).toBe('ورود یا ثبت‌نام');

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    await w.get('form').trigger('submit'); await flushPromises();
    expect(w.text()).toContain('اتصال اینترنت برقرار نیست.');
    expect(w.text()).not.toContain('ارسال پیامک موقتاً ممکن نیست');
  });

  it('a rate-limited request shows the localised error text', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json(429, errBody('RATE_LIMITED'))));
    const { w } = await mountAt(LoginView, '/login');
    await submitPhone(w, '09123456789');
    expect(w.text()).toContain('تعداد درخواست‌ها زیاد است');
  });

  it('code step shows the number LTR in Persian digits; a wrong code shows the error; change-number goes back', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(200, { challengeId: 'c', expiresAt: '', message: 'ok', resendAfterSeconds: 60 }))
      .mockResolvedValueOnce(json(400, errBody('OTP_INVALID')));
    vi.stubGlobal('fetch', fetchMock);
    const { w } = await mountAt(LoginView, '/login');
    await submitPhone(w, '09123456789');
    const bdi = w.get('.p-login-sent bdi');
    expect(bdi.attributes('dir')).toBe('ltr');
    expect(bdi.text()).toBe('۰۹۱۲ ۳۴۵ ۶۷۸۹');
    const inputs = otpInputs(w);
    expect(inputs.length).toBeGreaterThan(0);
    if (inputs.length === 1) await inputs[0]!.setValue('123456');
    else for (const [i, d] of [...'123456'].entries()) await inputs[i]!.setValue(d);
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe('/api/v1/auth/otp/verify');
    expect(w.text()).toContain('کد واردشده نادرست، منقضی یا قبلاً استفاده‌شده است.');
    expect(session.me).toBeNull();
    const change = w.findAll('button').find((b) => b.text().includes('تغییر') || b.text().includes('ویرایش'));
    expect(change).toBeTruthy();
    await change!.trigger('click');
    expect(w.find('#otp-phone').exists()).toBe(true);
  });

  it('a successful verify signs in and returns only to a safe deep link (open redirect refused)', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(200, { challengeId: 'c', expiresAt: '', message: 'ok', resendAfterSeconds: 60 }))
      .mockResolvedValueOnce(json(200, { isNewAccount: false, principalId: 'usr_x', mfaVerified: false }))
      .mockResolvedValueOnce(json(200, me));
    vi.stubGlobal('fetch', fetchMock);
    const { router, w } = await mountAt(LoginView, '/login?redirect=//evil.example/steal');
    expect(w.text()).toContain('برای ادامه باید وارد شوید');
    await submitPhone(w, '09123456789');
    const inputs = otpInputs(w);
    if (inputs.length === 1) await inputs[0]!.setValue('123456');
    else for (const [i, d] of [...'123456'].entries()) await inputs[i]!.setValue(d);
    await flushPromises(); // the sixth digit auto-submits (QOtpInput @complete)
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).toEqual(['/api/v1/auth/otp/request', '/api/v1/auth/otp/verify', '/api/v1/auth/me']);
    expect(session.me?.principal.id).toBe('usr_x');
    expect(router.currentRoute.value.fullPath).toBe('/');
  });

  it('an account with an authenticator app is asked for its code and signs in with the same SMS code', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(200, { challengeId: 'c', expiresAt: '', message: 'ok', resendAfterSeconds: 60 }))
      .mockResolvedValueOnce(json(403, errBody('MFA_REQUIRED')))
      .mockResolvedValueOnce(json(200, { isNewAccount: false, principalId: 'usr_x', mfaVerified: true }))
      .mockResolvedValueOnce(json(200, me));
    vi.stubGlobal('fetch', fetchMock);
    const { w } = await mountAt(LoginView, '/login');
    await submitPhone(w, '09123456789');
    const inputs = otpInputs(w);
    if (inputs.length === 1) await inputs[0]!.setValue('123456');
    else for (const [i, d] of [...'123456'].entries()) await inputs[i]!.setValue(d);
    await flushPromises();
    expect(w.text()).not.toContain('کد واردشده نادرست');
    await w.get('#otp-totp').setValue('654321');
    await w.get('form').trigger('submit'); await flushPromises();
    expect(JSON.parse(String((fetchMock.mock.calls[2]?.[1] as RequestInit).body))).toEqual({ phone: '+989123456789', code: '123456', totpCode: '654321' });
    expect(session.me?.principal.id).toBe('usr_x');
  });

  it('auto-submit on the sixth digit plus Enter sends only one verify request', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(200, { challengeId: 'c', expiresAt: '', message: 'ok', resendAfterSeconds: 60 }))
      .mockResolvedValue(json(200, { isNewAccount: false, principalId: 'usr_x', mfaVerified: false }));
    vi.stubGlobal('fetch', fetchMock);
    const { w } = await mountAt(LoginView, '/login');
    await submitPhone(w, '09123456789');
    const inputs = otpInputs(w);
    if (inputs.length === 1) await inputs[0]!.setValue('123456');
    else for (const [i, d] of [...'123456'].entries()) await inputs[i]!.setValue(d);
    await w.get('form').trigger('submit'); await flushPromises();
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/auth/otp/verify'))).toHaveLength(1);
  });
});

describe('ForbiddenView gaps', () => {
  it('without `from`, the guest sign-in link carries no external redirect', async () => {
    const { w } = await mountAt(ForbiddenView, '/403?from=https://evil.example');
    const hrefs = w.findAll('a').map((a) => a.attributes('href') ?? '');
    expect(hrefs.some((h) => h.includes('evil.example'))).toBe(false);
    expect(w.findAll('h1')).toHaveLength(1);
  });
});
