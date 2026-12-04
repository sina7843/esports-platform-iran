import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testContainer, rid } from '../test/harness.js';
import { clause, preparePublishable } from '../test/esp03-fixture.js';
import { seedIds } from '../db/seed-ids.js';
import { newId } from '../ids.js';
import { EventsService } from './events.js';

/** Coverage gaps: edit freezing, validation at the service boundary, publication gate details, visibility, scheduling failures. */
let t: Awaited<ReturnType<typeof testContainer>>;
let ev: EventsService;
let pkg: string;
beforeAll(async () => {
  t = await testContainer({ seed: true });
  ev = new EventsService(t);
  pkg = await preparePublishable(t, [clause('roster.min', 1)]);
});
afterAll(async () => {
  await t.drop();
});

const hour = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
function eventInput(over: Record<string, unknown> = {}) {
  return { organizerOrgId: seedIds.orgA, name: 'رویداد آزمایشی (TEST ONLY)', slug: `gap-${newId().toLowerCase()}`, visibility: 'public' as const, timeZone: 'Asia/Tehran', startsAt: hour(3), endsAt: null, description: null, posterFileId: null, presence: 'hybrid' as const, regions: [], language: 'fa' as const, contact: null, rated: false, prizes: [], refundPolicy: null, cancellationTerms: 'TEST ONLY', disputeTerms: 'TEST ONLY', isTemplate: false, seasonId: null, ...over } as Parameters<EventsService['create']>[0];
}
function disciplineInput(over: Record<string, unknown> = {}) {
  return {
    name: 'D', gameId: 'game_seed_synthetic', gameVersion: 'test', platform: 'pc', mode: '5v5', rulesPackageId: pkg, participantKind: 'player', capacity: 8, minParticipants: 0, feeRial: 0,
    registrationOpensAt: null, registrationClosesAt: hour(1), lateRegistrationUntil: null, editDeadline: null, withdrawalDeadline: null, paymentWindowMinutes: 30,
    autoApprove: true, quotas: [], formFields: [], requiredDocuments: [], checkin: null, seasonChangeCap: null, presence: 'online', regions: [], ...over,
  } as Parameters<EventsService['addDiscipline']>[1];
}
async function draft(eventOver: Record<string, unknown> = {}, discOver: Record<string, unknown> = {}) {
  const e = await ev.create(eventInput(eventOver), seedIds.organizer, rid());
  const d = await ev.addDiscipline(e._id, disciplineInput(discOver), seedIds.organizer, rid());
  return { e, d };
}
const fresh = async (id: string) => (await t.c.events.findOne({ _id: id }))!;

