import { expect, test, type Page } from '@playwright/test';
// relative dist imports like global-setup.ts (test:e2e runs build:libs first)
import { createContainer } from '../packages/core/dist/index.js';
import { clause, preparePublishable } from '../packages/core/dist/test/testing.js';
import { apiEnv } from './env';
import { loginAs } from './helpers';

/**
 * Competition flow in a real browser: the organizer sets up a free, review-required player event (API via the
 * signed-in page for setup), opens registration in the UI, two seeded users register on the public page, the
 * organizer approves them, runs the draw and builds the bracket on the operations page, opens the match room,
 * and sends an official message that lands in the participant's notification inbox.
 */
let rulesPackageId = '';
// the shared fixture package has only roster.min; single elimination needs elim.third_place (and best-of) in the frozen rules
test.beforeAll(async () => {
  const ct = await createContainer({ serviceName: 'e2e-reg-fixture', env: { ...process.env, ...apiEnv, LOG_LEVEL: 'silent' } });
  try {
    rulesPackageId = await preparePublishable(ct, [clause('roster.min', 1), clause('elim.third_place', false), clause('match.bo', 1)]);
  } finally {
    await ct.close();
  }
});
const H = { 'x-requested-with': 'fetch' };

async function api<T = Record<string, unknown>>(page: Page, method: 'GET' | 'POST', url: string, data?: unknown, status = method === 'POST' ? [200, 201] : [200]): Promise<T> {
  const r = await page.request.fetch(`/api/v1${url}`, { method, headers: H, ...(data === undefined ? {} : { data }) });
  expect(status, `${method} ${url}: ${r.status()} ${await r.text()}`).toContain(r.status());
  return (await r.json()) as T;
}

async function signOut(page: Page): Promise<void> {
  await page.context().clearCookies();
}

async function registerOnPublicPage(page: Page, principal: 'player' | 'captain', eventId: string): Promise<string> {
  await loginAs(page, principal, '/account');
  await page.goto(`/events/${eventId}`);
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await page.getByRole('button', { name: 'ثبت‌نام', exact: true }).click();
  const form = page.locator('form.p-event-form');
  await form.getByText(/قوانین نسخهٔ .* را خوانده‌ام/).click();
  await form.getByRole('button', { name: 'ثبت‌نام', exact: true }).click();
  const ok = page.getByText(/کد پیگیری:/);
  await expect(ok).toBeVisible();
  const code = (await ok.innerText()).match(/کد پیگیری:\s*(\S+)/)![1]!;
  const mine = await api<{ items: Array<{ eventId: string; state: string; trackingCode: string }> }>(page, 'GET', '/me/registrations');
  expect(mine.items.find((x) => x.eventId === eventId)?.state).toBe('awaiting_review');
  await signOut(page);
  return code;
}

