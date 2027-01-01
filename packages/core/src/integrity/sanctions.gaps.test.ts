import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testContainer, rid } from '../test/harness.js';
import { seedIds } from '../db/seed-ids.js';
import { newId } from '../ids.js';
import type { SanctionDoc } from '../db/collections-esp05.js';
import { IntegrityService, SanctionService, citeClause } from './sanctions.js';
import { conflictedFor } from './officials.js';

/** Coverage gaps: sanction validation/authority, appeal separation of duties, suspension queries, integrity report workflow. */
let t: Awaited<ReturnType<typeof testContainer>>;
let sanctions: SanctionService;
let integrity: IntegrityService;
beforeAll(async () => {
  t = await testContainer({ seed: true });
  sanctions = new SanctionService(t);
  integrity = new IntegrityService(t);
});
afterAll(async () => {
  await t.drop();
});

const base = (over: Partial<Parameters<SanctionService['issue']>[0]> = {}): Parameters<SanctionService['issue']>[0] => ({
  subject: { kind: 'principal', ref: seedIds.player, displayName: 'بازیکن' },
  scope: { kind: 'event', id: seedIds.eventA },
  type: 'warning',
  points: null,
  stageId: null,
  until: null,
  reason: 'رفتار غیرورزشی در مسابقه',
  clauseKey: 'roster.min',
  caseId: null,
  ...over,
});
async function stored(over: Partial<SanctionDoc> = {}): Promise<SanctionDoc> {
  const doc: SanctionDoc = { _id: newId('snc'), subject: { kind: 'principal', ref: seedIds.player, displayName: 'x' }, scope: { kind: 'event', id: seedIds.eventA }, type: 'warning', points: null, stageId: null, from: new Date().toISOString(), until: null, reason: 'fixture reason', rulesRef: { packageId: null, clauseKey: 'roster.min', citation: 'x' }, issuedBy: seedIds.referee, caseId: null, extension: null, state: 'active', appeal: null, createdAt: new Date().toISOString(), version: 0, ...over };
  await t.c.sanctions.insertOne(doc);
  return doc;
}