describe('create and edit (EVT-001/005)', () => {
  it('another organization cannot create an event for org A; a used slug is a CONFLICT', async () => {
    await expect(ev.create(eventInput(), seedIds.organizerB, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const e = await ev.create(eventInput(), seedIds.organizer, rid());
    expect(e.state).toBe('draft');
    expect(e.config.language).toBe('fa');
    await expect(ev.create(eventInput({ slug: e.slug }), seedIds.organizer, rid())).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('load resolves by id or slug and refuses unknown events', async () => {
    const e = await ev.create(eventInput(), seedIds.organizer, rid());
    expect((await ev.load(e.slug))._id).toBe(e._id);
    await expect(ev.load('evt_missing')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('update needs the current version and keeps Persian text intact; a slug clash on update is a CONFLICT', async () => {
    const a = await ev.create(eventInput(), seedIds.organizer, rid());
    const b = await ev.create(eventInput(), seedIds.organizer, rid());
    const u = await ev.update(a._id, { name: 'لیگ «پاییزه» ۱۴۰۵ — مرحله‌ی اول', expectedVersion: 0 }, seedIds.organizer, rid());
    expect(u.name).toBe('لیگ «پاییزه» ۱۴۰۵ — مرحله‌ی اول');
    expect(u.version).toBe(1);
    await expect(ev.update(a._id, { name: 'stale', expectedVersion: 0 }, seedIds.organizer, rid())).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    await expect(ev.update(a._id, { slug: b.slug, expectedVersion: 1 }, seedIds.organizer, rid())).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await fresh(a._id)).slug).toBe(a.slug);
  });

  it('after publication only presentation fields change; the blocked fields are reported', async () => {
    const { e } = await draft();
    const pub = await ev.publish(e._id, seedIds.organizer, rid());
    const err = await ev.update(e._id, { name: 'new', startsAt: hour(5), expectedVersion: pub.version }, seedIds.organizer, rid()).catch((x: unknown) => x);
    expect(err).toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect((err as { details: { blocked: string[] } }).details.blocked.sort()).toEqual(['name', 'startsAt']);
    const ok = await ev.update(e._id, { description: 'توضیحات تازه', expectedVersion: pub.version }, seedIds.organizer, rid());
    expect(ok.config.description).toBe('توضیحات تازه');
    expect(ok.name).toBe(e.name);
  });
});

describe('discipline validation (EVT-002, REG-005)', () => {
  it.each([
    ['minimum participants above capacity', { capacity: 4, minParticipants: 5 }],
    ['reserved quotas above capacity', { capacity: 4, quotas: [{ kind: 'invite', size: 3, ref: null }, { kind: 'qualifier', size: 2, ref: null }] }],
    ['empty registration window', { registrationOpensAt: '2030-01-01T10:00:00.000Z', registrationClosesAt: '2030-01-01T10:00:00.000Z' }],
    ['late registration ending before the regular window', { registrationClosesAt: hour(2), lateRegistrationUntil: hour(1) }],
    ['min_members check-in without a count', { checkin: { opensMinutesBefore: 60, closesMinutesBefore: 10, graceMinutes: 0, policy: 'min_members', minMembers: null } }],
  ])('refuses %s', async (_label, over) => {
    const e = await ev.create(eventInput(), seedIds.organizer, rid());
    await expect(ev.addDiscipline(e._id, disciplineInput(over), seedIds.organizer, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(await t.c.disciplines.countDocuments({ eventId: e._id })).toBe(0);
  });

  it('a public quota does not count as reserved capacity', async () => {
    const e = await ev.create(eventInput(), seedIds.organizer, rid());
    const d = await ev.addDiscipline(e._id, disciplineInput({ capacity: 4, quotas: [{ kind: 'public', size: 4, ref: null }, { kind: 'invite', size: 4, ref: null }] }), seedIds.organizer, rid());
    expect(d.config.quotas).toHaveLength(2);
  });

  it('updateDiscipline validates the merged config, checks the version and freezes after publication', async () => {
    const { e, d } = await draft({}, { minParticipants: 4, capacity: 8 });
    await expect(ev.updateDiscipline(d._id, { capacity: 3, expectedVersion: 0 }, seedIds.organizer, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(ev.updateDiscipline(d._id, { capacity: 16, expectedVersion: 7 }, seedIds.organizer, rid())).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    await expect(ev.updateDiscipline(d._id, { capacity: 16, expectedVersion: 0 }, seedIds.organizerB, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const u = await ev.updateDiscipline(d._id, { capacity: 16, name: 'بخش انفرادی', expectedVersion: 0 }, seedIds.organizer, rid());
    expect(u).toMatchObject({ name: 'بخش انفرادی', version: 1 });
    expect(u.config).toMatchObject({ capacity: 16, minParticipants: 4 });
    await ev.publish(e._id, seedIds.organizer, rid());
    await expect(ev.updateDiscipline(d._id, { capacity: 32, expectedVersion: 1 }, seedIds.organizer, rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    await expect(ev.addDiscipline(e._id, disciplineInput(), seedIds.organizer, rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    await expect(ev.updateDiscipline('dsc_missing', { expectedVersion: 0 }, seedIds.organizer, rid())).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('stage graph (STG-001/006)', () => {
  it('refuses dependencies on later or foreign stages, factor links without factor and duplicate order', async () => {
    const { d } = await draft();
    const other = await draft();
    const s1 = await ev.addStage(d._id, { name: 'A', order: 1, format: 'swiss', presence: 'online', dependsOnStageIds: [], links: [] }, seedIds.organizer, rid());
    const foreign = await ev.addStage(other.d._id, { name: 'F', order: 1, format: 'swiss', presence: 'online', dependsOnStageIds: [], links: [] }, seedIds.organizer, rid());
    const base = { name: 'B', format: 'single_elim' as const, presence: 'offline' as const };
    await expect(ev.addStage(d._id, { ...base, order: 1, dependsOnStageIds: [], links: [] }, seedIds.organizer, rid())).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(ev.addStage(d._id, { ...base, order: 0, dependsOnStageIds: [s1._id], links: [] }, seedIds.organizer, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' }); // depends on a later stage
    await expect(ev.addStage(d._id, { ...base, order: 2, dependsOnStageIds: [foreign._id], links: [] }, seedIds.organizer, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(ev.addStage(d._id, { ...base, order: 2, dependsOnStageIds: [], links: [{ fromStageId: foreign._id, kind: 'qualifier', slots: 2, points: 'carry', factor: null }] }, seedIds.organizer, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(ev.addStage(d._id, { ...base, order: 2, dependsOnStageIds: [s1._id], links: [{ fromStageId: s1._id, kind: 'qualifier', slots: 2, points: 'factor', factor: null }] }, seedIds.organizer, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(await t.c.stages.countDocuments({ disciplineId: d._id })).toBe(1);
    await expect(ev.canStartStage('stg_missing')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await ev.canStartStage(s1._id)).toEqual({ ok: true, waitingFor: [], exception: false });
  });
});

describe('publication gate details (EVT-005/007, FIN-006, ADM-004)', () => {
  it('reports prize, refund, registration window and organizer limit problems', async () => {
    const { e } = await draft(
      { prizes: [{ key: 'p1', title: 'جایزه', kind: 'cash', amountRial: 0, description: null, responsible: null, responsibleName: null }] },
      { feeRial: 500_000, capacity: 20_000, registrationClosesAt: hour(2) },
    );
    // adding a discipline that closes after the start is refused, so the window breaks by moving the start earlier
    await ev.update(e._id, { startsAt: hour(1), expectedVersion: e.version }, seedIds.organizer, rid());
    const chk = await ev.publishCheck(e._id);
    expect(chk.ok).toBe(false);
    const codes = chk.problems.map((p) => p.code);
    expect(codes).toEqual(expect.arrayContaining(['prize_amount', 'prize_responsible', 'refund_policy', 'registration_window', 'organizer']));
    await expect(ev.publish(e._id, seedIds.organizer, rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect((await fresh(e._id)).state).toBe('draft');
  });

  it('a missing or unpublished rules package and a package for another game are refused', async () => {
    const none = await draft({}, { rulesPackageId: null });
    expect((await ev.publishCheck(none.e._id)).problems).toContainEqual(expect.objectContaining({ code: 'rules', ref: none.d._id }));
    const other = await draft({}, { rulesPackageId: 'rpk_does_not_exist' });
    expect((await ev.publishCheck(other.e._id)).problems).toContainEqual(expect.objectContaining({ code: 'rules' }));
    const src = (await t.c.rulesPackages.findOne({ _id: pkg }))!;
    const foreignPkg = newId('rpk');
    await t.c.rulesPackages.insertOne({ ...src, _id: foreignPkg, gameId: 'game_other', versionLabel: foreignPkg });
    const foreign = await draft({}, { rulesPackageId: foreignPkg });
    expect((await ev.publishCheck(foreign.e._id)).problems).toContainEqual(expect.objectContaining({ code: 'rules', message: expect.stringContaining('another game') }));
  });

  it('publishing needs event.publish authority and freezes per-quota counters plus a price list for paid entry', async () => {
    const { e, d } = await draft(
      { refundPolicy: { beforeDeadlinePercent: 100, afterDeadlinePercent: 50, onEventCancelPercent: 100, onDisqualificationPercent: 0, text: 'TEST ONLY' } },
      { capacity: 10, feeRial: 250_000, quotas: [{ kind: 'invite', size: 3, ref: null }, { kind: 'organization', size: 2, ref: null }] },
    );
    await expect(ev.publish(e._id, seedIds.organizerB, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(ev.publish(e._id, seedIds.player, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const pub = await ev.publish(e._id, seedIds.organizer, rid());
    expect(pub.state).toBe('published');
    const counters = await t.c.capacityCounters.find({ disciplineId: d._id }).toArray();
    const cap = Object.fromEntries(counters.map((c) => [c.quotaKind, c.capacity]));
    expect(cap).toEqual({ public: 5, invite: 3, organization: 2 });
    expect(counters.every((c) => c.held === 0 && c.confirmed === 0)).toBe(true);
    const prl = await t.c.priceLists.find({ productKey: `entry:${d._id}` }).toArray();
    expect(prl).toHaveLength(1);
    expect(prl[0]).toMatchObject({ amountRial: 250_000, feeBps: 0 });
    expect(await t.c.outbox.countDocuments({ type: 'competition.event.published', 'aggregate.id': e._id })).toBe(1);
    // a second publish is refused by the state gate and changes nothing
    await expect(ev.publish(e._id, seedIds.organizer, rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(await t.c.capacityCounters.countDocuments({ disciplineId: d._id })).toBe(3);
    expect(await t.c.outbox.countDocuments({ type: 'competition.event.published', 'aggregate.id': e._id })).toBe(1);
  });
});

describe('visibility (EVT-003)', () => {
  it('drafts are staff-only; link_only needs the exact token; private shows to staff and registrants only', async () => {
    const pubE = await draft();
    const draftDoc = await fresh(pubE.e._id);
    expect(await ev.canView(draftDoc, null, null)).toBe(false);
    expect(await ev.canView(draftDoc, seedIds.player, null)).toBe(false);
    expect(await ev.canView(draftDoc, seedIds.organizer, null)).toBe(true);
    await ev.publish(pubE.e._id, seedIds.organizer, rid());
    expect(await ev.canView(await fresh(pubE.e._id), null, null)).toBe(true);

    const link = await draft({ visibility: 'link_only' });
    const l = await ev.publish(link.e._id, seedIds.organizer, rid());
    expect(l.config.linkToken).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(await ev.canView(l, null, 'wrong-token')).toBe(false);
    expect(await ev.canView(l, null, '')).toBe(false);
    expect(await ev.canView(l, null, l.config.linkToken)).toBe(true);
    expect(await ev.canView(l, seedIds.organizer, null)).toBe(true);

    const priv = await draft({ visibility: 'private' });
    const p = await ev.publish(priv.e._id, seedIds.organizer, rid());
    expect(p.config.linkToken).toBeNull();
    expect(await ev.canView(p, null, null)).toBe(false);
    expect(await ev.canView(p, seedIds.player, null)).toBe(false);
    expect(await ev.canView(p, seedIds.organizerB, null)).toBe(false);
    await t.c.registrations.insertOne({ _id: newId('reg'), eventId: p._id, disciplineId: priv.d._id, applicantPrincipalId: seedIds.player, roster: [] } as never);
    expect(await ev.canView(p, seedIds.player, null)).toBe(true);
  });
});

describe('scheduling (EVT-006)', () => {
  it('refuses past times, stale versions and unauthorised schedulers', async () => {
    const { e } = await draft();
    await expect(ev.schedule(e._id, new Date(Date.now() - 1000).toISOString(), 0, seedIds.organizer, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(ev.schedule(e._id, hour(1), 99, seedIds.organizer, rid())).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    await expect(ev.schedule(e._id, hour(1), 0, seedIds.organizerB, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await fresh(e._id)).config.publishAt).toBeNull();
  });

  it('a scheduled event whose gate breaks before it is due stays draft, is cleared and audited as failed', async () => {
    const { e } = await draft();
    const cur = await fresh(e._id);
    await ev.schedule(e._id, new Date(Date.now() + 60_000).toISOString(), cur.version, seedIds.organizer, rid());
    await t.c.events.updateOne({ _id: e._id }, { $set: { 'config.disputeTerms': null } });
    const out = await ev.publishDue(new Date(Date.now() + 120_000));
    expect(out.published).not.toContain(e._id);
    const failed = out.failed.find((f) => f.eventId === e._id);
    expect(failed).toBeTruthy();
    expect(JSON.stringify(failed!.problems)).toContain('dispute_terms');
    const after = await fresh(e._id);
    expect(after.state).toBe('draft');
    expect(after.config.publishAt).toBeNull();
    expect(await t.c.audit.countDocuments({ action: 'event.schedule.failed', 'target.id': e._id, outcome: 'failed' })).toBe(1);
    // the cleared schedule is not retried
    expect((await ev.publishDue(new Date(Date.now() + 240_000))).failed.some((f) => f.eventId === e._id)).toBe(false);
  });
});

describe('entry codes and cancellation (REG-005, 15.5)', () => {
  it('entry codes are bounded per request, unique and upper-case alphanumeric', async () => {
    const { d } = await draft();
    const input = { quotaKind: 'invite' as const, holderKey: null, maxUses: 1, expiresAt: null };
    await expect(ev.createEntryCodes(d._id, input, 0, seedIds.organizer, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(ev.createEntryCodes(d._id, input, 501, seedIds.organizer, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(ev.createEntryCodes(d._id, input, 1, seedIds.organizerB, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(ev.createEntryCodes('dsc_missing', input, 1, seedIds.organizer, rid())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const codes = await ev.createEntryCodes(d._id, input, 50, seedIds.organizer, rid());
    expect(new Set(codes.map((c) => c._id)).size).toBe(50);
    for (const c of codes) expect(c._id).toMatch(/^[A-Z0-9]{8}$/);
    expect(await t.c.entryCodes.countDocuments({ disciplineId: d._id })).toBe(50);
  });

  it('cancellation without a decided approval is refused and leaves the event untouched', async () => {
    const { e } = await draft();
    await expect(ev.cancel(e._id, 'apr_missing', 'reason', seedIds.organizer, rid())).rejects.toBeTruthy();
    const appr = await t.approvals.request({ action: 'event.cancel', scope: { type: 'event', id: e._id }, payload: {}, reason: 'venue lost' }, { principalId: seedIds.organizer, requestId: rid() });
    await expect(ev.cancel(e._id, appr._id, 'venue lost', seedIds.organizer, rid())).rejects.toBeTruthy(); // still pending
    expect((await fresh(e._id)).state).toBe('draft');
    expect(await t.c.outbox.countDocuments({ type: 'competition.event.cancelled', 'aggregate.id': e._id })).toBe(0);
    await t.approvals.decide(appr._id, { decision: 'approve', reason: 'confirmed', expectedVersion: 0 }, { principalId: seedIds.admin, requestId: rid() });
    await expect(ev.cancel(e._id, appr._id, 'venue lost', seedIds.organizerB, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const c = await ev.cancel(e._id, appr._id, 'venue lost', seedIds.organizer, rid());
    expect(c.state).toBe('cancelled');
    const msg = await t.c.outbox.findOne({ type: 'competition.event.cancelled', 'aggregate.id': e._id });
    expect(msg!.payload).toMatchObject({ refundPercent: 100, reason: 'venue lost' });
    // the approval is single-use
    await expect(ev.cancel(e._id, appr._id, 'again', seedIds.organizer, rid())).rejects.toBeTruthy();
  });
});

describe('date order and frozen fields (EVT-001/005)', () => {
  it('end before start is refused on create and on update against the stored start/end', async () => {
    await expect(ev.create(eventInput({ startsAt: hour(5), endsAt: hour(4) }), seedIds.organizer, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const e = await ev.create(eventInput({ startsAt: hour(3), endsAt: hour(6) }), seedIds.organizer, rid());
    await expect(ev.update(e._id, { endsAt: hour(2), expectedVersion: 0 }, seedIds.organizer, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(ev.update(e._id, { startsAt: hour(7), expectedVersion: 0 }, seedIds.organizer, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const ok = await ev.update(e._id, { startsAt: hour(4), expectedVersion: 0 }, seedIds.organizer, rid());
    expect(ok.endsAt).toBe(e.endsAt);
  });

  it('a discipline whose registration closes after the event start, or whose check-in closes before it opens, is refused', async () => {
    const e = await ev.create(eventInput({ startsAt: hour(3) }), seedIds.organizer, rid());
    await expect(ev.addDiscipline(e._id, disciplineInput({ registrationClosesAt: hour(4) }), seedIds.organizer, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(ev.addDiscipline(e._id, disciplineInput({ checkin: { opensMinutesBefore: 10, closesMinutesBefore: 30, graceMinutes: 0, policy: 'captain', minMembers: null } }), seedIds.organizer, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('a published event reports the blocked and allowed fields', async () => {
    const { e } = await draft();
    const pub = await ev.publish(e._id, seedIds.organizer, rid());
    await expect(ev.update(e._id, { name: 'نام تازه', description: 'ok', expectedVersion: pub.version }, seedIds.organizer, rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', details: { blocked: ['name'], allowed: ['description', 'posterFileId', 'contact'] } });
    expect((await ev.update(e._id, { contact: 'info@example.test', expectedVersion: pub.version }, seedIds.organizer, rid())).config.contact).toBe('info@example.test');
  });
});
