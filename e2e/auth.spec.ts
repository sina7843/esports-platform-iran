import { expect, test } from '@playwright/test';
import { loginAs, readOtp } from './helpers';

test('dev sign-in as the seeded admin lands authenticated on the deep link', async ({ page }) => {
  await loginAs(page, 'admin', '/admin');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('html')).toHaveAttribute('lang', 'fa');
  await expect(page.locator('main, [role="main"]').first()).toBeVisible();
});

test('mobile OTP: request with Persian digits, read the code from the dev SMS inbox, verify, signed in', async ({ page }) => {
  const local = `0912${String(Date.now()).slice(-7)}`;
  const phone = `+98${local.slice(1)}`;
  const persian = local.replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]!);
  const before = new Date().toISOString();
  await page.goto('/login?redirect=%2Faccount');
  await page.locator('#otp-phone').fill(persian); // Persian digits normalise to the same number (USR-001)
  await page.locator('form button[type="submit"]').first().click();
  const cells = page.locator('input[autocomplete="one-time-code"], .q-otp-input input');
  await expect(cells.first()).toBeVisible();
  const code = await readOtp(page.request, phone, before);
  await cells.first().click();
  await page.keyboard.type(code);
  await expect(page).toHaveURL(/\/account$/);
  const me = await (await page.request.get('/api/v1/auth/me')).json();
  expect(me.principal.id).toMatch(/^usr_/);
});

test('a wrong OTP is rejected and leaves the visitor signed out', async ({ page }) => {
  const local = `0935${String(Date.now()).slice(-7)}`;
  await page.goto('/login');
  await page.locator('#otp-phone').fill(local);
  await page.locator('form button[type="submit"]').first().click();
  const cells = page.locator('input[autocomplete="one-time-code"], .q-otp-input input');
  await expect(cells.first()).toBeVisible();
  const real = await readOtp(page.request, `+98${local.slice(1)}`);
  const wrong = real === '000000' ? '111111' : '000000';
  await cells.first().click();
  await page.keyboard.type(wrong);
  await expect(page.locator('[role="alert"], .q-form-field__error').first()).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
  expect((await page.request.get('/api/v1/auth/me')).status()).toBe(401);
});
