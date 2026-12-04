import { safeReturnPath } from '@esp/contracts';
import { normalizeDigits } from '@esp/contracts';
import { num, t } from './i18n';

/** Persian/Arabic-Indic/Latin digits are processed identically (UX-004). */
export function isIranMobile(value: string): boolean {
  return /^09\d{9}$/.test(normalizeDigits(value.trim()));
}

export function isNonNegativeInt(value: string): boolean {
  return /^\d{1,15}$/.test(normalizeDigits(value.trim()));
}

/** Gregorian YYYY-MM-DD to a noon-UTC ISO instant (avoids a day shift in Asia/Tehran); null when invalid. */
export function dateToIso(value: string): string | null {
  const v = normalizeDigits(value.trim());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T12:00:00.000Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v ? null : d.toISOString();
}

/** Strict UTC instant, e.g. 2026-12-31T00:00:00Z */
export function isUtcInstant(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value) && !Number.isNaN(Date.parse(value));
}

/** UX-007: only same-origin relative paths are honored after login (no open redirect). */
export function safeRedirect(value: unknown): string {
  // UX-007: one shared rule with the API (no scheme, no protocol-relative, no backslash, no control characters)
  return safeReturnPath(Array.isArray(value) ? value[0] : value);
}

// ---- form validation (owner rule: the front end only ever sends data the API contract accepts)

/** Latin digits, trimmed — apply to every typed value before validating or sending. */
export function clean(value: string | null | undefined): string {
  return normalizeDigits((value ?? '').trim());
}
/** Optional text field: '' → null, otherwise the cleaned value. */
export function cleanOrNull(value: string | null | undefined): string | null {
  return clean(value) || null;
}

export function isEmail(value: string): boolean {
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value.trim());
}

export function isHttpsUrl(value: string): boolean {
  try {
    const u = new URL(value.trim());
    return u.protocol === 'https:' && !!u.hostname && value.trim().length <= 500;
  } catch {
    return false;
  }
}

/** URL slug as the API takes it: lower-case latin letters, digits and dashes. */
export function isSlug(value: string, min = 2, max = 60): boolean {
  return value.length >= min && value.length <= max && /^[a-z0-9-]+$/.test(value);
}

/** Integer in [min, max] after digit normalisation; returns the number or null. */
export function toInt(value: string | number | null | undefined, min = 0, max = Number.MAX_SAFE_INTEGER): number | null {
  const v = typeof value === 'number' ? String(value) : clean(value);
  if (!/^-?\d{1,16}$/.test(v)) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}

/** Local datetime (`YYYY-MM-DDTHH:mm`, as from QDateField / datetime-local) or ISO string → ISO instant, null when invalid. */
export function toInstant(value: string | null | undefined): string | null {
  const v = clean(value);
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** File type/size guard before an upload: `accept` is a list of MIME types or `.ext` suffixes. */
export function fileProblem(file: File, accept: readonly string[], maxBytes: number): 'type' | 'size' | null {
  const name = file.name.toLowerCase();
  const ok = accept.some((a) => (a.startsWith('.') ? name.endsWith(a) : a.endsWith('/*') ? file.type.startsWith(a.slice(0, -1)) : file.type === a));
  if (!ok) return 'type';
  return file.size > maxBytes || file.size === 0 ? 'size' : null;
}

type Issue = { code: string; path: PropertyKey[]; minimum?: unknown; maximum?: unknown; origin?: string; format?: string };
type Schema = { safeParse(v: unknown): { success: true } | { success: false; error: { issues: Issue[] } } };

/**
 * Runs the same zod contract the API validates and returns the first message per field path ("links.0.url").
 * Messages are Persian/English via the `fv.*` keys; callers can override a path with their own wording.
 */
export function contractErrors(schema: Schema, payload: unknown): Record<string, string> {
  const r = schema.safeParse(payload);
  if (r.success) return {};
  const out: Record<string, string> = {};
  for (const i of r.error.issues) {
    const path = i.path.map(String).join('.');
    if (!(path in out)) out[path] = issueText(i);
  }
  return out;
}

function issueText(i: Issue): string {
  const n = (v: unknown) => num(Number(v));
  if (i.code === 'too_small') {
    if (i.origin === 'string') return Number(i.minimum) <= 1 ? t('fv.required') : t('fv.minLen', { n: n(i.minimum) });
    if (i.origin === 'array') return t('fv.minItems', { n: n(i.minimum) });
    return t('fv.min', { n: n(i.minimum) });
  }
  if (i.code === 'too_big') {
    if (i.origin === 'string') return t('fv.maxLen', { n: n(i.maximum) });
    if (i.origin === 'array') return t('fv.maxItems', { n: n(i.maximum) });
    return t('fv.max', { n: n(i.maximum) });
  }
  if (i.code === 'invalid_format') return i.format === 'email' ? t('fv.email') : i.format === 'url' ? t('fv.url') : t('fv.format');
  if (i.code === 'invalid_type') return t('fv.required');
  if (i.code === 'invalid_value') return t('fv.choose');
  return t('fv.format');
}

/** Inline message for a text input checked against the API's min/max length (min 0 = optional). */
export function textError(value: string | null | undefined, min: number, max: number): string | undefined {
  const v = (value ?? '').trim();
  if (!v) return min > 0 ? t('fv.required') : undefined;
  if (v.length < min) return t('fv.minLen', { n: num(min) });
  return v.length > max ? t('fv.maxLen', { n: num(max) }) : undefined;
}

/** Inline message for an integer input (rial amounts: min 0); empty is an error unless `optional`. */
export function intError(value: string | number | null | undefined, min = 0, max = Number.MAX_SAFE_INTEGER, optional = false): string | undefined {
  if (value == null || clean(String(value)) === '') return optional ? undefined : t('fv.required');
  if (toInt(value, Number.MIN_SAFE_INTEGER) == null) return t('fv.int');
  const n = toInt(value, Number.MIN_SAFE_INTEGER)!;
  if (n < min) return t('fv.min', { n: num(min) });
  return n > max ? t('fv.max', { n: num(max) }) : undefined;
}

/** Drops undefined entries so `Object.keys(errs).length` tells whether a form is valid. */
export function compact(errs: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(Object.entries(errs).filter((e): e is [string, string] => !!e[1]));
}
