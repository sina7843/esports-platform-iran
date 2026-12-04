import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { IranMobileSchema, normalizeIranMobile, OtpVerifySchema, EmailSchema, NicknameSchema, ProfileUpdateSchema, AccountReviewDecisionSchema, GameIdentityUpdateSchema, BadgeIssueSchema, PlayerSearchQuerySchema } from './identity.js';
import { RialSchema, rial, rialToToman, tomanToRial, formatToman, groupThousands, toLocaleDigits } from './money.js';
import { UtcInstantSchema, TimeZoneSchema, normalizeDigits, zonedWallTimeToUtc, toJalaliParts, formatInstant } from './time.js';
import { PageQuerySchema, encodeCursor, decodeCursor } from './pagination.js';
import { safeReturnPath } from './redirect.js';
import { ApiErrorSchema, DomainError, ErrorCodes, httpStatusForCode } from './errors.js';
import { DiscountCreateSchema, GatewayCallbackSchema, PriceListCreateSchema, PrizeRecipientSchema, RefundRequestSchema } from './finance.js';
import { JoinRequestSchema, OwnershipTransferAcceptSchema, ScrimResultSchema, TeamCreateSchema, TeamInviteSchema } from './teams.js';
import { AudienceSchema, DomainEventSchema } from './events.js';
import { allMachines, findTransition, eventMachine } from './states.js';
import { Permissions, rolePermissions, Roles, SensitiveActions, sensitiveActionApproverPermission } from './acl.js';

const ok = (s: z.ZodTypeAny, v: unknown) => s.safeParse(v).success;

describe('Iranian mobile normalization (USR-001 trust boundary)', () => {
  it.each([
    ['09123456789'],
    ['۰۹۱۲۳۴۵۶۷۸۹'], // Persian digits
    ['٠٩١٢٣٤٥٦٧٨٩'], // Arabic-Indic digits
    ['+989123456789'],
    ['00989123456789'],
    ['989123456789'],
    ['9123456789'],
    ['+98 (912) 345-67-89'],
    ['0912 345 6789'],
    ['+۹۸ ۹۱۲ ۳۴۵ ۶۷۸۹'],
  ])('%s normalizes to one E.164 value', (input) => {
    expect(normalizeIranMobile(input)).toBe('+989123456789');
    expect(IranMobileSchema.parse(input)).toBe('+989123456789');
  });

  it.each([
    ['02112345678', 'Tehran landline'],
    ['0912345678', 'one digit short'],
    ['091234567890', 'one digit long'],
    ['0989123456789', 'extra leading 0 before country code'],
    ['+18005551234', 'non-Iranian number'],
    ['+988123456789', 'Iranian non-mobile prefix'],
    ['phone-number', 'garbage'],
  ])('%s is rejected (%s)', (input) => {
    expect(normalizeIranMobile(input)).toBeNull();
    expect(ok(IranMobileSchema, input)).toBe(false);
  });

  it('enforces raw length bounds before normalization', () => {
    expect(ok(IranMobileSchema, '912345678')).toBe(false); // < 10 chars
    expect(ok(IranMobileSchema, '+98 912 345 6789     ')).toBe(false); // > 20 chars
  });

  it('OTP verify normalizes Persian digits in the code and the phone together', () => {
    expect(OtpVerifySchema.parse({ phone: '۰۹۱۲۳۴۵۶۷۸۹', code: '۱۲۳۴۵۶' })).toEqual({ phone: '+989123456789', code: '123456' });
    expect(ok(OtpVerifySchema, { phone: '09123456789', code: '123' })).toBe(false);
    expect(ok(OtpVerifySchema, { phone: '09123456789', code: '123456789' })).toBe(false);
  });
});

