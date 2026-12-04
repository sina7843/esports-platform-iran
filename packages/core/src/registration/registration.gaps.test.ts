import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testContainer, rid } from '../test/harness.js';
import { clause, openEvent, preparePublishable } from '../test/esp03-fixture.js';
import { seedIds } from '../db/seed-ids.js';
import { newId } from '../ids.js';
import { EventsService } from '../events/events.js';
import { RegistrationService } from './registration.js';

/** Coverage gaps: open-state gate, form validation, entry-code/quota atomicity, decision rules, access to registrations. */
let t: Awaited<ReturnType<typeof testContainer>>;
let regs: RegistrationService;
let pkg: string;
beforeAll(async () => {
  t = await testContainer({ seed: true });
  regs = new RegistrationService(t);
  pkg = await preparePublishable(t, [clause('roster.min', 1)]);
});
afterAll(async () => {
  await t.drop();
});

let n = 0;
async function player(): Promise<string> {
  const k = ++n;
  const id = `usr_gap_${k}`;
  const now = new Date().toISOString();
  await t.c.principals.insertOne({ _id: id, kind: 'user', displayName: `G${k}`, locale: 'fa', timeZone: 'Asia/Tehran', status: 'active', aclVersion: 0, deletedAt: null, anonymizedAt: null, createdAt: now, updatedAt: now, version: 0 });
  await t.acl.grant({ principalId: id, role: 'player', scope: { type: 'site', id: 'site' }, expiresAt: null, reason: 'test' }, { principalId: 'system', requestId: rid() });
  const { createDefaultProfile } = await import('../profiles/defaults.js');
  await t.c.profiles.insertOne(createDefaultProfile(id, `gap_${k}`));
  return id;
}
const hashOf = async (disciplineId: string) => (await t.c.disciplines.findOne({ _id: disciplineId }))!.rulesSnapshot!.hash;
const counter = async (disciplineId: string, kind = 'public') => (await t.c.capacityCounters.findOne({ _id: `${disciplineId}:${kind}` }))!;
const register = async (disciplineId: string, actor: string, extra: Record<string, unknown> = {}) =>
  regs.create(disciplineId, { teamId: null, roster: [], formAnswers: {}, documentFileIds: {}, entryCode: null, acceptRulesHash: await hashOf(disciplineId), ...extra } as Parameters<RegistrationService['create']>[1], actor, rid());
const solo = (capacity: number, extra: Record<string, unknown> = {}) => openEvent(t, { packageId: pkg, disciplines: [{ name: 'انفرادی', participantKind: 'player', capacity, ...extra }] });

