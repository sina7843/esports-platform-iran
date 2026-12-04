import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testContainer, rid } from '../test/harness.js';
import { seedIds } from '../db/seed-ids.js';
import { newId } from '../ids.js';
import { AccountService } from '../identity/account.js';
import { seal, setPreviousSecrets } from '../identity/crypto.js';
import { DataRequestService, LegalHoldService, LegalService, RetentionService, reapplyTombstones } from './privacy.js';
import { UserAdminService } from './admin.js';
import { rotateSealedSecrets } from './security.js';

/** Coverage gaps: privacy permissions, holds lifecycle, data-request state machine, legal versions, user status, secret rotation failures. */
let t: Awaited<ReturnType<typeof testContainer>>;
const A = seedIds.admin;
beforeAll(async () => {
  t = await testContainer({ seed: true });
});
afterAll(async () => {
  setPreviousSecrets([]);
  await t.drop();
});

let n = 0;
async function person(): Promise<string> {
  const id = `usr_gap7_${++n}_${newId().slice(-6)}`;
  const now = new Date().toISOString();
  await t.c.principals.insertOne({ _id: id, kind: 'user', displayName: `کاربر ${n}`, locale: 'fa', timeZone: 'Asia/Tehran', status: 'active', aclVersion: 0, deletedAt: null, anonymizedAt: null, createdAt: now, updatedAt: now, version: 0 });
  const { createDefaultProfile } = await import('../profiles/defaults.js');
  await t.c.profiles.insertOne(createDefaultProfile(id, `g7_${n}_${newId().slice(-4).toLowerCase()}`));
  return id;
}
const dispute = async (eventId: string, parties: string[], state: string) => {
  const id = newId('dsp');
  const now = new Date().toISOString();
  await t.c.disputes.insertOne({ _id: id, eventId, matchId: null, category: 'other', claim: 'test', filedBy: parties[0], filedSide: null, parties, state, deadlines: { defenseBy: null, appealBy: null, fileBy: null }, assignee: null, appealAuthority: null, evidence: [], defense: [], evidenceRequests: [], reports: [], decisions: [], createdAt: now, updatedAt: now, version: 0 } as never);
  return id;
};

