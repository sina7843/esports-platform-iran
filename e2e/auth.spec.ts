import { expect, test } from '@playwright/test';
import { loginAs, readOtp } from './helpers';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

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

test('a new account sets a picture, moves to another phone number, and founds an organization to apply as an organizer', async ({ page }) => {
  const stamp = String(Date.now()).slice(-7);
  const [first, second] = [`0913${stamp}`, `0914${stamp}`];
  await page.goto('/login?redirect=%2Faccount');
  await page.locator('#otp-phone').fill(first);
  await page.locator('form button[type="submit"]').first().click();
  await page.locator('.q-otp-input input').first().click();
  await page.keyboard.type(await readOtp(page.request, `+98${first.slice(1)}`));
  await expect(page).toHaveURL(/\/account$/);

  // the upload is private; the profile shows a public copy of it
  await page.goto('/account/profile');
  await page.locator('#avatar').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.locator('.c-image img')).toBeVisible();
  await page.locator('form:has(#nick) button[type="submit"]').click();
  await expect.poll(async () => (await (await page.request.get('/api/v1/me/profile')).json()).avatarUrl).toBeTruthy();

  await page.goto('/account/security');
  await page.locator('#contact button').first().click();
  await page.locator('#sc-phone').fill(second);
  await page.locator('#contact form button[type="submit"]').click();
  await expect(page.locator('#sc-code')).toBeVisible();
  await page.locator('#sc-code').fill(await readOtp(page.request, `+98${second.slice(1)}`));
  await page.locator('#contact form button[type="submit"]').click();
  await expect(page.locator('#contact')).toContainText(second.slice(1));

  await page.goto('/organizers');
  await page.locator('#no-name').fill('باشگاه آزمون');
  await page.locator('#no-slug').fill(`club-${stamp}`);
  await page.locator('form:has(#no-name) button[type="submit"]').click();
  await expect(page.locator('#no-name')).toBeHidden();
  await page.locator('#ap-desc').fill('برگزاری لیگ ماهانه برای بازیکنان شهر با داور و قوانین مشخص');
  await page.locator('form:has(#ap-desc) button[type="submit"]').click();
  await expect(page.locator('#mine')).toContainText('باشگاه آزمون');
});
