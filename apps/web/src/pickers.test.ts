import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import AccountContacts from './components/AccountContacts.vue';
import EmailSignIn from './components/EmailSignIn.vue';
import PersonField from './components/PersonField.vue';
import { resetSession } from './session';
import { setLocale } from './settings';

const json = (status: number, body: unknown) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const fail = (status: number, code: string, details?: unknown) => json(status, { error: { code, message: code, requestId: 'r', details } });
const calls: { route: string; body: unknown }[] = [];
function server(answer: (route: string) => Response) {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const route = `${init?.method ?? 'GET'} ${String(url).replace('/api/v1', '')}`;
    calls.push({ route, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return answer(route);
  }));
}
beforeEach(() => { setLocale('fa'); resetSession(); calls.length = 0; });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); document.body.innerHTML = ''; });

describe('PersonField', () => {
  it('turns a nickname into the account id, and clears the id while nobody matches', async () => {
    vi.useFakeTimers();
    server((r) => (r.includes('/players/reza') ? json(200, { id: 'usr_7', nickname: 'reza' }) : fail(404, 'NOT_FOUND')));
    const seen: string[] = [];
    const w = mount(PersonField, { props: { id: 'p', label: 'x', modelValue: '', 'onUpdate:modelValue': (v: string) => { seen.push(v); } }, attachTo: document.body });
    await w.get('#p').setValue('reza');
    await vi.advanceTimersByTimeAsync(400);
    expect(seen.at(-1)).toBe('usr_7');
    await w.get('#p').setValue('nobody');
    await vi.advanceTimersByTimeAsync(400);
    expect(seen.at(-1)).toBe('');
    expect(w.get('#p').attributes('aria-invalid')).toBe('true');
  });
});

describe('AccountContacts', () => {
  it('asks for a code to the current phone when the session is old, then sends the same change again', async () => {
    let fresh = false;
    server((r) => {
      if (r === 'GET /me/contact') return json(200, { phone: '+989120000001', email: null, pendingEmail: null });
      if (r === 'POST /me/phone/change/request') return fresh ? json(200, { expiresAt: '' }) : fail(412, 'PRECONDITION_FAILED', { reauth: true });
      if (r === 'POST /auth/reauth/otp/verify') fresh = true;
      return r.endsWith('otp/request') ? json(200, { expiresAt: '' }) : json(204, null);
    });
    const w = mount(AccountContacts, { attachTo: document.body });
    await flushPromises();
    await w.findAll('button')[0]!.trigger('click');
    const send = async () => { await w.get('form').trigger('submit'); await flushPromises(); };
    await send();
    expect(calls).toHaveLength(1); // an empty number is not sent
    await w.get('#sc-phone').setValue('۰۹۱۲۰۰۰۰۰۰۲');
    await send();
    await w.get('#sc-code').setValue('۱۱۱۱۱۱');
    await send();
    await w.get('#sc-code').setValue('222222');
    await send();
    expect(calls.filter((c) => c.route.startsWith('POST')).map((c) => [c.route, c.body])).toEqual([
      ['POST /me/phone/change/request', { newPhone: '+989120000002' }],
      ['POST /auth/reauth/otp/request', undefined],
      ['POST /auth/reauth/otp/verify', { code: '111111' }],
      ['POST /me/phone/change/request', { newPhone: '+989120000002' }],
      ['POST /me/phone/change/verify', { newPhone: '+989120000002', code: '222222' }],
    ]);
  });
});

describe('EmailSignIn', () => {
  it('asks for the second factor only when the account has one, and sends it with the password', async () => {
    server(() => (calls.length === 1 ? fail(401, 'MFA_REQUIRED') : json(200, { isNewAccount: false, principalId: 'usr_1', mfaVerified: true })));
    const w = mount(EmailSignIn, { attachTo: document.body });
    const send = async () => { await w.get('form').trigger('submit'); await flushPromises(); };
    await send();
    expect(calls).toHaveLength(0);
    await w.get('#lg-email').setValue(' a@b.ir ');
    await w.get('#lg-pass').setValue('long-enough-words');
    await send();
    expect(w.emitted('done')).toBeUndefined();
    await w.get('#lg-totp').setValue('۱۲۳۴۵۶');
    await send();
    expect(calls[1]!.body).toEqual({ email: 'a@b.ir', password: 'long-enough-words', totpCode: '123456' });
    expect(w.emitted('done')).toHaveLength(1);
  });
});