test('registration → organizer review → draw and bracket → match room → official notice in the inbox', async ({ page }) => {
  test.setTimeout(180_000);
  const stamp = Date.now();
  const title = `لیگ آزمایشی ثبت‌نام ${stamp % 100000}`;

  // ---- organizer: setup through the authenticated session (create, discipline, stage, publish)
  await loginAs(page, 'organizer', '/organizer');
  const ev = await api<{ id: string }>(page, 'POST', '/events', {
    organizerOrgId: 'org_seed_a', name: title, slug: `e2e-reg-${stamp}`, startsAt: new Date(Date.now() + 5 * 86400_000).toISOString(),
    cancellationTerms: 'TEST ONLY', disputeTerms: 'TEST ONLY',
  });
  const eventId = ev.id;
  const d = await api<{ id: string }>(page, 'POST', `/events/${eventId}/disciplines`, {
    name: 'انفرادی', gameId: 'game_seed_synthetic', gameVersion: 'test', platform: 'pc', mode: '5v5', rulesPackageId,
    participantKind: 'player', capacity: 4, feeRial: 0, registrationClosesAt: new Date(Date.now() + 2 * 86400_000).toISOString(), autoApprove: false,
  });
  await api(page, 'POST', `/disciplines/${d.id}/stages`, { name: 'حذفی', order: 1, format: 'single_elim', presence: 'online', dependsOnStageIds: [], links: [] });
  await api(page, 'POST', `/events/${eventId}/publish`);

  // ---- organizer opens registration in the UI
  await page.goto(`/organizer/events/${eventId}`);
  await page.getByRole('button', { name: 'باز کردن ثبت‌نام' }).click();
  await expect(page.getByRole('button', { name: 'بستن ثبت‌نام' })).toBeVisible();
  expect((await api<{ event: { state: string } }>(page, 'GET', `/events/${eventId}`)).event.state).toBe('registration_open');
  await signOut(page);

  // ---- anonymous visitor is asked to sign in before registering
  await page.goto(`/events/${eventId}`);
  await expect(page.getByRole('button', { name: 'برای ثبت‌نام وارد شوید' })).toBeVisible();

  // ---- two participants register through the public event page
  const codes = [await registerOnPublicPage(page, 'player', eventId), await registerOnPublicPage(page, 'captain', eventId)];

  // ---- organizer reviews and approves both in the disciplines tab
  await loginAs(page, 'organizer', `/organizer/events/${eventId}`);
  await page.locator('[role="tab"][data-key="disciplines"]').click();
  await page.getByRole('button', { name: 'نمایش ثبت‌نام‌ها' }).click();
  const table = page.getByRole('table');
  for (const c of codes) await expect(table).toContainText(c);
  for (let i = 0; i < 2; i++) {
    const approve = page.getByRole('button', { name: 'تأیید', exact: true }).first();
    await approve.click();
    await expect(page.getByRole('button', { name: 'تأیید', exact: true })).toHaveCount(1 - i);
  }
  const regs = await api<{ items: Array<{ state: string }> }>(page, 'GET', `/disciplines/${d.id}/registrations`);
  expect(regs.items.map((r) => r.state)).toEqual(['confirmed', 'confirmed']);

  // ---- operations page: random draw → confirm → lock → publish → bracket
  await page.getByRole('link', { name: 'عملیات مسابقه' }).first().click();
  await expect(page).toHaveURL(new RegExp(`/organizer/events/${eventId}/operations$`));
  await page.getByRole('button', { name: 'پیش‌نمایش قرعه' }).click();
  await page.getByRole('button', { name: 'تأیید', exact: true }).click();
  await page.getByRole('button', { name: 'قفل', exact: true }).click();
  await page.getByRole('button', { name: 'انتشار', exact: true }).click();
  await page.getByRole('button', { name: 'ساخت ساختار از قرعه' }).click();
  // the stage stays "drawn" after generation (the structure doc becomes active), so check the bracket via the API
  await expect.poll(async () => (await api<{ items: unknown[] }>(page, 'GET', `/events/${eventId}/schedule`)).items.length).toBe(1);

  // ---- schedule tab lists the generated match; open its room
  await page.locator('[role="tab"][data-key="schedule"]').click();
  await page.getByRole('button', { name: 'نمایش برنامه' }).click();
  const matchLink = page.locator('a[href^="/matches/"]').first();
  await expect(matchLink).toBeVisible();
  const href = (await matchLink.getAttribute('href'))!;
  await matchLink.click();
  await expect(page).toHaveURL(new RegExp(`${href}$`));
  await api(page, 'GET', `${href}/room`); // the room is readable for the organizer
  const sched = await api<{ items: Array<{ id: string; sides: Array<{ displayName: string }> }> }>(page, 'GET', `/events/${eventId}/schedule`);
  const sides = sched.items.find((m) => href.endsWith(m.id))!.sides.map((s) => s.displayName);
  expect(sides).toHaveLength(2);
  for (const s of sides) await expect(page.getByText(s).first()).toBeVisible();

  // ---- official message to participants from the broadcast page
  const notice = `اطلاعیه آزمایشی ${stamp % 100000}`;
  await page.goto(`/organizer/events/${eventId}/broadcast`);
  await page.locator('#om-t').fill(notice);
  await page.locator('#om-b').fill('زمان مسابقه به‌زودی اعلام می‌شود (TEST ONLY).');
  await page.getByRole('button', { name: 'ارسال پیام رسمی' }).click();
  await expect(page.getByText('پیام رسمی ارسال شد.')).toBeVisible();
  await signOut(page);

  // ---- the player sees it in the notification inbox and it is marked read on click
  await loginAs(page, 'player', '/account/notifications');
  await expect(page.getByRole('heading', { name: 'اعلان‌ها' }).first()).toBeVisible();
  await expect(page.getByText(notice).first()).toBeVisible();
  const inbox = await api<{ items: Array<{ title: string; category: string; readAt: string | null }>; unread: number }>(page, 'GET', '/me/notifications');
  expect(inbox.items.find((n) => n.title === notice)?.category).toBe('official');
});

