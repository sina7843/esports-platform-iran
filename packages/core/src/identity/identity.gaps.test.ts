import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testContainer, rid } from '../test/harness.js';
import { seedIds } from '../db/seed.js';
import { AuthService, assertMfaForRole, seedIdentityDomain, base32Decode, base32Encode, hashPassword, hotp, safeEqual, seal, setPreviousSecrets, totpAt, totpMatchStep, unseal, verifyPassword, type AuthCtx } from './auth.js';
import { hashToken } from './sessions.js';

/** Coverage gaps: sessions store, crypto primitives, OTP shadowing/limits, lockout edges, TOTP lifecycle. */
let t: Awaited<ReturnType<typeof testContainer>>;
let auth: AuthService;
const sms: Array<{ to: string; text: string }> = [];
const mails: Array<{ to: string; text: string }> = [];
let smsMode: 'ok' | 'failed' = 'ok';
const ctx = (ip: string | null = null): AuthCtx => ({ ip, requestId: rid(), userAgent: 'vitest' });
const codeOf = (text: string) => /\d{6}/.exec(text)![0];
const lastSms = (to: string) => codeOf([...sms].reverse().find((m) => m.to === to)!.text);
const lastMail = (to: string) => codeOf([...mails].reverse().find((m) => m.to === to)!.text);
let seq = 0;
const freshPhone = () => `+98913${String(5000000 + ++seq)}`;
const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code ?? String(e));
async function login(phone = freshPhone()) {
  await auth.requestLoginOtp(phone, ctx());
  return { phone, ...(await auth.verifyLoginOtp(phone, lastSms(phone), ctx())) };
}

beforeAll(async () => {
  t = await testContainer({ seed: true });
  await seedIdentityDomain(t.c);
  const base = { name: 'gap-double', mode: 'development_double' as const, capabilities: [] as string[], health: async () => ({}) as never };
  t.adapters.sms = {
    ...base,
    async send(i) {
      if (smsMode === 'failed') return { status: 'failed', providerRef: null };
      sms.push(i);
      return { status: 'sent', providerRef: 'x' };
    },
  };
  t.adapters.email = {
    ...base,
    async send(i) {
      mails.push(i);
      return { status: 'sent', providerRef: 'x' };
    },
  };
  auth = new AuthService(t);
});
afterAll(async () => {
  setPreviousSecrets([]);
  await t.drop();
});
beforeEach(() => {
  smsMode = 'ok';
  t.config.AUTH_OTP_RESEND_SECONDS = 0;
  t.config.AUTH_OTP_PHONE_HOURLY = 50;
  t.config.AUTH_OTP_IP_HOURLY = 500;
  t.config.mfaEnforced = false;
});