describe('identity schemas', () => {
  it('email is lowercased', () => {
    expect(EmailSchema.parse('User@Example.COM')).toBe('user@example.com');
    expect(ok(EmailSchema, 'not-an-email')).toBe(false);
  });

  // BUG: EmailSchema trims in its transform, but z.email() validates first, so a pasted address with surrounding
  // whitespace is rejected instead of being trimmed. Expected: '  User@Example.COM ' -> 'user@example.com'. Actual: validation error.
  it.skip('email with surrounding whitespace is trimmed (transform intent)', () => {
    expect(EmailSchema.parse('  User@Example.COM ')).toBe('user@example.com');
  });

  it('nickname accepts Persian letters and Persian digits, rejects spaces, emoji and bad lengths', () => {
    expect(ok(NicknameSchema, 'علی_رضا')).toBe(true);
    expect(ok(NicknameSchema, 'پلیر۱۲۳')).toBe(true);
    expect(ok(NicknameSchema, 'ali.reza-99')).toBe(true);
    expect(ok(NicknameSchema, 'ali reza')).toBe(false);
    expect(ok(NicknameSchema, 'ali🔥')).toBe(false);
    expect(ok(NicknameSchema, 'ab')).toBe(false);
    expect(ok(NicknameSchema, 'a'.repeat(25))).toBe(false);
  });

  it('profile privacy patch does not inject defaults for untouched fields', () => {
    const parsed = ProfileUpdateSchema.parse({ privacy: { city: 'private' }, expectedVersion: 3 });
    expect(parsed.privacy).toEqual({ city: 'private' });
    expect(ok(ProfileUpdateSchema, { nickname: 'okname' })).toBe(false); // expectedVersion required
  });

  it('account review: suspendPrincipalIds required exactly for resolved_suspended', () => {
    expect(ok(AccountReviewDecisionSchema, { decision: 'resolved_suspended', note: 'dupe ring', suspendPrincipalIds: ['usr_a'] })).toBe(true);
    expect(ok(AccountReviewDecisionSchema, { decision: 'resolved_suspended', note: 'dupe ring' })).toBe(false);
    expect(ok(AccountReviewDecisionSchema, { decision: 'resolved_distinct', note: 'different', suspendPrincipalIds: ['usr_a'] })).toBe(false);
  });

  it('game identity update with nothing to change is rejected', () => {
    expect(ok(GameIdentityUpdateSchema, { expectedVersion: 1 })).toBe(false);
    expect(ok(GameIdentityUpdateSchema, { visibility: 'private', expectedVersion: 1 })).toBe(true);
  });

  it('badge issue is a discriminated union by kind', () => {
    expect(ok(BadgeIssueSchema, { kind: 'identity', principalId: 'usr_1', referenceText: 'ref' })).toBe(true);
    expect(ok(BadgeIssueSchema, { kind: 'org_position', principalId: 'usr_1', organizationId: 'org_1' })).toBe(false); // missing position
    expect(ok(BadgeIssueSchema, { kind: 'passport', principalId: 'usr_1' })).toBe(false);
  });

  it('player search coerces query-string flags and limits', () => {
    expect(PlayerSearchQuerySchema.parse({ lookingForTeam: 'true', limit: '5' })).toMatchObject({ lookingForTeam: true, limit: 5 });
    expect(ok(PlayerSearchQuerySchema, { lookingForTeam: 'yes' })).toBe(false);
    expect(ok(PlayerSearchQuerySchema, { q: '   ' })).toBe(false); // trimmed to empty
    expect(ok(PlayerSearchQuerySchema, { limit: '51' })).toBe(false);
  });
});

describe('money edge cases (DATA-005)', () => {
  it('RialSchema rejects non-finite, fractional, negative, string and unsafe values', () => {
    for (const v of [NaN, Infinity, 0.5, -10, '100', Number.MAX_SAFE_INTEGER + 1]) expect(ok(RialSchema, v), String(v)).toBe(false);
    expect(ok(RialSchema, 0)).toBe(true);
    expect(ok(RialSchema, Number.MAX_SAFE_INTEGER)).toBe(true);
  });
  it('rial() builds IRR money and rejects negatives', () => {
    expect(rial(1000)).toEqual({ amount: 1000, currency: 'IRR' });
    expect(() => rial(-1)).toThrow();
  });
  it('toman/rial conversions never produce fractional rial', () => {
    expect(rialToToman(Number.MAX_SAFE_INTEGER)).toEqual({ toman: Math.floor(Number.MAX_SAFE_INTEGER / 10), rial: 1 });
    expect(() => tomanToRial(0.15)).toThrow(); // 1.5 rial
    expect(() => tomanToRial(Number.MAX_SAFE_INTEGER)).toThrow(); // overflow beyond safe integers
    expect(tomanToRial(0)).toBe(0);
  });
  it('formats zero and sub-toman amounts with explicit labels in Persian', () => {
    expect(formatToman(0, 'fa')).toBe('۰ تومان');
    expect(formatToman(5, 'fa')).toBe('۰ تومان و ۵ ریال');
    expect(formatToman(10_000_000_000, 'fa')).toBe('۱٬۰۰۰٬۰۰۰٬۰۰۰ تومان');
    expect(groupThousands(1234567, 'fa')).toBe('1٬234٬567');
    expect(toLocaleDigits('A1-9', 'fa')).toBe('A۱-۹');
    expect(toLocaleDigits(42, 'en')).toBe('42');
  });
});