describe('legal holds (OPS-002)', () => {
  it('only privacy managers place, list and release holds; denials are audited', async () => {
    const holds = new LegalHoldService(t);
    const requestId = rid();
    await expect(holds.place({ kind: 'principal', id: seedIds.player, reason: 'court order 123' }, seedIds.organizer, requestId)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await t.c.audit.countDocuments({ requestId, outcome: 'denied' })).toBe(1);
    await expect(holds.list(seedIds.player, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(holds.place({ kind: 'principal', id: seedIds.player, reason: 'x' }, A, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('a released hold no longer holds; releasing twice is NOT_FOUND', async () => {
    const holds = new LegalHoldService(t);
    const u = await person();
    const h = await holds.place({ kind: 'principal', id: u, reason: 'TEST ONLY investigation' }, A, rid());
    expect(await holds.isHeld('principal', u)).toBe(true);
    expect((await holds.list(A, rid())).map((x) => x._id)).toContain(h._id);
    await holds.release(h._id, A, rid());
    expect(await holds.isHeld('principal', u)).toBe(false);
    await expect(holds.release(h._id, A, rid())).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('an open case holds its parties and its event; a closed case does not', async () => {
    const holds = new LegalHoldService(t);
    const u = await person();
    const id = await dispute('evt_gap_case', [u], 'appeal');
    expect(await holds.isHeld('principal', u)).toBe(true);
    expect(await holds.isHeld('event', 'evt_gap_case')).toBe(true);
    await t.c.disputes.updateOne({ _id: id }, { $set: { state: 'closed' } });
    expect(await holds.isHeld('principal', u)).toBe(false);
    expect(await holds.isHeld('event', 'evt_gap_case')).toBe(false);
  });

  it('self-deletion with a fresh re-verification is still refused under a hold, and nothing is anonymised', async () => {
    const u = await person();
    await new LegalHoldService(t).place({ kind: 'principal', id: u, reason: 'TEST ONLY preservation' }, A, rid());
    const { session } = await t.sessions.create(u, { reauthAt: new Date().toISOString() });
    await expect(new AccountService(t).deleteAccount(u, session._id, { requestId: rid(), ip: null })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect((await t.c.principals.findOne({ _id: u }))!.status).toBe('active');
  });
});

describe('data-subject requests (ADM-012)', () => {
  it('a second open deletion request is a CONFLICT; exports can be repeated', async () => {
    const dsr = new DataRequestService(t);
    const u = await person();
    await dsr.create(u, 'deletion', 'please', rid());
    await expect(dsr.create(u, 'deletion', 'again', rid())).rejects.toMatchObject({ code: 'CONFLICT' });
    const e1 = await dsr.create(u, 'export', '', rid());
    const e2 = await dsr.create(u, 'export', '', rid());
    expect(e1.request.state).toBe('completed');
    expect(e2.export?.data).toBeTruthy();
    expect(await t.c.audit.countDocuments({ action: 'account.export', actorPrincipalId: u })).toBe(2);
  });

  it('a privacy manager cannot decide their own request; a decision needs a note; non-managers are refused', async () => {
    const dsr = new DataRequestService(t);
    const { request } = await dsr.create(A, 'correction', 'fix my name', rid());
    await expect(dsr.decide(request._id, 'complete', 'looks fine', A, rid())).rejects.toMatchObject({ code: 'SEPARATION_OF_DUTIES' });
    const u = await person();
    const r2 = (await dsr.create(u, 'correction', 'fix', rid())).request;
    await expect(dsr.decide(r2._id, 'complete', 'x', A, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(dsr.decide(r2._id, 'complete', 'approved', seedIds.organizer, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(dsr.queue(seedIds.player, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('rejecting a deletion keeps the account; a decided request cannot be decided again', async () => {
    const dsr = new DataRequestService(t);
    const u = await person();
    const { request } = await dsr.create(u, 'deletion', 'please', rid());
    expect((await dsr.queue(A, rid())).map((r) => r._id)).toContain(request._id);
    const out = await dsr.decide(request._id, 'reject', 'identity not confirmed', A, rid());
    expect(out).toMatchObject({ state: 'rejected', decidedBy: A });
    expect((await t.c.principals.findOne({ _id: u }))!.status).toBe('active');
    await expect(dsr.decide(request._id, 'complete', 'changed my mind', A, rid())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await t.c.audit.countDocuments({ action: 'privacy.request.reject', 'target.id': request._id })).toBe(1);
    expect((await dsr.mine(u))[0]!.state).toBe('rejected');
  });

  it('completing a held deletion moves it to on_hold instead of deleting', async () => {
    const dsr = new DataRequestService(t);
    const u = await person();
    const { request } = await dsr.create(u, 'deletion', 'please', rid());
    expect(request.state).toBe('open');
    await new LegalHoldService(t).place({ kind: 'principal', id: u, reason: 'TEST ONLY placed after request' }, A, rid());
    await expect(dsr.decide(request._id, 'complete', 'approved after review', A, rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect((await t.c.dataRequests.findOne({ _id: request._id }))!.state).toBe('on_hold');
    expect((await t.c.principals.findOne({ _id: u }))!.status).toBe('active');
  });

  it('anonymising twice is refused and reapplying tombstones is idempotent', async () => {
    const acct = new AccountService(t);
    const u = await person();
    await acct.anonymize(u, A, rid());
    await expect(acct.anonymize(u, A, rid())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await t.c.tombstones.findOne({ _id: `principal:${u}` }))!.reason).toBe('data request');
    await reapplyTombstones(t);
    const again = await reapplyTombstones(t);
    expect(again).toEqual({ principals: 0, files: 0 });
  });
});

describe('legal texts and retention policy validation', () => {
  it('publishing needs a real title and body; accepting an unknown version is NOT_FOUND', async () => {
    const legal = new LegalService(t);
    await expect(legal.publish({ kind: 'privacy', title: 'ح', body: 'متن کامل حریم خصوصی برای آزمون', requiresAcceptance: true, effectiveAt: null }, A, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(legal.publish({ kind: 'privacy', title: 'حریم خصوصی', body: 'کوتاه', requiresAcceptance: true, effectiveAt: null }, A, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(legal.accept(seedIds.player, 'privacy', 999)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('a future-effective version is not current and does not create a pending acceptance yet', async () => {
    const legal = new LegalService(t);
    const u = await person();
    const v1 = await legal.publish({ kind: 'privacy', title: 'حریم خصوصی', body: 'متن کامل نسخه اول حریم خصوصی آزمون', requiresAcceptance: true, effectiveAt: null }, A, rid());
    await legal.accept(u, 'privacy', v1.version);
    const future = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const v2 = await legal.publish({ kind: 'privacy', title: 'حریم خصوصی ۲', body: 'متن کامل نسخه دوم حریم خصوصی آزمون', requiresAcceptance: true, effectiveAt: future }, A, rid());
    expect((await legal.current('privacy'))!.version).toBe(v1.version);
    expect((await legal.pending(u)).map((p) => p.kind)).not.toContain('privacy');
    expect((await legal.history('privacy'))[0]!.version).toBe(v2.version);
  });

  it('retention policy: permission, unknown class, and day bounds are enforced', async () => {
    const ret = new RetentionService(t);
    await expect(ret.policies(seedIds.player, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(ret.setPolicy('no_such_class', { days: 30, approved: true, note: 'x' }, A, rid())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    for (const days of [0, 3651, 1.5, -3]) await expect(ret.setPolicy('demo', { days, approved: true, note: 'bounds' }, A, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const ok = await ret.setPolicy('demo', { days: 30, approved: true, note: 'bounds ok' }, A, rid());
    expect(ok).toMatchObject({ days: 30, approved: true, approvedBy: A });
    const off = await ret.setPolicy('demo', { days: null, approved: false, note: 'off' }, A, rid());
    expect(off.approvedBy).toBeNull();
  });
});

describe('user status admin (ADM-001)', () => {
  it('needs admin.users, a reason, and refuses deleted or unknown accounts; restore re-enables login', async () => {
    const users = new UserAdminService(t);
    const u = await person();
    await expect(users.setStatus(u, 'suspended', 'abuse confirmed', seedIds.organizer, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(users.setStatus(u, 'suspended', 'x', A, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(users.setStatus('usr_ghost', 'suspended', 'abuse confirmed', A, rid())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const { token } = await t.sessions.create(u);
    const before = (await t.c.principals.findOne({ _id: u }))!.aclVersion;
    await users.setStatus(u, 'suspended', 'abuse confirmed', A, rid());
    expect(await t.sessions.resolve(token)).toBeNull();
    expect((await t.c.principals.findOne({ _id: u }))!.aclVersion).toBe(before + 1);
    await users.setStatus(u, 'active', 'appeal accepted', A, rid());
    expect(await t.sessions.resolve(token)).toBeNull(); // suspension revoked the old session for good
    expect(await t.sessions.resolve((await t.sessions.create(u)).token)).not.toBeNull();
    await new AccountService(t).anonymize(u, A, rid());
    await expect(users.setStatus(u, 'active', 'restore deleted', A, rid())).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('user search escapes regex metacharacters', async () => {
    const users = new UserAdminService(t);
    await expect(users.search('.*(', A, rid())).resolves.toEqual([]);
    await expect(users.search('x', seedIds.player, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('secret rotation (SEC-006)', () => {
  it('a box no key can open is counted as failed and audited as failed, not silently skipped', async () => {
    const u = await person();
    await t.c.credentials.insertOne({ _id: u, phone: null, phoneVerifiedAt: null, email: null, emailVerifiedAt: null, pendingEmail: null, passwordHash: null, totp: { enabled: true, secretEnc: seal('a-totally-unknown-secret-0123456789', 'X'), pendingSecretEnc: null, recoveryCodeHashes: [], enabledAt: null }, phoneHistory: [], emailHistory: [], failedLogins: 0, lockedUntil: null, updatedAt: new Date().toISOString(), version: 0 });
    const requestId = rid();
    const r = await rotateSealedSecrets(t, A, requestId);
    expect(r.failed).toBeGreaterThanOrEqual(1);
    expect(await t.c.audit.findOne({ requestId, action: 'security.rotate_secrets', outcome: 'failed' })).toBeTruthy();
    await t.c.credentials.deleteOne({ _id: u });
  });
});