describe('Sessions store (ACL-002)', () => {
  it('stores only the sha256 of the token and resolves it', async () => {
    const { token, session } = await t.sessions.create(seedIds.player);
    const stored = (await t.c.sessions.findOne({ _id: session._id }))!;
    expect(stored.tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(stored)).not.toContain(token);
    expect((await t.sessions.resolve(token))?.principal._id).toBe(seedIds.player);
  });

  it('rejects empty, oversized, unknown, expired and revoked tokens', async () => {
    expect(await t.sessions.resolve('')).toBeNull();
    expect(await t.sessions.resolve('x'.repeat(257))).toBeNull();
    expect(await t.sessions.resolve('not-a-real-token')).toBeNull();
    const exp = await t.sessions.create(seedIds.player);
    await t.c.sessions.updateOne({ _id: exp.session._id }, { $set: { expiresAt: new Date(Date.now() - 1).toISOString() } });
    expect(await t.sessions.resolve(exp.token)).toBeNull();
    expect(await t.sessions.isStillValid(exp.session._id)).toBe(false);
    const rev = await t.sessions.create(seedIds.player);
    expect(await t.sessions.revoke(rev.session._id, 'test')).toBe(true);
    expect(await t.sessions.revoke(rev.session._id, 'again')).toBe(false); // idempotent, first reason kept
    expect((await t.c.sessions.findOne({ _id: rev.session._id }))!.revokedReason).toBe('test');
    expect(await t.sessions.resolve(rev.token)).toBeNull();
    expect(await t.sessions.isStillValid(rev.session._id)).toBe(false);
    expect(await t.sessions.isStillValid('ses_missing')).toBe(false);
  });

  it('a live token stops resolving once the principal is suspended', async () => {
    const u = await login();
    expect(await t.sessions.resolve(u.token)).not.toBeNull();
    await t.c.principals.updateOne({ _id: u.principalId }, { $set: { status: 'suspended' } });
    expect(await t.sessions.resolve(u.token)).toBeNull();
    await t.c.principals.updateOne({ _id: u.principalId }, { $set: { status: 'active' } });
  });

  it('touches lastSeenAt only when older than a minute', async () => {
    const { token, session } = await t.sessions.create(seedIds.player);
    await t.sessions.resolve(token);
    expect((await t.c.sessions.findOne({ _id: session._id }))!.lastSeenAt).toBe(session.lastSeenAt);
    const old = new Date(Date.now() - 5 * 60_000).toISOString();
    await t.c.sessions.updateOne({ _id: session._id }, { $set: { lastSeenAt: old } });
    await t.sessions.resolve(token);
    expect((await t.c.sessions.findOne({ _id: session._id }))!.lastSeenAt > old).toBe(true);
  });

  it('stamp does not revive or mark a revoked session; list omits revoked and expired', async () => {
    const pid = (await login()).principalId;
    const a = await t.sessions.create(pid);
    const b = await t.sessions.create(pid);
    await t.sessions.revoke(b.session._id, 'x');
    await t.sessions.stamp(b.session._id, { mfa: true, reauth: true });
    const bDoc = (await t.c.sessions.findOne({ _id: b.session._id }))!;
    expect(bDoc.mfaVerifiedAt).toBeNull();
    expect(bDoc.reauthAt).toBeNull();
    const ids = (await t.sessions.listForPrincipal(pid)).map((s) => s._id);
    expect(ids).toContain(a.session._id);
    expect(ids).not.toContain(b.session._id);
  });

  it('revokeAllForPrincipal spares the excepted session and never touches other principals', async () => {
    const u = await login();
    const v = await login();
    await t.sessions.create(u.principalId);
    const n = await t.sessions.revokeAllForPrincipal(u.principalId, 'test', u.session._id);
    expect(n).toBe(1);
    expect(await t.sessions.resolve(u.token)).not.toBeNull();
    expect(await t.sessions.resolve(v.token)).not.toBeNull();
  });
});

describe('credential primitives', () => {
  it('verifyPassword rejects a null hash even for the dummy all-zero input and accepts only the right password', () => {
    expect(verifyPassword('anything', null)).toBe(false);
    const h = hashPassword('رمز عبور فارسی ۱۲۳');
    expect(verifyPassword('رمز عبور فارسی ۱۲۳', h)).toBe(true);
    expect(verifyPassword('رمز عبور فارسی 123', h)).toBe(false); // Persian vs Latin digits are distinct secrets
    expect(hashPassword('same')).not.toBe(hashPassword('same')); // salted
  });

  it('TOTP accepts exactly a ±1 step window and reports the matched step', () => {
    const secret = Buffer.from('12345678901234567890');
    const now = 1_700_000_000_000;
    const step = Math.floor(now / 30_000);
    expect(totpMatchStep(secret, hotp(secret, step), now)).toBe(step);
    expect(totpMatchStep(secret, hotp(secret, step - 1), now)).toBe(step - 1);
    expect(totpMatchStep(secret, hotp(secret, step + 1), now)).toBe(step + 1);
    expect(totpMatchStep(secret, hotp(secret, step + 2), now)).toBeNull();
    expect(totpMatchStep(secret, hotp(secret, step - 2), now)).toBeNull();
    expect(totpMatchStep(secret, '', now)).toBeNull();
  });

  it('base32 round-trips, tolerates lowercase/padding and rejects foreign characters', () => {
    const buf = Buffer.from('hello totp secret!!');
    const enc = base32Encode(buf);
    expect(base32Decode(enc).equals(buf)).toBe(true);
    expect(base32Decode(enc.toLowerCase() + '===').equals(buf)).toBe(true);
    expect(() => base32Decode('ABC1')).toThrow(/invalid base32/);
  });

  it('safeEqual handles different lengths without throwing', () => {
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(safeEqual('abc', 'abc')).toBe(true);
  });

  it('seal is authenticated: tampering or a wrong key fails; previous secrets open old boxes during rotation', () => {
    const boxed = seal('secret-one-0123456789-abcdefghij', 'TOTPSECRET');
    expect(unseal('secret-one-0123456789-abcdefghij', boxed)).toBe('TOTPSECRET');
    const [iv, tag, ct] = boxed.split('.');
    const flipped = Buffer.from(ct!, 'base64url');
    flipped[0] = flipped[0]! ^ 1;
    expect(() => unseal('secret-one-0123456789-abcdefghij', [iv, tag, flipped.toString('base64url')].join('.'))).toThrow();
    expect(() => unseal('secret-two-0123456789-abcdefghij', boxed)).toThrow();
    setPreviousSecrets(['secret-one-0123456789-abcdefghij']);
    try {
      expect(unseal('secret-two-0123456789-abcdefghij', boxed)).toBe('TOTPSECRET');
    } finally {
      setPreviousSecrets([]);
    }
  });
});

