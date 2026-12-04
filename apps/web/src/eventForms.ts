import type { MessageKey } from './i18n';
import { t } from './i18n';
import { clean, contractErrors } from './validators';

/** Event/discipline/stage/season forms: the API's own zod contract decides validity; cross-field rules get their own wording. */
type Issue = { code: string; path: PropertyKey[]; params?: { rule?: string } };
type Schema = { safeParse(v: unknown): { success: true } | { success: false; error: { issues: Issue[] } } };

const RULES: Record<string, MessageKey> = {
  endsAfterStart: 'fv.dateOrder',
  closesAfterOpens: 'evv.closesAfterOpens',
  lateAfterClose: 'evv.lateAfterClose',
  minAboveCapacity: 'evv.minAboveCapacity',
  checkinWindow: 'evv.checkinWindow',
  required: 'fv.required',
};

const at = (o: unknown, path: string) => path.split('.').reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), o);
const empty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);

/**
 * Field path ("refundPolicy.text") → message. Before the first submit attempt only fields that already hold a value
 * are reported, so an untouched form is not painted red; `tried` reports everything.
 */
export function formErrors(schema: Schema, payload: unknown, tried: boolean): Record<string, string> {
  const out = contractErrors(schema, payload);
  const r = schema.safeParse(payload);
  if (!r.success) {
    for (const i of r.error.issues) {
      const key = i.code === 'custom' ? RULES[i.params?.rule ?? ''] : undefined;
      if (key) out[i.path.map(String).join('.')] = t(key);
    }
  }
  // a number that fails the contract was typed wrong (NaN, fraction), never "missing"
  for (const p of Object.keys(out)) if (typeof at(payload, p) === 'number' && out[p] === t('fv.required')) out[p] = t('fv.int');
  if (tried) return out;
  return Object.fromEntries(Object.entries(out).filter(([p]) => !empty(at(payload, p))));
}

/** A numeric text field (Persian digits accepted): the number, or NaN so the contract rejects it. */
export function numOrNaN(raw: string | number | null | undefined, integer = true): number {
  const v = clean(String(raw ?? ''));
  return (integer ? /^-?\d{1,15}$/ : /^-?\d{1,15}(\.\d+)?$/).test(v) ? Number(v) : Number.NaN;
}

/** Persian message for a server PRECONDITION_FAILED that lists frozen fields. */
export function blockedMessage(details: unknown): string | null {
  const blocked = (details as { blocked?: unknown } | null)?.blocked;
  if (!Array.isArray(blocked) || !blocked.length) return null;
  return t('evv.blocked', { f: blocked.map((k) => fieldLabel(String(k))).join('، ') });
}

export function fieldLabel(field: string): string {
  const key = `evv.f.${field}` as MessageKey;
  const s = t(key);
  return s === key ? field : s;
}