describe('registration gate (REG-001/002)', () => {
  it('a published event that has not opened registration refuses entries; unknown disciplines are NOT_FOUND', async () => {
    const ev = new EventsService(t);
    const e = await ev.create({ organizerOrgId: seedIds.orgA, name: 'x', slug: `rg-${newId().toLowerCase()}`, visibility: 'public', timeZone: 'Asia/Tehran', startsAt: new Date(Date.now() + 3 * 3600_000).toISOString(), endsAt: null, description: null, posterFileId: null, presence: 'online', regions: [], language: 'fa', contact: null, rated: false, prizes: [], refundPolicy: null, cancellationTerms: 'TEST ONLY', disputeTerms: 'TEST ONLY', isTemplate: false, seasonId: null }, seedIds.organizer, rid());
    const d = await ev.addDiscipline(e._id, { name: 'D', gameId: 'game_seed_synthetic', gameVersion: 'test', platform: 'pc', mode: '5v5', rulesPackageId: pkg, participantKind: 'player', capacity: 4, minParticipants: 0, feeRial: 0, registrationOpensAt: null, registrationClosesAt: new Date(Date.now() + 3600_000).toISOString(), lateRegistrationUntil: null, editDeadline: null, withdrawalDeadline: null, paymentWindowMinutes: 30, autoApprove: true, quotas: [], formFields: [], requiredDocuments: [], checkin: null, seasonChangeCap: null, presence: 'online', regions: [] }, seedIds.organizer, rid());
    await ev.publish(e._id, seedIds.organizer, rid());
    await expect(register(d._id, await player())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    await expect(regs.create('dsc_missing', { teamId: null, roster: [], formAnswers: {}, documentFileIds: {}, entryCode: null, acceptRulesHash: 'x' } as never, await player(), rid())).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('late registration is accepted after the regular window and marked late', async () => {
    const { disciplineIds: [d] } = await solo(4);
    await t.c.disciplines.updateOne({ _id: d! }, { $set: { 'config.registrationClosesAt': new Date(Date.now() - 60_000).toISOString() } });
    await expect(register(d!, await player())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    await t.c.disciplines.updateOne({ _id: d! }, { $set: { 'config.lateRegistrationUntil': new Date(Date.now() + 60_000).toISOString() } });
    const r = await register(d!, await player());
    expect(r.late).toBe(true);
  });

  it('form answers: required, select options and unknown keys are validated before anything is reserved', async () => {
    const { disciplineIds: [d] } = await solo(4);
    await t.c.disciplines.updateOne({ _id: d! }, { $set: { 'config.formFields': [
      { key: 'city', label: 'شهر', type: 'text', required: true, options: null, private: false },
      { key: 'side', label: 'سمت', type: 'select', required: false, options: ['چپ', 'راست'], private: false },
    ] } });
    const p = await player();
    await expect(register(d!, p)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(register(d!, p, { formAnswers: { city: '' } })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(register(d!, p, { formAnswers: { city: 'تبریز', side: 'وسط' } })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(register(d!, p, { formAnswers: { city: 'تبریز', hack: '=1+1' } })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect((await counter(d!)).held).toBe(0);
    expect(await t.c.registrations.countDocuments({ disciplineId: d! })).toBe(0);
    const r = await register(d!, p, { formAnswers: { city: 'تبریز', side: 'راست' } });
    expect(r.formAnswers).toEqual({ city: 'تبریز', side: 'راست' });
  });

  it('a second registration by the same player is refused (multi_registration) and holds no extra capacity', async () => {
    const { disciplineIds: [d] } = await solo(4);
    const p = await player();
    const first = await register(d!, p);
    expect(first.state).toBe('confirmed');
    const err = await register(d!, p).catch((x: unknown) => x);
    expect(err).toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect((err as { details: { issues: Array<{ code: string }> } }).details.issues.map((i) => i.code)).toContain('multi_registration');
    // concurrent duplicates are stopped too (eligibility race falls through to the unique index)
    const q = await player();
    const both = await Promise.allSettled([register(d!, q), register(d!, q)]);
    expect(both.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    const c = await counter(d!);
    expect(c.held + c.confirmed).toBe(2);
  });
});

describe('entry codes and quotas (REG-005)', () => {
  it('invite events need a code; codes are case-insensitive, single-use and land in their quota', async () => {
    const { disciplineIds: [d] } = await openEvent(t, { packageId: pkg, visibility: 'invite', disciplines: [{ name: 'دعوتی', participantKind: 'player', capacity: 4, quotas: [{ kind: 'invite', size: 2 }] }] });
    const ev = new EventsService(t);
    const [code] = await ev.createEntryCodes(d!, { quotaKind: 'invite', holderKey: null, maxUses: 1, expiresAt: null }, 1, seedIds.organizer, rid());
    await expect(register(d!, await player())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    const r = await register(d!, await player(), { entryCode: code!._id.toLowerCase() });
    expect(r.quotaKind).toBe('invite');
    expect(r.entryCode).toBe(code!._id);
    await expect(register(d!, await player(), { entryCode: code!._id })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' }); // used up
    expect((await t.c.entryCodes.findOne({ _id: code!._id }))!.used).toBe(1);
    expect((await counter(d!, 'invite')).held + (await counter(d!, 'invite')).confirmed).toBe(1);
    expect((await counter(d!, 'public')).held).toBe(0);
  });

  it('a holder-bound or expired code is refused for others', async () => {
    const { disciplineIds: [d] } = await openEvent(t, { packageId: pkg, disciplines: [{ name: 'X', participantKind: 'player', capacity: 4, quotas: [{ kind: 'invite', size: 2 }] }] });
    const ev = new EventsService(t);
    const owner = await player();
    const [bound] = await ev.createEntryCodes(d!, { quotaKind: 'invite', holderKey: `player:${owner}`, maxUses: 1, expiresAt: null }, 1, seedIds.organizer, rid());
    const [expired] = await ev.createEntryCodes(d!, { quotaKind: 'invite', holderKey: null, maxUses: 5, expiresAt: new Date(Date.now() + 60_000).toISOString() }, 1, seedIds.organizer, rid());
    // creation refuses past expiries, so backdate the stored code to simulate one that has since expired
    await t.c.entryCodes.updateOne({ _id: expired!._id }, { $set: { expiresAt: new Date(Date.now() - 1000).toISOString() } });
    await expect(register(d!, await player(), { entryCode: bound!._id })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    await expect(register(d!, await player(), { entryCode: expired!._id })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect((await register(d!, owner, { entryCode: bound!._id })).quotaKind).toBe('invite');
  });

  it('a code for a quota the discipline does not have is refused and its use is rolled back', async () => {
    const { disciplineIds: [d] } = await solo(4);
    const ev = new EventsService(t);
    const [code] = await ev.createEntryCodes(d!, { quotaKind: 'organization', holderKey: null, maxUses: 1, expiresAt: null }, 1, seedIds.organizer, rid());
    await expect(register(d!, await player(), { entryCode: code!._id })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect((await t.c.entryCodes.findOne({ _id: code!._id }))!.used).toBe(0);
  });

  it('a reserved qualification slot puts its holder in the qualifier quota and is claimed once', async () => {
    const { disciplineIds: [d] } = await openEvent(t, { packageId: pkg, disciplines: [{ name: 'Q', participantKind: 'player', capacity: 4, quotas: [{ kind: 'qualifier', size: 1 }] }] });
    const p = await player();
    const ev = new EventsService(t);
    const slot = await ev.createSlot(d!, { targetStageId: null, source: { kind: 'invite', ref: 'direct', rank: null }, holderKey: `player:${p}`, reason: 'دعوت مستقیم' }, seedIds.organizer, rid());
    const r = await register(d!, p);
    expect(r.quotaKind).toBe('qualifier');
    expect((await t.c.qualificationSlots.findOne({ _id: slot._id }))!.state).toBe('claimed');
    expect((await register(d!, await player())).quotaKind).toBe('public');
  });
});

describe('staff decisions, edits and access (REG-004/007/008)', () => {
  it('reject needs a reason, the current version and event authority; it frees the place for the waitlist', async () => {
    const { disciplineIds: [d] } = await solo(1);
    const a = await register(d!, await player());
    const b = await register(d!, await player());
    expect(a.state).toBe('confirmed');
    expect(b.state).toBe('awaiting_capacity');
    await expect(regs.decide(a._id, 'reject', null, a.version, seedIds.organizer, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(regs.decide(a._id, 'reject', 'x', a.version + 9, seedIds.organizer, rid())).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    await expect(regs.decide(a._id, 'reject', 'x', a.version, seedIds.organizerB, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(regs.decide(a._id, 'reject', 'x', a.version, seedIds.finance, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const cur = await regs.load(a._id);
    const removed = await regs.decide(a._id, 'remove', 'رفتار غیرورزشی', cur.version, seedIds.organizer, rid());
    expect(removed.state).toBe('removed');
    expect(removed.history.at(-1)).toMatchObject({ transition: 'remove', note: 'رفتار غیرورزشی' });
    expect((await regs.load(b._id)).state).not.toBe('awaiting_capacity'); // promoted from the waitlist
    const c = await counter(d!);
    expect(c.held + c.confirmed).toBe(1);
  });

  it('only the applicant edits, only known fields, only while not final', async () => {
    const { disciplineIds: [d] } = await solo(4, { autoApprove: false });
    const p = await player();
    const r = await register(d!, p);
    expect(r.state).toBe('awaiting_review');
    await expect(regs.edit(r._id, { formAnswers: { note: 'x' } }, r.version, await player(), rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(regs.edit(r._id, { formAnswers: { other: 'x' } }, r.version, p, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(regs.edit(r._id, { formAnswers: { note: 'x' } }, r.version + 3, p, rid())).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    const e = await regs.edit(r._id, { formAnswers: { note: 'یادداشت تازه' } }, r.version, p, rid());
    expect(e.formAnswers['note']).toBe('یادداشت تازه');
    const ok = await regs.decide(r._id, 'approve', null, e.version, seedIds.organizer, rid());
    expect(ok.state).toBe('confirmed');
    await expect(regs.edit(r._id, { formAnswers: { note: 'late' } }, ok.version, p, rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  });

  it('a registration is visible to its applicant and event staff only; strangers cannot withdraw it', async () => {
    const { disciplineIds: [d] } = await solo(4);
    const p = await player();
    const r = await register(d!, p);
    const stranger = await player();
    expect((await regs.view(r._id, p, rid()))._id).toBe(r._id);
    expect((await regs.view(r._id, seedIds.organizer, rid()))._id).toBe(r._id);
    await expect(regs.view(r._id, stranger, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(regs.view(r._id, seedIds.organizerB, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(regs.listForDiscipline(d!, stranger, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(regs.withdraw(r._id, stranger, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await regs.load(r._id)).state).toBe('confirmed');
    expect((await regs.mine(p)).map((x) => x._id)).toContain(r._id);
    expect(await regs.mine(stranger)).toEqual([]);
  });
});