describe('sanction issue validation and authority (REF-004, INT-003/004)', () => {
  it('an authorised event referee issues a warning citing the frozen clause; audit and outbox are written', async () => {
    const requestId = rid();
    const s = await sanctions.issue(base(), seedIds.referee, requestId);
    expect(s.rulesRef).toMatchObject({ packageId: 'rules_seed_synthetic', clauseKey: 'roster.min', citation: 'TEST ONLY synthetic clause 1' });
    expect(await t.c.audit.countDocuments({ requestId, action: 'sanction.issue' })).toBe(1);
    expect(await t.c.outbox.findOne({ type: 'integrity.sanction.issued', 'payload.sanctionId': s._id })).toMatchObject({ payload: { principals: [seedIds.player] } });
  });

  it('refuses a short reason, a clause not in the frozen rules, and a referee of another event', async () => {
    await expect(sanctions.issue(base({ reason: 'bad' }), seedIds.referee, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(sanctions.issue(base({ clauseKey: 'invented.clause' }), seedIds.referee, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(sanctions.issue(base(), seedIds.refereeB, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(sanctions.issue(base({ scope: { kind: 'match', id: 'mch_missing' } }), seedIds.referee, rid())).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('enforces the shape of each sanction type before anything is stored', async () => {
    const before = await t.c.sanctions.countDocuments({});
    await expect(sanctions.issue(base({ type: 'point_penalty', points: 0, stageId: seedIds.stageA }), seedIds.referee, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(sanctions.issue(base({ type: 'point_penalty', points: 1.5, stageId: seedIds.stageA }), seedIds.referee, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(sanctions.issue(base({ type: 'point_penalty', points: 2, stageId: null }), seedIds.referee, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(sanctions.issue(base({ type: 'suspension_temporary', until: new Date(Date.now() - 1000).toISOString() }), seedIds.referee, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(sanctions.issue(base({ type: 'forfeit' }), seedIds.referee, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' }); // event scope
    await expect(sanctions.issue(base({ type: 'disqualification' }), seedIds.referee, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' }); // principal subject
    expect(await t.c.sanctions.countDocuments({})).toBe(before);
  });

  it('an invalid forfeit (subject not a side of the match) leaves no sanction behind', async () => {
    const ref = 'ptc_not_in_match';
    await expect(sanctions.issue(base({ type: 'forfeit', scope: { kind: 'match', id: seedIds.matchA }, subject: { kind: 'participation', ref, displayName: 'x' } }), seedIds.referee, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(await t.c.sanctions.countDocuments({ 'subject.ref': ref })).toBe(0);
  });

  it('platform-wide sanctions need disciplinary authority and an approval id', async () => {
    await expect(sanctions.issue(base({ scope: { kind: 'platform', id: 'site' } }), seedIds.referee, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const disc = `usr_disc_${newId().slice(-6)}`;
    const now = new Date().toISOString();
    await t.c.principals.insertOne({ _id: disc, kind: 'user', displayName: 'disc', locale: 'fa', timeZone: 'Asia/Tehran', status: 'active', aclVersion: 0, deletedAt: null, anonymizedAt: null, createdAt: now, updatedAt: now, version: 0 });
    await t.acl.grant({ principalId: disc, role: 'disciplinary_admin', scope: { type: 'site', id: 'site' }, expiresAt: null, reason: 'gap' }, { principalId: seedIds.admin, requestId: rid() });
    await expect(sanctions.issue(base({ scope: { kind: 'platform', id: 'site' } }), disc, rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    await expect(sanctions.issue(base({ scope: { kind: 'platform', id: 'site' }, approvalId: 'apr_missing' }), disc, rid())).rejects.toBeTruthy();
  });

  it('citeClause searches the frozen discipline snapshots of the event only', async () => {
    await expect(citeClause(t, seedIds.eventA, 'dispute.window_minutes')).resolves.toMatchObject({ clauseKey: 'dispute.window_minutes' });
    await expect(citeClause(t, 'evt_without_disciplines', 'roster.min')).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});

describe('sanction appeal and revocation (REF-005, INT-005)', () => {
  it('only the subject appeals, with an explanation, once', async () => {
    const s = await stored();
    await expect(sanctions.appeal(s._id, 'این تصمیم ناعادلانه بود', seedIds.captain)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(sanctions.appeal(s._id, 'کوتاه', seedIds.player)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const a = await sanctions.appeal(s._id, 'این تصمیم ناعادلانه بود', seedIds.player);
    expect(a.state).toBe('appealed');
    await expect(sanctions.appeal(s._id, 'دوباره درخواست تجدیدنظر', seedIds.player)).rejects.toMatchObject({ code: 'ILLEGAL_TRANSITION' });
    await expect(sanctions.appeal('snc_missing', 'این تصمیم ناعادلانه بود', seedIds.player)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('team members of a sanctioned team may appeal; outsiders may not', async () => {
    const s = await stored({ subject: { kind: 'team', ref: seedIds.teamA, displayName: 'تیم الف' } });
    await expect(sanctions.appeal(s._id, 'تیم ما مقصر نبود اصلاً', seedIds.player)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(sanctions.appeal(s._id, 'تیم ما مقصر نبود اصلاً', seedIds.captain)).resolves.toMatchObject({ state: 'appealed' });
  });

  it('the issuer cannot decide; a decider without appeal authority is refused; no pending appeal is NOT_FOUND', async () => {
    const s = await stored({ issuedBy: seedIds.referee });
    await expect(sanctions.decideAppeal(s._id, 'revoked', seedIds.admin, rid())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await sanctions.appeal(s._id, 'این تصمیم ناعادلانه بود', seedIds.player);
    await expect(sanctions.decideAppeal(s._id, 'revoked', seedIds.referee, rid())).rejects.toMatchObject({ code: 'SEPARATION_OF_DUTIES' });
    await expect(sanctions.decideAppeal(s._id, 'revoked', seedIds.refereeB, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await t.c.sanctions.findOne({ _id: s._id }))!.state).toBe('appealed');
  });

  it('revoke needs authority and a reason, and a revoked sanction cannot be revoked again', async () => {
    const s = await stored();
    await expect(sanctions.revoke(s._id, 'mistake found', seedIds.refereeB, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(sanctions.revoke(s._id, 'no', seedIds.referee, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect((await sanctions.revoke(s._id, 'mistake found', seedIds.referee, rid())).state).toBe('revoked');
    await expect(sanctions.revoke(s._id, 'mistake found', seedIds.referee, rid())).rejects.toMatchObject({ code: 'ILLEGAL_TRANSITION' });
  });
});

describe('suspensions and penalties queries', () => {
  it('active suspensions include platform-wide and this-event ones, exclude other events, expired and revoked', async () => {
    const who = `usr_susp_${newId().slice(-6)}`;
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const past = new Date(Date.now() - 1000).toISOString();
    const subject = { kind: 'principal' as const, ref: who, displayName: 'x' };
    const plat = await stored({ subject, type: 'suspension_permanent', scope: { kind: 'platform', id: 'site' } });
    const here = await stored({ subject, type: 'suspension_temporary', until: future });
    await stored({ subject, type: 'suspension_temporary', until: future, scope: { kind: 'event', id: seedIds.eventB } });
    const lapsed = await stored({ subject, type: 'suspension_temporary', until: past });
    await stored({ subject, type: 'suspension_permanent', state: 'revoked' });
    expect((await sanctions.activeSuspensions([who], seedIds.eventA)).map((s) => s._id).sort()).toEqual([plat._id, here._id].sort());
    expect(await sanctions.activeSuspensions([], seedIds.eventA)).toEqual([]);
    expect(await sanctions.expire()).toBeGreaterThanOrEqual(1);
    expect((await t.c.sanctions.findOne({ _id: lapsed._id }))!.state).toBe('expired');
    expect((await t.c.sanctions.findOne({ _id: here._id }))!.state).toBe('active');
  });

  it('penalties sum active and appealed point penalties per participation, ignoring revoked', async () => {
    const stageId = `stg_gap_${newId().slice(-6)}`;
    const subject = { kind: 'participation' as const, ref: seedIds.participationA1, displayName: 'x' };
    await stored({ subject, type: 'point_penalty', points: 2, stageId });
    await stored({ subject, type: 'point_penalty', points: 1, stageId, state: 'appealed' });
    await stored({ subject, type: 'point_penalty', points: 5, stageId, state: 'revoked' });
    expect(await sanctions.penalties(stageId)).toEqual({ [seedIds.participationA1]: 3 });
  });

  it('listing: a person sees their own, others need platform authority or event access', async () => {
    await expect(sanctions.list({ subjectRef: seedIds.player }, seedIds.player, rid())).resolves.toBeInstanceOf(Array);
    await expect(sanctions.list({ subjectRef: seedIds.player }, seedIds.captain, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(sanctions.list({ eventId: seedIds.eventA }, seedIds.refereeB, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await sanctions.list({ eventId: seedIds.eventA }, seedIds.referee, rid())).length).toBeGreaterThan(0);
  });
});

describe('integrity reports: human workflow (INT-001/002/005)', () => {
  const desc = 'بازیکن مقابل از نرم‌افزار تقلب استفاده کرد و شواهد دارم';

  it('validates description, subjects and evidence ownership', async () => {
    await expect(integrity.report({ category: 'cheating', eventId: seedIds.eventA, matchId: null, subjects: [{ kind: 'principal', ref: seedIds.captain }], description: 'short', evidenceFileIds: [] }, seedIds.player, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(integrity.report({ category: 'cheating', eventId: seedIds.eventA, matchId: null, subjects: [], description: desc, evidenceFileIds: [] }, seedIds.player, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(integrity.report({ category: 'cheating', eventId: seedIds.eventA, matchId: null, subjects: [{ kind: 'principal', ref: seedIds.captain }], description: desc, evidenceFileIds: ['fil_someone_else'] }, seedIds.player, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('follows the state machine; the reporter cannot handle their own report; outsiders are refused; no sanction is created', async () => {
    const before = await t.c.sanctions.countDocuments({});
    const r = await integrity.report({ category: 'collusion', eventId: seedIds.eventA, matchId: null, subjects: [{ kind: 'team', ref: seedIds.teamB }], description: desc, evidenceFileIds: [] }, seedIds.captain, rid());
    expect(r.state).toBe('received');
    expect(r.evidenceNote).toMatch(/does not claim to detect all cheating/);
    await expect(integrity.step(r._id, 'triage', 'x', {}, seedIds.refereeB, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(integrity.step(r._id, 'investigate', 'x', {}, seedIds.referee, rid())).rejects.toMatchObject({ code: 'ILLEGAL_TRANSITION' });
    await integrity.step(r._id, 'triage', 'seen', {}, seedIds.referee, rid());
    await expect(integrity.step(r._id, 'refer', 'x', {}, seedIds.referee, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(integrity.step(r._id, 'close', 'x', { outcome: 'no' }, seedIds.referee, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const closed = await integrity.step(r._id, 'close', 'done', { outcome: 'insufficient evidence' }, seedIds.referee, rid());
    expect(closed.history.map((h) => h.action)).toEqual(['received', 'triage', 'close']);
    await expect(integrity.step(r._id, 'triage', 'again', {}, seedIds.referee, rid())).rejects.toMatchObject({ code: 'ILLEGAL_TRANSITION' });
    expect(await t.c.sanctions.countDocuments({})).toBe(before);
    // the reporter, even if they held authority, cannot handle their own report
    const own = await integrity.report({ category: 'misconduct', eventId: seedIds.eventA, matchId: null, subjects: [{ kind: 'principal', ref: seedIds.player }], description: desc, evidenceFileIds: [] }, seedIds.referee, rid());
    await expect(integrity.step(own._id, 'triage', 'x', {}, seedIds.referee, rid())).rejects.toMatchObject({ code: 'SEPARATION_OF_DUTIES' });
  });

  it('queue: event referees see only with an event id; players are refused', async () => {
    await expect(integrity.queue(seedIds.referee, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(integrity.queue(seedIds.referee, rid(), seedIds.eventA)).resolves.toBeInstanceOf(Array);
    await expect(integrity.queue(seedIds.player, rid(), seedIds.eventA)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('rate-limits a reporter to 10 reports per hour', async () => {
    const who = seedIds.organizerB;
    for (let i = 0; i < 10; i++) await integrity.report({ category: 'misconduct', eventId: null, matchId: null, subjects: [{ kind: 'principal', ref: seedIds.player }], description: desc, evidenceFileIds: [] }, who, rid());
    await expect(integrity.report({ category: 'misconduct', eventId: null, matchId: null, subjects: [{ kind: 'principal', ref: seedIds.player }], description: desc, evidenceFileIds: [] }, who, rid())).rejects.toMatchObject({ code: 'RATE_LIMITED' });
  });
});

describe('my sanctions', () => {
  it('lists what concerns me personally, through my team and through my event entry, never other people or the issuer', async () => {
    const entry = (await t.c.participations.findOne({ 'snapshot.roster.principalId': seedIds.captain }))!;
    const team = (await t.c.teamMemberships.findOne({ principalId: seedIds.captain, to: null }))!;
    const mine = await Promise.all([
      stored({ subject: { kind: 'principal', ref: seedIds.captain, displayName: 'c' } }),
      stored({ subject: { kind: 'team', ref: team.teamId, displayName: 't' } }),
      stored({ subject: { kind: 'participation', ref: entry._id, displayName: 'p' } }),
    ]);
    const other = await stored({ subject: { kind: 'principal', ref: seedIds.organizerB, displayName: 'o' } });
    const rows = await sanctions.mine(seedIds.captain);
    expect(rows.map((r) => r.id)).toEqual(expect.arrayContaining(mine.map((m) => m._id)));
    expect(rows.map((r) => r.id)).not.toContain(other._id);
    expect(JSON.stringify(rows)).not.toContain(seedIds.referee);
  });
});

describe('conflict of interest (REF-001)', () => {
  it('flags parties, members of involved teams and owners of their organization; clears neutral people', async () => {
    const m = { principalIds: [seedIds.captain], participantIds: [seedIds.participationA1, seedIds.participationA2] };
    expect(await conflictedFor(t, seedIds.captain, m)).toMatch(/party/);
    expect(await conflictedFor(t, seedIds.player, m)).toMatch(/member/); // member of team B
    expect(await conflictedFor(t, seedIds.organizer, m)).toMatch(/organization|member/);
    expect(await conflictedFor(t, seedIds.refereeB, m)).toBeNull();
    expect(await conflictedFor(t, seedIds.refereeB, null, [seedIds.refereeB])).toMatch(/party/);
  });
});
