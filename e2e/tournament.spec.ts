import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { DEV_CODE, TMP_DIR } from './env';
import { loginAs } from './helpers';

const fixture = () => JSON.parse(readFileSync(join(TMP_DIR, 'fixture.json'), 'utf8')) as { rulesPackageId: string };
const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const faNum = (n: number) => String(n).replace(/\d/g, (d) => FA_DIGITS[Number(d)]!);

/** QDateField: open the Jalali picker, go to next month (always in the future), pick a day, confirm. */
async function pickDate(page: Page, id: string, day: number): Promise<void> {
  await page.locator(`#${id}`).click();
  const pop = page.locator(`#${id}-pop`);
  await expect(pop).toBeVisible();
  await pop.locator('.q-date-field__nav').nth(1).click();
  await pop.locator('.q-date-field__day', { hasText: new RegExp(`^${faNum(day)}$`) }).click();
  await pop.locator('.q-date-field__done').click();
  await expect(pop).toBeHidden();
}

async function createDraft(page: Page, title: string, slug: string): Promise<string> {
  await page.locator('#ev-name').fill(title);
  await page.locator('#ev-slug').fill(slug);
  await pickDate(page, 'ev-start', 20);
  await page.locator('#ev-ct').fill('شرایط لغو آزمایشی (TEST ONLY)');
  await page.locator('#ev-dt').fill('شرایط اعتراض آزمایشی (TEST ONLY)');
  await page.locator('#create button[type="submit"]').click();
  await expect(page).toHaveURL(/\/organizer\/events\/[^/]+$/);
  const id = new URL(page.url()).pathname.split('/').pop()!;
  await expect(page.locator('h1, .q-page-header__title').filter({ hasText: title }).first()).toBeVisible();
  return id;
}

test('organizer creates a Persian-titled tournament in the UI, publishes it, and the public sees it', async ({ page }) => {
  const title = `جام نوروزی ${faNum(Date.now() % 100000)}`;
  await loginAs(page, 'organizer', '/organizer');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  const id = await createDraft(page, title, `e2e-${Date.now()}`);

  // discipline with a ready game + published rules package (fixture), registration closing before the start
  await page.locator('[role="tab"][data-key="disciplines"]').click();
  await page.locator('#dc-n').fill('انفرادی');
  await page.locator('#dc-g').selectOption('game_seed_synthetic');
  await page.locator('#dc-gv').fill('test');
  await page.locator('#dc-p').fill('pc');
  await page.locator('#dc-m').fill('5v5');
  await page.locator('#dc-r').selectOption(fixture().rulesPackageId);
  await pickDate(page, 'dc-cl', 10);
  await page.locator('form:has(#dc-n) button[type="submit"]').click();
  await expect(page.locator('[role="tab"][data-key="disciplines"]')).toContainText('۱');
  await page.locator('[role="tab"][data-key="overview"]').click();

  const publish = page.getByRole('button', { name: 'انتشار', exact: true });
  await expect(publish).toBeEnabled();
  await publish.click();
  await expect(publish).toBeHidden(); // the publication gate card disappears once the state leaves draft
  const pub = await (await page.request.get(`/api/v1/events/${id}`)).json();
  expect(pub.event.state).toBe('published');

  // listed on the organizer dashboard
  await page.goto('/organizer');
  const card = page.locator(`a[href="/organizer/events/${id}"]`);
  await expect(card).toContainText(title);
  await card.click();
  await expect(page).toHaveURL(new RegExp(`/organizer/events/${id}$`));

  // public events page, as an anonymous visitor
  await page.context().clearCookies();
  await page.goto('/events');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  const pubCard = page.locator(`a[href="/events/${id}"]`);
  await expect(pubCard).toContainText(title);
  await pubCard.click();
  await expect(page.getByText(title).first()).toBeVisible();
});

test('platform admin without an organizer grant is refused the organizer workspace (no event.manage)', async ({ page }) => {
  await page.goto('/login?redirect=%2Forganizer');
  await page.locator('details.p-login-dev > summary').click();
  await page.locator('#dev-principal').fill('usr_seed_admin');
  await page.locator('#dev-code').fill(DEV_CODE);
  await page.locator('details.p-login-dev button[type="submit"]').click();
  await expect(page).toHaveURL(/\/403\?from=\/organizer/);
  await expect(page.locator('#ev-name')).toHaveCount(0);
});
