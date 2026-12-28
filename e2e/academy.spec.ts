import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { apiEnv } from './env';
import { loginAs } from './helpers';

/** The worker marks videos ready; no other spec needs it, so it runs only here. */
let worker: ReturnType<typeof spawn>;
test.beforeAll(() => {
  worker = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], { cwd: join(import.meta.dirname, '../apps/worker'), env: { ...process.env, ...apiEnv, PORT: '5181' }, stdio: 'inherit' });
});
test.afterAll(() => void worker.kill());

/** Grant, course, session, video upload, publish, enroll, session page, leave. */
test('a teacher publishes a course with a video; a player enrolls, opens it and leaves', async ({ browser }, info) => {
  test.setTimeout(120_000);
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

  const video = Buffer.alloc(9 * 1024 * 1024); // two chunks
  video.write('ftypisom', 4);
  const file = { name: 'lesson.mp4', mimeType: 'video/mp4', buffer: video };
  // the connection drops once during the second chunk; the page sends it again by itself
  let drop = 1;
  await teacher.route(/video\?offset=[1-9]/, (r) => (drop-- > 0 ? r.abort() : r.continue()));
  await teacher.locator('input[type=file][id^="vu-"]').setInputFiles(file);
  await expect(teacher.getByRole('progressbar', { name: 'در حال آپلود' })).toBeVisible();
  await expect(teacher.getByText('در حال پردازش', { exact: true })).toBeVisible();
  await teacher.screenshot({ path: info.outputPath('teach.png'), fullPage: true });
  await expect(teacher.getByText('آماده‌ی پخش', { exact: true })).toBeVisible({ timeout: 45_000 });
  await teacher.getByRole('button', { name: 'انتشار' }).click();
  await expect(teacher.getByRole('button', { name: 'بایگانی' })).toBeVisible();

  await loginAs(player, 'player', '/academy');
  await player.screenshot({ path: info.outputPath('academy-mobile.png'), fullPage: true });
  await player.locator(`a[href="/academy/${id}"]`).click();
  await player.getByRole('button', { name: 'ثبت‌نام رایگان' }).click();
  await expect(player.getByText('در این دوره ثبت‌نام کرده‌اید.')).toBeVisible();
  await player.screenshot({ path: info.outputPath('course-mobile.png'), fullPage: true });
  await player.getByRole('link', { name: 'معرفی و تنظیمات' }).click();
  await expect(player.getByText('سرویس ویدیو در حالت آزمایشی است')).toBeVisible();
  await player.screenshot({ path: info.outputPath('session-mobile.png'), fullPage: true });
  const session = player.url();
  await player.goto('/account/courses');
  await expect(player.locator(`a[href="/academy/${id}"]`)).toBeVisible();

  await player.goto(`/academy/${id}`);
  await player.getByRole('button', { name: 'لغو ثبت‌نام' }).click();
  await player.getByRole('button', { name: 'لغو ثبت‌نام' }).last().click();
  await expect(player.getByRole('button', { name: 'ثبت‌نام رایگان' })).toBeVisible();
  await player.goto(session);
  await expect(player.getByText('این جلسه فقط برای ثبت‌نام‌شده‌های دوره باز است.')).toBeVisible();
  await admin.goto(`/academy/${id}`);
  await admin.screenshot({ path: info.outputPath('course-desktop.png'), fullPage: true });
});