describe('OTP challenges: shadowing, scoping and limits (SEC-002)', () => {
  it('a newer challenge whose delivery failed does not shadow the older live code', async () => {
    const p = freshPhone();
    await auth.requestLoginOtp(p, ctx());
    const good = lastSms(p);
    smsMode = 'failed';
    expect(await code(auth.requestLoginOtp(p, ctx()))).toBe('PROVIDER_UNAVAILABLE');
    smsMode = 'ok';
    expect((await auth.verifyLoginOtp(p, good, ctx())).isNewAccount).toBe(true);
  });

  it('only the newest delivered challenge is valid: an older code dies once a new one is sent', async () => {
    const p = freshPhone();
    await auth.requestLoginOtp(p, ctx());
    const first = lastSms(p);
    await auth.requestLoginOtp(p, ctx());
    const second = lastSms(p);
    if (first !== second) expect(await code(auth.verifyLoginOtp(p, first, ctx()))).toBe('OTP_INVALID');
    expect(await code(auth.verifyLoginOtp(p, second, ctx()))).toBe('ok');
  });

  it('a login code cannot be used for re-verification (purpose isolation)', async () => {
    const u = await login();
    await t.c.sessions.updateOne({ _id: u.session._id }, { $set: { reauthAt: null } });
    await auth.requestLoginOtp(u.phone, ctx());
    const loginCode = lastSms(u.phone);
    expect(await code(auth.verifyReauthOtp(u.principalId, u.session._id, loginCode, ctx()))).toBe('OTP_INVALID');
    expect(await code(auth.requireRecentReauth(u.session._id))).toBe('PRECONDITION_FAILED');
  });

  it('resend cooldown is per purpose but the hourly cap counts every purpose for the same target', async () => {
    const u = await login();
    t.config.AUTH_OTP_RESEND_SECONDS = 60;
    expect(await code(auth.requestReauthOtp(u.principalId, ctx()))).toBe('ok'); // login cooldown does not block reauth
    expect(await code(auth.requestReauthOtp(u.principalId, ctx()))).toBe('RATE_LIMITED');
    const err = await auth.requestReauthOtp(u.principalId, ctx()).catch((e: { details?: { retryAfterSeconds?: number } }) => e);
    expect((err as { details?: { retryAfterSeconds?: number } }).details?.retryAfterSeconds).toBeGreaterThan(0);
    t.config.AUTH_OTP_RESEND_SECONDS = 0;
    t.config.AUTH_OTP_PHONE_HOURLY = 3; // 1 login + 1 reauth already issued
    await auth.requestLoginOtp(u.phone, ctx());
    expect(await code(auth.requestReauthOtp(u.principalId, ctx()))).toBe('RATE_LIMITED');
  });

  it('failed deliveries still count toward the hourly cap (no free retries for an attacker)', async () => {
    t.config.AUTH_OTP_PHONE_HOURLY = 2;
    const p = freshPhone();
    smsMode = 'failed';
    await code(auth.requestLoginOtp(p, ctx()));
    await code(auth.requestLoginOtp(p, ctx()));
    smsMode = 'ok';
    expect(await code(auth.requestLoginOtp(p, ctx()))).toBe('RATE_LIMITED');
  });

  it('parallel requests cannot slip past the cooldown or the hourly limits', async () => {
    const burst = async (n: number, phone: () => string, ip: string | null) => (await Promise.all(Array.from({ length: n }, () => code(auth.requestLoginOtp(phone(), ctx(ip)))))).filter((r) => r === 'ok').length;
    t.config.AUTH_OTP_PHONE_HOURLY = 3;
    const p = freshPhone();
    expect(await burst(10, () => p, null)).toBe(3);
    t.config.AUTH_OTP_IP_HOURLY = 4;
    expect(await burst(10, freshPhone, '10.77.0.1')).toBe(4);
    t.config.AUTH_OTP_RESEND_SECONDS = 60;
    const q = freshPhone();
    expect(await burst(6, () => q, null)).toBe(1);
  });

  it('a requester without an IP is not subject to the per-IP limit but still to the per-target one', async () => {
    t.config.AUTH_OTP_IP_HOURLY = 1;
    expect(await code(auth.requestLoginOtp(freshPhone(), ctx(null)))).toBe('ok');
    expect(await code(auth.requestLoginOtp(freshPhone(), ctx(null)))).toBe('ok');
  });

  it('a suspended account cannot log in by OTP even with a valid code', async () => {
    const u = await login();
    await t.c.principals.updateOne({ _id: u.principalId }, { $set: { status: 'suspended' } });
    await auth.requestLoginOtp(u.phone, ctx());
    expect(await code(auth.verifyLoginOtp(u.phone, lastSms(u.phone), ctx()))).toBe('FORBIDDEN');
    await t.c.principals.updateOne({ _id: u.principalId }, { $set: { status: 'active' } });
  });
});