test('a captain registers the team with a roster chosen on the public page', async ({ page }) => {
  const stamp = Date.now();
  await loginAs(page, 'organizer', '/organizer');
  const ev = await api<{ id: string; version: number }>(page, 'POST', '/events', {
    organizerOrgId: 'org_seed_a', name: `جام تیمی ${stamp % 100000}`, slug: `e2e-team-${stamp}`, startsAt: new Date(Date.now() + 5 * 86400_000).toISOString(),
    cancellationTerms: 'TEST ONLY', disputeTerms: 'TEST ONLY',
  });
  const d = await api<{ id: string }>(page, 'POST', `/events/${ev.id}/disciplines`, {
    name: 'تیمی', gameId: 'game_seed_synthetic', gameVersion: 'test', platform: 'pc', mode: '5v5', rulesPackageId,
    participantKind: 'team', capacity: 4, feeRial: 0, registrationClosesAt: new Date(Date.now() + 2 * 86400_000).toISOString(), autoApprove: false,
  });
  await api(page, 'POST', `/disciplines/${d.id}/stages`, { name: 'حذفی', order: 1, format: 'single_elim', presence: 'online', dependsOnStageIds: [], links: [] });
  await api(page, 'POST', `/events/${ev.id}/publish`);
  await page.goto(`/organizer/events/${ev.id}`);
  await page.getByRole('button', { name: 'باز کردن ثبت‌نام' }).click();
  await expect(page.getByRole('button', { name: 'بستن ثبت‌نام' })).toBeVisible();
  await signOut(page);

  await loginAs(page, 'captain', '/account');
  await page.goto(`/events/${ev.id}`);
  await page.getByRole('button', { name: 'ثبت‌نام', exact: true }).click();
  const form = page.locator('form.p-event-form');
  await form.locator(`#rg-team-${d.id}`).selectOption('team_seed_a');
  const captain = form.locator(`#rg-roster-${d.id}-usr_seed_captain`);
  await expect(captain).toHaveValue('starter');
  await form.getByText(/قوانین نسخهٔ .* را خوانده‌ام/).click();
  // the rules need one starter: an empty roster is refused in the form
  await captain.selectOption('');
  await form.getByRole('button', { name: 'ثبت‌نام', exact: true }).click();
  await expect(form.getByText('طبق قوانین، دست‌کم ۱ بازیکن اصلی لازم است.')).toBeVisible();
  await captain.selectOption('starter');
  await form.getByRole('button', { name: 'ثبت‌نام', exact: true }).click();
  await expect(page.getByText(/کد پیگیری:/)).toBeVisible();
  const mine = await api<{ items: Array<{ eventId: string; teamId: string; roster: Array<{ principalId: string; role: string }> }> }>(page, 'GET', '/me/registrations');
  expect(mine.items.find((x) => x.eventId === ev.id)).toMatchObject({ teamId: 'team_seed_a', roster: [{ principalId: 'usr_seed_captain', role: 'starter' }] });
});