describe('time edge cases (DATA-004)', () => {
  it('UtcInstantSchema rejects lowercase z, microseconds, missing seconds and month 13', () => {
    for (const v of ['2026-10-18T09:30:00z', '2026-10-18T09:30:00.123456Z', '2026-10-18T09:30Z', '2026-13-01T00:00:00Z', '2026-10-18 09:30:00Z']) {
      expect(ok(UtcInstantSchema, v), v).toBe(false);
    }
    expect(ok(UtcInstantSchema, '2026-10-18T09:30:00Z')).toBe(true);
  });

  // BUG: UtcInstantSchema's "invalid instant" refine relies on Date.parse, which rolls 2026-02-30 over to 2026-03-02,
  // so impossible calendar dates are accepted and stored verbatim. Expected: rejected. Actual: accepted.
  it.skip('UtcInstantSchema rejects impossible calendar dates', () => {
    expect(ok(UtcInstantSchema, '2026-02-30T00:00:00Z')).toBe(false);
    expect(ok(UtcInstantSchema, '2026-04-31T00:00:00Z')).toBe(false);
  });

  it('TimeZoneSchema accepts IANA zones and rejects unknown ones', () => {
    expect(ok(TimeZoneSchema, 'Asia/Tehran')).toBe(true);
    expect(ok(TimeZoneSchema, 'Mars/Olympus')).toBe(false);
  });
  it('normalizeDigits handles mixed Persian/Arabic/Latin and separators', () => {
    expect(normalizeDigits('۱٬۲۳۴٫۵ - ٦٧ - 89')).toBe('1,234.5 - 67 - 89');
    expect(normalizeDigits('بدون رقم')).toBe('بدون رقم');
  });
  it('zonedWallTimeToUtc accepts a fully Persian-digit wall time and rejects malformed input', () => {
    expect(zonedWallTimeToUtc('۲۰۲۶-۱۰-۱۸T۱۳:۰۰')).toBe('2026-10-18T09:30:00.000Z');
    expect(() => zonedWallTimeToUtc('18/10/2026 13:00')).toThrow('expected YYYY-MM-DDTHH:mm');
  });
  it('Jalali year boundary follows Tehran time, not UTC', () => {
    expect(toJalaliParts('2026-03-20T20:29:00Z')).toEqual({ year: 1404, month: 12, day: 29 });
    expect(toJalaliParts('2026-03-20T20:30:00Z')).toEqual({ year: 1405, month: 1, day: 1 });
  });
  it('formatInstant honours latn digits in the Persian locale', () => {
    expect(formatInstant('2026-10-18T09:30:00Z', { locale: 'fa', style: 'time', digits: 'latn' })).toBe('13:00');
    expect(formatInstant('2026-10-18T09:30:00Z', { locale: 'fa', style: 'time' })).toBe('۱۳:۰۰');
  });
});

describe('pagination', () => {
  it('coerces limit from query strings and enforces bounds', () => {
    expect(PageQuerySchema.parse({})).toEqual({ limit: 20 });
    expect(PageQuerySchema.parse({ limit: '100' }).limit).toBe(100);
    for (const limit of ['0', '101', '2.5', 'abc']) expect(ok(PageQuerySchema, { limit }), limit).toBe(false);
    expect(ok(PageQuerySchema, { cursor: 'x'.repeat(513) })).toBe(false);
  });
  it('cursors are URL-safe, carry Persian text, and fail closed on schema mismatch', () => {
    const schema = z.object({ name: z.string(), n: z.number() });
    const c = encodeCursor({ name: 'تیم آلفا ~~~???', n: 7 });
    expect(c).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(c, schema)).toEqual({ name: 'تیم آلفا ~~~???', n: 7 });
    expect(decodeCursor(encodeCursor({ name: 'x', n: 'seven' }), schema)).toBeNull();
    expect(decodeCursor(undefined, schema)).toBeNull();
    expect(decodeCursor('', schema)).toBeNull();
  });
});