describe('e-mail login, lockout and recovery edges', () => {
  async function withEmail(email: string, pw: string) {
    const u = await login();
    await auth.startEmail(u.principalId, u.session._id, email, pw, ctx());
    await auth.verifyEmail(u.principalId, u.session._id, lastMail(email), ctx());
    return u;
  }

  it('failures below the threshold reset after a successful login', async () => {
    const pw = 'gap test password 1';
    const u = await withEmail('gap-reset@example.ir', pw);
    for (let i = 0; i < t.config.AUTH_LOGIN_MAX_FAILURES - 1; i++) await code(auth.loginWithEmail('gap-reset@example.ir', 'bad pass', undefined, ctx()));
    expect((await t.c.credentials.findOne({ _id: u.principalId }))!.failedLogins).toBe(t.config.AUTH_LOGIN_MAX_FAILURES - 1);
    await auth.loginWithEmail('gap-reset@example.ir', pw, undefined, ctx());
    expect((await t.c.credentials.findOne({ _id: u.principalId }))!.failedLogins).toBe(0);
  });

  it('lockout is audited as denied and a locked account does not accumulate more failures', async () => {
    const u = await withEmail('gap-lock@example.ir', 'gap test password 2');
    for (let i = 0; i < t.config.AUTH_LOGIN_MAX_FAILURES; i++) await code(auth.loginWithEmail('gap-lock@example.ir', 'bad pass', undefined, ctx()));
    const locked = (await t.c.credentials.findOne({ _id: u.principalId }))!;
    expect(locked.lockedUntil! > new Date().toISOString()).toBe(true);
    expect(await t.c.audit.countDocuments({ action: 'auth.lockout', 'target.id': u.principalId, outcome: 'denied' })).toBe(1);
    await code(auth.loginWithEmail('gap-lock@example.ir', 'bad pass', undefined, ctx()));
    expect((await t.c.credentials.findOne({ _id: u.principalId }))!.lockedUntil).toBe(locked.lockedUntil);
  });

  it('recovery clears a lockout and the recovery code is single use', async () => {
    const pw = 'gap test password 3';
    await withEmail('gap-rec@example.ir', pw);
    for (let i = 0; i < t.config.AUTH_LOGIN_MAX_FAILURES; i++) await code(auth.loginWithEmail('gap-rec@example.ir', 'bad pass', undefined, ctx()));
    expect(await code(auth.loginWithEmail('gap-rec@example.ir', pw, undefined, ctx()))).toBe('UNAUTHENTICATED');
    await auth.requestRecovery('gap-rec@example.ir', ctx());
    const c = lastMail('gap-rec@example.ir');
    await auth.verifyRecovery('gap-rec@example.ir', c, ctx());
    expect(await code(auth.verifyRecovery('gap-rec@example.ir', c, ctx()))).toBe('OTP_INVALID');
    expect(await code(auth.loginWithEmail('gap-rec@example.ir', pw, undefined, ctx()))).toBe('ok');
  });

  it('an account with TOTP needs the second factor for e-mail login and marks the session MFA-verified', async () => {
    const pw = 'gap test password 4';
    const u = await withEmail('gap-mfa@example.ir', pw);
    const s = await auth.totpSetup(u.principalId, 'x', ctx());
    await auth.totpConfirm(u.principalId, u.session._id, totpAt(base32Decode(s.secret)), ctx());
    expect(await code(auth.loginWithEmail('gap-mfa@example.ir', pw, undefined, ctx()))).toBe('MFA_REQUIRED');
    expect(await code(auth.loginWithEmail('gap-mfa@example.ir', pw, '000000', ctx()))).toBe('UNAUTHENTICATED');
    const r = await auth.loginWithEmail('gap-mfa@example.ir', pw, s.recoveryCodes[1]!.toUpperCase(), ctx()); // recovery codes are case-insensitive
    expect(r.session.mfaVerifiedAt).toBeTruthy();
  });

  it('wrong passwords lock password login only: the signed-in owner can still step up', async () => {
    const pw = 'gap test password 7';
    const u = await withEmail('gap-split@example.ir', pw);
    const s = await auth.totpSetup(u.principalId, 'x', ctx());
    await auth.totpConfirm(u.principalId, u.session._id, totpAt(base32Decode(s.secret)), ctx());
    for (let i = 0; i < t.config.AUTH_LOGIN_MAX_FAILURES; i++) await code(auth.loginWithEmail('gap-split@example.ir', 'bad pass', undefined, ctx()));
    expect(await code(auth.loginWithEmail('gap-split@example.ir', pw, s.recoveryCodes[0]!, ctx()))).toBe('UNAUTHENTICATED');
    expect(await code(auth.stepUp(u.principalId, u.session._id, s.recoveryCodes[1]!, ctx()))).toBe('ok');
    // guessing the second factor still locks the second factor, on every path
    for (let i = 0; i < t.config.AUTH_LOGIN_MAX_FAILURES; i++) expect(await code(auth.stepUp(u.principalId, u.session._id, 'not-a-code', ctx()))).toBe('OTP_INVALID');
    expect(await code(auth.stepUp(u.principalId, u.session._id, s.recoveryCodes[2]!, ctx()))).toBe('RATE_LIMITED');
    await auth.requestLoginOtp(u.phone, ctx());
    expect(await code(auth.verifyLoginOtp(u.phone, lastSms(u.phone), ctx(), s.recoveryCodes[2]!))).toBe('RATE_LIMITED');
  });

  it('phone login and e-mail recovery ask an account with TOTP for it; the same code works for the retry', async () => {
    const u = await withEmail('gap-otp-mfa@example.ir', 'gap test password 8');
    const s = await auth.totpSetup(u.principalId, 'x', ctx());
    await auth.totpConfirm(u.principalId, u.session._id, totpAt(base32Decode(s.secret)), ctx());

    await auth.requestLoginOtp(u.phone, ctx());
    const c = lastSms(u.phone);
    const wrong = c === '000000' ? '000001' : '000000';
    expect(await code(auth.verifyLoginOtp(u.phone, wrong, ctx()))).toBe('OTP_INVALID'); // no hint about TOTP without the right code
    expect(await code(auth.verifyLoginOtp(u.phone, c, ctx()))).toBe('MFA_REQUIRED');
    expect(await code(auth.verifyLoginOtp(u.phone, c, ctx(), 'not-a-code'))).toBe('OTP_INVALID');
    expect((await auth.verifyLoginOtp(u.phone, c, ctx(), s.recoveryCodes[0]!)).session.mfaVerifiedAt).toBeTruthy();

    await auth.requestRecovery('gap-otp-mfa@example.ir', ctx());
    const r = lastMail('gap-otp-mfa@example.ir');
    expect(await code(auth.verifyRecovery('gap-otp-mfa@example.ir', r, ctx()))).toBe('MFA_REQUIRED');
    expect(await t.sessions.resolve(u.token)).not.toBeNull(); // nothing was revoked yet
    expect((await auth.verifyRecovery('gap-otp-mfa@example.ir', r, ctx(), s.recoveryCodes[1]!)).session.mfaVerifiedAt).toBeTruthy();
    expect(await t.sessions.resolve(u.token)).toBeNull();
  });

  it('changing a verified e-mail requires recent re-verification', async () => {
    const u = await withEmail('gap-change@example.ir', 'gap test password 5');
    await t.c.sessions.updateOne({ _id: u.session._id }, { $set: { reauthAt: new Date(Date.now() - 3600_000).toISOString() } });
    expect(await code(auth.startEmail(u.principalId, u.session._id, 'gap-new@example.ir', 'gap test password 6', ctx()))).toBe('PRECONDITION_FAILED');
  });

  it('verifyEmail without a pending address fails closed', async () => {
    const u = await login();
    expect(await code(auth.verifyEmail(u.principalId, u.session._id, '123456', ctx()))).toBe('OTP_INVALID');
  });

  it('requesting a phone change to the current number is rejected', async () => {
    const u = await login();
    expect(await code(auth.requestPhoneChange(u.principalId, u.session._id, u.phone, ctx()))).toBe('VALIDATION_FAILED');
  });
});

