import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { DEV_CODE } from './env';

export type Principal = 'admin' | 'organizer' | 'referee' | 'captain' | 'player' | 'reporter' | 'finance';

/** Sign in through the development double on /login (POST /auth/dev-session sets the httpOnly session cookie). */
export async function loginAs(page: Page, principal: Principal, redirect = '/account'): Promise<void> {
  await page.goto(`/login?redirect=${encodeURIComponent(redirect)}`);
  await page.locator('details.p-login-dev > summary').click();
  await page.locator('#dev-principal').fill(`usr_seed_${principal}`);
  await page.locator('#dev-code').fill(DEV_CODE);
  await page.locator('details.p-login-dev button[type="submit"]').click();
  await expect(page).toHaveURL((u) => u.pathname === redirect);
  // the session is real: /auth/me answers with the seeded principal
  const me = await page.request.get('/api/v1/auth/me');
  expect(me.ok()).toBe(true);
  expect((await me.json()).principal.id).toBe(`usr_seed_${principal}`);
}

const ASCII = (s: string) => s.replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));

/** Latest SMS sent to a normalized +989… number via the protected dev inbox (development only). */
export async function devSms(request: APIRequestContext, phone: string): Promise<Array<{ at: string; text: string; kind: string }>> {
  const r = await request.get(`/api/v1/dev/inbox/sms?phone=${encodeURIComponent(phone)}`, { headers: { 'x-dev-code': DEV_CODE } });
  expect(r.status(), await r.text()).toBe(200);
  return (await r.json()).items;
}

/** Polls the dev inbox until an OTP for the phone arrives and returns its 6 ASCII digits. */
export async function readOtp(request: APIRequestContext, phone: string, after = ''): Promise<string> {
  let code = '';
  await expect.poll(async () => {
    const latest = (await devSms(request, phone)).find((x) => x.at > after);
    code = latest ? (ASCII(latest.text).match(/\b\d{6}\b/)?.[0] ?? '') : '';
    return code;
  }, { timeout: 15_000 }).toMatch(/^\d{6}$/);
  return code;
}