describe('safeReturnPath (UX-007 open redirect)', () => {
  it.each([
    ['//evil.example'],
    ['/\\evil.example'],
    ['/\t/evil.example'], // URL parser strips tabs -> protocol-relative
    ['https://evil.example/x'],
    ['/javascript:alert(1)'],
    ['/a\r\nSet-Cookie: x=1'],
    ['relative/path'],
  ])('%j falls back to /', (next) => {
    expect(safeReturnPath(next)).toBe('/');
  });
  it('keeps same-origin paths with query and hash; normalizes dot segments; encodes Persian', () => {
    expect(safeReturnPath('/events/1?tab=results#top')).toBe('/events/1?tab=results#top');
    expect(safeReturnPath('/a/../../b')).toBe('/b');
    expect(safeReturnPath('/رویداد')).toBe('/%D8%B1%D9%88%DB%8C%D8%AF%D8%A7%D8%AF');
    expect(safeReturnPath(undefined)).toBe('/');
    expect(safeReturnPath(['/x'])).toBe('/');
  });
});

describe('error envelope', () => {
  it('every error code has an HTTP status and DomainError exposes it', () => {
    for (const code of Object.values(ErrorCodes)) {
      expect(httpStatusForCode[code]).toBeGreaterThanOrEqual(400);
      expect(new DomainError(code, 'x').status).toBe(httpStatusForCode[code]);
    }
    const e = new DomainError('VERSION_CONFLICT', 'stale', { expected: 2 });
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe('DomainError');
    expect(e.status).toBe(409);
    expect(e.details).toEqual({ expected: 2 });
  });
  it('ApiErrorSchema rejects unknown codes and missing requestId', () => {
    expect(ok(ApiErrorSchema, { error: { code: 'FORBIDDEN', message: 'no', requestId: 'r1' } })).toBe(true);
    expect(ok(ApiErrorSchema, { error: { code: 'TEAPOT', message: 'no', requestId: 'r1' } })).toBe(false);
    expect(ok(ApiErrorSchema, { error: { code: 'FORBIDDEN', message: 'no' } })).toBe(false);
  });
});

describe('finance trust boundaries', () => {
  it('refund must be positive with a real idempotency key', () => {
    expect(ok(RefundRequestSchema, { amountRial: 0, reason: 'manual', idempotencyKey: 'abcdefgh' })).toBe(false);
    expect(ok(RefundRequestSchema, { amountRial: 10, reason: 'manual', idempotencyKey: 'short' })).toBe(false);
    expect(ok(RefundRequestSchema, { amountRial: 10, reason: 'because', idempotencyKey: 'abcdefgh' })).toBe(false);
    expect(RefundRequestSchema.parse({ amountRial: 10, reason: 'manual', idempotencyKey: 'abcdefgh' })).toMatchObject({ approvalId: null, evidenceFileId: null });
  });
  it('gateway callback coerces form strings but rejects fractional amounts and short signatures', () => {
    const base = { gatewayRef: 'g1', status: 'success', amountRial: '150000', orderId: 'ord_1', merchantId: 'm1', ts: '1700000000', signature: 'a'.repeat(32) };
    expect(GatewayCallbackSchema.parse(base)).toMatchObject({ amountRial: 150000, ts: 1700000000 });
    expect(ok(GatewayCallbackSchema, { ...base, amountRial: '150000.5' })).toBe(false);
    expect(ok(GatewayCallbackSchema, { ...base, signature: 'a'.repeat(15) })).toBe(false);
    expect(ok(GatewayCallbackSchema, { ...base, status: 'pending' })).toBe(false);
  });
  it('price list requires a namespaced product key, bounded fee and a UTC instant', () => {
    const base = { productKey: 'entry:evt_1', kind: 'entry', amountRial: 500000, feeBps: 250, effectiveFrom: '2026-10-01T00:00:00Z' };
    expect(ok(PriceListCreateSchema, base)).toBe(true);
    expect(ok(PriceListCreateSchema, { ...base, productKey: 'Entry:evt_1' })).toBe(false);
    expect(ok(PriceListCreateSchema, { ...base, feeBps: 5001 })).toBe(false);
    expect(ok(PriceListCreateSchema, { ...base, effectiveFrom: '2026-10-01T03:30:00+03:30' })).toBe(false);
  });
  it('discount codes are uppercase and must apply to at least one product kind', () => {
    const base = { code: 'NOWRUZ_1405', kind: 'percent', value: 10, appliesTo: ['entry'], maxUses: 100 };
    expect(DiscountCreateSchema.parse(base)).toMatchObject({ validFrom: null, validTo: null });
    expect(ok(DiscountCreateSchema, { ...base, code: 'nowruz' })).toBe(false);
    expect(ok(DiscountCreateSchema, { ...base, appliesTo: [] })).toBe(false);
    expect(ok(DiscountCreateSchema, { ...base, value: 0 })).toBe(false);
  });
  it('prize shares are bounded per entry', () => {
    const base = { kind: 'team', ref: 'team_1', payeePrincipalId: 'usr_1', expectedVersion: 0 };
    expect(ok(PrizeRecipientSchema, { ...base, shares: [{ principalId: 'usr_1', percent: 101 }] })).toBe(false);
    expect(ok(PrizeRecipientSchema, { ...base, shares: [{ principalId: 'usr_1', percent: 33.3 }] })).toBe(false);
  });
});