describe('TOTP lifecycle and MFA gate edges (USR-009)', () => {
  it('confirm without setup, disable when not enabled, step-up without enrolment are refused', async () => {
    const u = await login();
    expect(await code(auth.totpConfirm(u.principalId, u.session._id, '123456', ctx()))).toBe('PRECONDITION_FAILED');
    expect(await code(auth.totpDisable(u.principalId, '123456', ctx()))).toBe('PRECONDITION_FAILED');
    expect(await code(auth.stepUp(u.principalId, u.session._id, '123456', ctx()))).toBe('MFA_ENROLLMENT_REQUIRED');
  });

  it('a wrong confirm code counts as a failure; a repeated setup replaces the pending secret', async () => {
    const u = await login();
    const s1 = await auth.totpSetup(u.principalId, 'x', ctx());
    const s2 = await auth.totpSetup(u.principalId, 'x', ctx());
    const wrong = totpAt(base32Decode(s1.secret)) === totpAt(base32Decode(s2.secret)) ? null : totpAt(base32Decode(s1.secret));
    if (wrong) {
      expect(await code(auth.totpConfirm(u.principalId, u.session._id, wrong, ctx()))).toBe('OTP_INVALID');
      expect((await t.c.credentials.findOne({ _id: u.principalId }))!.mfaFailures).toBe(1);
    }
    await auth.totpConfirm(u.principalId, u.session._id, totpAt(base32Decode(s2.secret)), ctx());
    expect((await t.c.credentials.findOne({ _id: u.principalId }))!.totp.enabled).toBe(true);
    const stamped = (await t.c.sessions.findOne({ _id: u.session._id }))!;
    expect(stamped.mfaVerifiedAt).toBeTruthy();
  });

  it('disabling TOTP clears MFA verification on every session and old recovery codes stop working', async () => {
    const u = await login();
    const other = await t.sessions.create(u.principalId);
    const s = await auth.totpSetup(u.principalId, 'x', ctx());
    await auth.totpConfirm(u.principalId, u.session._id, totpAt(base32Decode(s.secret)), ctx());
    await auth.stepUp(u.principalId, other.session._id, s.recoveryCodes[0]!, ctx());
    await auth.totpDisable(u.principalId, s.recoveryCodes[1]!, ctx());
    expect(await t.c.sessions.countDocuments({ principalId: u.principalId, mfaVerifiedAt: { $ne: null } })).toBe(0);
    expect(await code(auth.stepUp(u.principalId, u.session._id, s.recoveryCodes[2]!, ctx()))).toBe('MFA_ENROLLMENT_REQUIRED');
    expect(await t.c.audit.countDocuments({ action: 'auth.totp.disable', 'target.id': u.principalId })).toBe(1);
  });

  it('a failed step-up is audited as denied', async () => {
    const u = await login();
    const s = await auth.totpSetup(u.principalId, 'x', ctx());
    await auth.totpConfirm(u.principalId, u.session._id, totpAt(base32Decode(s.secret)), ctx());
    await code(auth.stepUp(u.principalId, u.session._id, 'not-a-recovery-code', ctx()));
    expect(await t.c.audit.countDocuments({ action: 'auth.stepup', 'target.id': u.session._id, outcome: 'denied' })).toBe(1);
  });

  it('an MFA-verified session passes the role gate; mfaStatus reports role requirement', async () => {
    t.config.mfaEnforced = true;
    const { token } = await t.sessions.create(seedIds.finance2, { mfaVerifiedAt: new Date().toISOString() });
    const s = (await t.sessions.resolve(token))!;
    expect(await code(assertMfaForRole(t, s, 'finance_officer'))).toBe('ok');
    expect(await code(assertMfaForRole(t, { ...s, session: { ...s.session, mfaVerifiedAt: null } }, 'platform_admin'))).toBe('MFA_ENROLLMENT_REQUIRED');
    expect(await auth.mfaStatus(seedIds.finance2, s.session)).toMatchObject({ enabled: false, sessionVerified: true, requiredByRole: true, enforced: true });
    expect((await auth.mfaStatus(seedIds.player, s.session)).requiredByRole).toBe(false);
  });
});
