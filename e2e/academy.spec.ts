import { expect, test } from '@playwright/test';
import { loginAs } from './helpers';

/** Stage 1 of the academy in the browser: grant, course, session, publish, enroll, leave. */
test('a teacher publishes a course and a player enrolls and leaves', async ({ browser }, info) => {
  const [adminCtx, teacherCtx, playerCtx] = await Promise.all([browser.newContext(), browser.newContext(), browser.newContext({ viewport: { width: 390, height: 844 } })]);
  const [admin, teacher, player] = await Promise.all([adminCtx.newPage(), teacherCtx.newPage(), playerCtx.newPage()]);
  await loginAs(admin, 'admin');
  const grant = await admin.request.post('/api/v1/acl/grants', { headers: { 'x-requested-with': 'fetch' }, data: { principalId: 'usr_seed_organizer', role: 'teacher', scope: { type: 'site', id: 'site' }, expiresAt: null, reason: 'e2e' } });
  expect(grant.ok(), await grant.text()).toBe(true);

  await loginAs(teacher, 'organizer', '/teach');
  await teacher.locator('#co-title').fill('آموزش CS2 برای تازه‌کارها');
  await teacher.locator('#co-desc').fill('از تنظیمات اولیه تا اولین مسابقه‌ی تیمی.');
  await teacher.locator('#co-cap').fill('۲۰');
  await teacher.locator('#co-mode').selectOption('hybrid');
  await teacher.getByRole('button', { name: 'ساخت دوره' }).click();
  await expect(teacher).toHaveURL(/\/teach\/crs_/);
  const id = teacher.url().split('/').pop()!;

  await teacher.locator('#se-kind').selectOption('video');
  await teacher.locator('#se-title').fill('معرفی و تنظیمات');
  await teacher.getByRole('button', { name: 'افزودن جلسه' }).click();
  await expect(teacher.getByText('معرفی و تنظیمات', { exact: true })).toBeVisible();
  await teacher.screenshot({ path: info.outputPath('teach.png'), fullPage: true });
  await teacher.getByRole('button', { name: 'انتشار' }).click();
  await expect(teacher.getByRole('button', { name: 'بایگانی' })).toBeVisible();

  await loginAs(player, 'player', '/academy');
  await player.screenshot({ path: info.outputPath('academy-mobile.png'), fullPage: true });
  await player.locator(`a[href="/academy/${id}"]`).click();
  await player.getByRole('button', { name: 'ثبت‌نام رایگان' }).click();
  await expect(player.getByText('در این دوره ثبت‌نام کرده‌اید.')).toBeVisible();
  await player.screenshot({ path: info.outputPath('course-mobile.png'), fullPage: true });
  await player.goto('/account/courses');
  await expect(player.locator(`a[href="/academy/${id}"]`)).toBeVisible();

  await player.goto(`/academy/${id}`);
  await player.getByRole('button', { name: 'لغو ثبت‌نام' }).click();
  await player.getByRole('button', { name: 'لغو ثبت‌نام' }).last().click();
  await expect(player.getByRole('button', { name: 'ثبت‌نام رایگان' })).toBeVisible();
  await admin.goto(`/academy/${id}`);
  await admin.screenshot({ path: info.outputPath('course-desktop.png'), fullPage: true });
});