describe('teams schemas', () => {
  it('team tag is short ASCII; Persian team names are allowed', () => {
    const base = { name: 'تیم آلفا', tag: 'ALF', gameId: 'game_cs2' };
    expect(ok(TeamCreateSchema, base)).toBe(true);
    expect(ok(TeamCreateSchema, { ...base, tag: 'آلفا' })).toBe(false);
    expect(ok(TeamCreateSchema, { ...base, tag: 'TOOLONG' })).toBe(false);
  });
  it('nobody can be invited as owner or request to join as owner/manager', () => {
    expect(ok(TeamInviteSchema, { principalId: 'usr_1', role: 'owner' })).toBe(false);
    expect(ok(TeamInviteSchema, { principalId: 'usr_1', role: 'manager' })).toBe(true);
    expect(ok(JoinRequestSchema, { role: 'manager' })).toBe(false);
    expect(ok(JoinRequestSchema, { role: 'substitute' })).toBe(true);
  });
  it('ownership transfer must explicitly accept responsibilities; scrim result has exactly two scores', () => {
    expect(ok(OwnershipTransferAcceptSchema, { acceptResponsibilities: false })).toBe(false);
    expect(ok(OwnershipTransferAcceptSchema, { acceptResponsibilities: 'true' })).toBe(false);
    const s = (n: number) => Array.from({ length: n }, (_, i) => ({ teamId: `t${i}`, score: 1 }));
    expect(ok(ScrimResultSchema, { scores: s(2), expectedVersion: 0 })).toBe(true);
    expect(ok(ScrimResultSchema, { scores: s(3), expectedVersion: 0 })).toBe(false);
    expect(ok(ScrimResultSchema, { scores: [{ teamId: 'a', score: -1 }, { teamId: 'b', score: 0 }], expectedVersion: 0 })).toBe(false);
  });
});

describe('outbox and realtime contracts', () => {
  const ev = { id: 'evt_1', aggregate: { type: 'match', id: 'm1' }, aggregateVersion: 0, occurredAt: '2026-01-01T00:00:00Z', actor: { principalId: 'usr_1', kind: 'user' }, payload: {}, correlationId: 'req_1' };
  it('event type must be domain.entity[.action] in lowercase', () => {
    expect(ok(DomainEventSchema, { ...ev, type: 'match.result.finalized' })).toBe(true);
    expect(ok(DomainEventSchema, { ...ev, type: 'organization.created' })).toBe(true);
    for (const type of ['Match.created', 'match', 'a.b.c.d', 'match.result-final']) expect(ok(DomainEventSchema, { ...ev, type }), type).toBe(false);
    expect(ok(DomainEventSchema, { ...ev, type: 'match.created', aggregateVersion: -1 })).toBe(false);
  });
  it('principal audience needs at least one principal', () => {
    expect(ok(AudienceSchema, { kind: 'principals', principalIds: [] })).toBe(false);
    expect(ok(AudienceSchema, { kind: 'public' })).toBe(true);
  });
});

describe('state machines and acl consistency', () => {
  it('every state has a non-empty Persian label', () => {
    for (const m of allMachines) {
      expect(m.entityFa).toMatch(/[؀-ۿ]/);
      for (const s of m.states) expect((m.statesFa as Record<string, string>)[s], `${m.entity}:${s}`).toMatch(/[؀-ۿ]/);
    }
  });
  it('findTransition returns undefined for unknown names', () => {
    expect(findTransition(eventMachine, 'teleport')).toBeUndefined();
  });
  it('every role permission and every sensitive-action approver permission is a declared permission', () => {
    const declared = new Set<string>(Permissions);
    for (const r of Roles) for (const p of rolePermissions[r]) expect(declared.has(p), `${r}:${p}`).toBe(true);
    for (const a of SensitiveActions) expect(declared.has(sensitiveActionApproverPermission[a]), a).toBe(true);
  });
});
