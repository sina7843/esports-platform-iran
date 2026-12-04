import { describe, expect, it } from 'vitest';
import { dateToIso, isIranMobile, isNonNegativeInt, isUtcInstant, safeRedirect } from './validators';

describe('isIranMobile (UX-004 digit normalisation)', () => {
  it('accepts Persian, Arabic-Indic and Latin digits identically, trimming surrounding space', () => {
    expect(isIranMobile('09123456789')).toBe(true);
    expect(isIranMobile('۰۹۱۲۳۴۵۶۷۸۹')).toBe(true);
    expect(isIranMobile('٠٩١٢٣٤٥٦٧٨٩')).toBe(true);
    expect(isIranMobile('  ۰۹۱۲۳۴۵۶۷۸۹ ')).toBe(true);
    expect(isIranMobile('۰۹۱2٣٤5۶۷۸۹')).toBe(true); // mixed scripts
  });

  it('rejects wrong length, landlines, international form and inner separators', () => {
    expect(isIranMobile('0912345678')).toBe(false);
    expect(isIranMobile('091234567890')).toBe(false);
    expect(isIranMobile('02112345678')).toBe(false);
    expect(isIranMobile('+989123456789')).toBe(false);
    expect(isIranMobile('0912 345 6789')).toBe(false);
    expect(isIranMobile('')).toBe(false);
  });
});

describe('isNonNegativeInt', () => {
  it('accepts zero and up to 15 digits in any digit script', () => {
    expect(isNonNegativeInt('0')).toBe(true);
    expect(isNonNegativeInt('۱۲۰۰۰۰')).toBe(true);
    expect(isNonNegativeInt('9'.repeat(15))).toBe(true);
  });

  it('rejects negatives, decimals (incl. Persian decimal separator), grouping and overflow', () => {
    expect(isNonNegativeInt('-1')).toBe(false);
    expect(isNonNegativeInt('1.5')).toBe(false);
    expect(isNonNegativeInt('۱٫۵')).toBe(false);
    expect(isNonNegativeInt('۱٬۲۰۰')).toBe(false);
    expect(isNonNegativeInt('9'.repeat(16))).toBe(false);
    expect(isNonNegativeInt('')).toBe(false);
    expect(isNonNegativeInt('1e3')).toBe(false);
  });
});

describe('dateToIso', () => {
  it('maps a calendar day to noon UTC so Asia/Tehran never shifts the day', () => {
    expect(dateToIso('2026-03-20')).toBe('2026-03-20T12:00:00.000Z');
    expect(dateToIso('۲۰۲۶-۰۳-۲۰')).toBe('2026-03-20T12:00:00.000Z');
  });

  it('rejects impossible dates instead of rolling them over', () => {
    expect(dateToIso('2026-02-30')).toBeNull();
    expect(dateToIso('2026-13-01')).toBeNull();
    expect(dateToIso('2025-02-29')).toBeNull();
    expect(dateToIso('2024-02-29')).toBe('2024-02-29T12:00:00.000Z');
  });

  it('rejects non YYYY-MM-DD shapes (Jalali-looking slashes, missing padding)', () => {
    expect(dateToIso('1405/01/01')).toBeNull();
    expect(dateToIso('2026-3-20')).toBeNull();
    expect(dateToIso('')).toBeNull();
  });
});

describe('isUtcInstant', () => {
  it('accepts Z instants with optional milliseconds', () => {
    expect(isUtcInstant('2026-12-31T00:00:00Z')).toBe(true);
    expect(isUtcInstant('2026-12-31T23:59:59.999Z')).toBe(true);
  });

  it('rejects offsets, missing Z, sub-millisecond precision and impossible months', () => {
    expect(isUtcInstant('2026-12-31T00:00:00+03:30')).toBe(false);
    expect(isUtcInstant('2026-12-31T00:00:00')).toBe(false);
    expect(isUtcInstant('2026-12-31T00:00:00.1234Z')).toBe(false);
    expect(isUtcInstant('2026-13-01T00:00:00Z')).toBe(false);
    expect(isUtcInstant('۲۰۲۶-12-31T00:00:00Z')).toBe(false); // strict: no digit normalisation here
  });
});

describe('safeRedirect (UX-007 open-redirect guard)', () => {
  it('keeps same-origin path, query and hash; takes the first value of a repeated query param', () => {
    expect(safeRedirect('/events/1?tab=a#x')).toBe('/events/1?tab=a#x');
    expect(safeRedirect(['/account', '//evil.example'])).toBe('/account');
  });

  it('rejects backslash, scheme, protocol-relative, CR/LF and non-string values', () => {
    for (const bad of ['/\\evil.example', 'javascript:alert(1)', '/javascript:alert(1)', '//evil.example/x', '/\r\nSet-Cookie:x', 'evil.example', 42, null, {}]) {
      expect(safeRedirect(bad), String(bad)).toBe('/');
    }
    expect(safeRedirect(['//evil.example', '/account'])).toBe('/');
  });

  it('a tab inside the path cannot smuggle a protocol-relative URL', () => {
    expect(safeRedirect('/\t/evil.example')).toBe('/');
  });
});
