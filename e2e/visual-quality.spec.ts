import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { TMP_DIR } from './env';
import { loginAs, type Principal } from './helpers';
import { routes } from './visual-routes';

/**
 * Design rules measured on every page, at phone, tablet and desktop width, in both themes: WCAG AA contrast, no sideways
 * scrolling, touch targets (24 px), the type scale, the 4/8 px spacing grid and the heading order. The file name sorts last, so in
 * a full run the pages hold the events, teams and courses the other specs made.
 */
const WIDTHS = [['phone', 390, 844], ['tablet', 820, 1180], ['desktop', 1440, 900]] as const;
const OUT = join(TMP_DIR, 'visual');
type Finding = { rule: string; what: string };

/** Runs in the page; returns every broken rule. */
function measure(): Finding[] {
  const out: Finding[] = [];
  const add = (rule: string, what: string) => { if (!out.some((f) => f.rule === rule && f.what === what)) out.push({ rule, what }); };
  const SCALE = [12, 13, 14, 16, 18, 22, 30, 36, 48, 64, 72];
  const name = (e: Element) => `${e.tagName.toLowerCase()}${[...e.classList].slice(0, 2).map((c) => `.${c}`).join('')}`;
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const rgba = (c: string): number[] => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data; return [d[0]!, d[1]!, d[2]!, d[3]! / 255]; };
  const over = (f: number[], b: number[]) => [0, 1, 2].map((i) => f[i]! * f[3]! + b[i]! * (1 - f[3]!)).concat(1);
  const lum = (c: number[]) => { const [r, g, b] = c.slice(0, 3).map((v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
  const visible = (e: Element) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.clipPath !== 'inset(50%)' && s.clip !== 'rect(0px, 0px, 0px, 0px)' && e.checkVisibility({ opacityProperty: true }); };
  /** null = a picture or gradient is behind the text, so one number cannot be given */
  const backdrop = (e: Element): number[] | null => {
    const stack: number[][] = [];
    for (let n: Element | null = e; n; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.backgroundImage !== 'none' && !n.matches('.k-panel, body, html')) return null;
      const c = rgba(s.backgroundColor);
      if (c[3]! > 0) stack.push(c);
      if (c[3] === 1) break;
    }
    return stack.reverse().reduce((b, f) => over(f, b), [0, 0, 0, 1]);
  };

  const root = document.documentElement;
  if (root.scrollWidth > root.clientWidth + 1) {
    const wide = [...document.querySelectorAll('main *')].filter((e) => { const r = e.getBoundingClientRect(); return visible(e) && (r.left < -1 || r.right > root.clientWidth + 1); });
    add('overflow', `${root.scrollWidth}px in ${root.clientWidth}px: ${wide.slice(-1).map(name).join()}`);
  }
  for (const e of document.querySelectorAll('body *')) {
    if (!visible(e) || e.closest('svg, [aria-hidden="true"], .q-hall-board')) continue; // the hall board scales with its screen (D-080)
    const s = getComputedStyle(e);
    const own = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim());
    if (own) {
      const size = parseFloat(s.fontSize);
      if (!SCALE.some((v) => Math.abs(v - size) < 0.1)) add('type scale', `${name(e)} ${size}px`);
      const bg = backdrop(e);
      if (bg && !e.closest('[disabled], [aria-disabled="true"], .q-switch:has(:disabled), .q-checkbox:has(:disabled)')) { // AA leaves disabled controls out
        const a = lum(over(rgba(s.color), bg)); const b = lum(bg);
        const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        const need = size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700) ? 3 : 4.5;
        if (ratio < need) add('contrast', `${name(e)} ${ratio.toFixed(2)} < ${need}`);
      }
    }
    // fields centre their text in the 44 px control; an alert takes its thicker edge off the padding, so both sides match
    for (const p of ['paddingTop', 'paddingBottom', 'paddingLeft', 'paddingRight', 'rowGap', 'columnGap'] as const) {
      const v = parseFloat(s[p]);
      if (v > 2 && Math.abs(v / 4 - Math.round(v / 4)) > 0.01 && !e.matches('input, select, textarea, .q-checkbox, .q-radio-group__option, .q-alert')) add('spacing', `${name(e)} ${p} ${v}px`);
    }
    if (e.matches('a[href], button, input:not([type=hidden]), select, textarea, summary, [role=tab]')) {
      const r = e.getBoundingClientRect();
      const inText = s.display === 'inline' && !!e.parentElement && e.parentElement.textContent!.trim().length > e.textContent!.trim().length;
      if (!inText && !e.closest('label') && Math.min(r.width, r.height) < 24) add('target', `${name(e)} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
  }
  // people see names, never internal ids; a code meant to be copied sits in <code>
  const walk = document.createTreeWalker(document.querySelector('main') ?? document.body, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const raw = /\b(usr|team|org|evt|mch|reg|dsc|stg|prt|game|apr|prz|sub)_([0-9A-Z]{26}|seed_\w+)\b/.exec(n.textContent!)?.[0];
    if (raw && n.parentElement && visible(n.parentElement) && !n.parentElement.closest('code, textarea, script, style')) add('raw id', `${name(n.parentElement)} ${raw.split('_')[0]}_…`);
  }
  for (const e of document.querySelectorAll('main *')) { // a missing translation shows its key
    const own = [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent!.trim()).join('');
    if (/^[a-z]\w*(\.\w+)+$/.test(own) && visible(e) && !e.closest('code, textarea, script, style')) add('raw key', `${name(e)} ${own}`);
  }
  const heads = [...document.querySelectorAll('main h1, main h2, main h3, main h4')].filter((e) => e.checkVisibility());
  const h1 = heads.filter((e) => e.tagName === 'H1').length;
  if (h1 !== 1) add('headings', `${h1} h1`);
  heads.reduce((prev, e) => { const l = Number(e.tagName[1]); if (l > prev + 1) add('headings', `h${prev} then h${l}: ${e.textContent!.trim().slice(0, 30)}`); return l; }, 0);
  return out;
}

async function visit(page: Page, who: string, path: string, all: Record<string, string[]>) {
  await page.goto(path);
  await page.waitForLoadState('networkidle', { timeout: 1500 }).catch(() => undefined); // pages with a live stream never go idle
  await expect(page.locator('main h1').first()).toBeVisible();
  await expect(page.locator('.q-skeleton')).toHaveCount(0, { timeout: 5000 });
  for (const [label, width, height] of WIDTHS) {
    await page.setViewportSize({ width, height });
    for (const theme of ['dark', 'light']) {
      await page.evaluate((t) => { document.documentElement.dataset['theme'] = t; }, theme);
      await page.waitForTimeout(250); // colour transitions
      for (const f of await page.evaluate(measure)) (all[`${f.rule} | ${f.what}`] ??= []).push(`${who} ${path} ${label} ${theme}`);
      const file = `${who}${path.replace(/[^\w-]+/g, '_')}-${label}-${theme}`;
      if (theme === 'dark' || label === 'desktop') await page.screenshot({ path: join(OUT, `${file}.jpg`), type: 'jpeg', quality: 60, fullPage: true });
    }
  }
}

mkdirSync(OUT, { recursive: true });
for (const [who, paths] of Object.entries(routes)) {
  test(`design rules: ${who}`, async ({ page }) => {
    test.setTimeout(400_000);
    if (who !== 'guest') await loginAs(page, who as Principal);
    // E2E_LOCALE=en checks the English, left-to-right layout
    if (process.env['E2E_LOCALE'] === 'en') await page.addInitScript(() => localStorage.setItem('esp.settings.v1', '{"locale":"en","theme":"dark","digits":"latn"}'));
    const all: Record<string, string[]> = {};
    const found = new Set<string>();
    page.on('pageerror', (e) => (all[`script error | ${e.message.slice(0, 120)}`] ??= []).push(page.url()));
    page.on('response', (r) => { if (r.status() >= 500) (all[`server error | ${r.status()} ${new URL(r.url()).pathname.replace(/[a-z]+_\w+/g, ':id')}`] ??= []).push(page.url()); });
    // one detail page of each kind, found through the links of every page visited, detail pages included
    const collect = async () => {
      for (const h of await page.locator('main a[href^="/"]').evaluateAll((a) => a.map((x) => x.getAttribute('href')!.split(/[?#]/)[0]!).filter((h) => !h.startsWith('/api/')))) {
        const kind = h.split('/').map((s) => (/^[a-z]+_|^\w{20,}|%/.test(s) ? ':id' : s)).join('/');
        if (kind.includes(':id') && ![...found].some((f) => f.startsWith(`${kind} `))) found.add(`${kind} ${h}`);
      }
    };
    const look = async (p: string) => {
      try { await visit(page, who, p, all); await collect(); } catch (e) { (all[`broken page | ${String(e).split('\n')[0]!.replaceAll(String.fromCharCode(27), '')}`] ??= []).push(`${who} ${p}`); }
    };
    for (const p of paths) await look(p);
    for (const f of found) await look(f.split(' ')[1]!); // a Set also hands out what is added on the way
    writeFileSync(join(OUT, `report-${who}.json`), JSON.stringify(all, null, 1)); // where each rule broke
    expect(Object.keys(all)).toEqual([]);
  });
}
