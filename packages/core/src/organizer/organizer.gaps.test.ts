import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DomainError } from '@esp/contracts';
import { defaultEventConfig } from '../events/defaults.js';
import { rid, testContainer } from '../test/harness.js';
import { createDefaultProfile } from '../profiles/defaults.js';
import { seedIds } from '../db/seed-ids.js';
import type { EventDoc, ParticipationDoc } from '../db/collections.js';
import { TeamService } from '../teams/teams.js';
import { OrganizerService } from './organizer.js';
import { seedOrganizerDomain } from './seed.js';

/** Coverage gaps: application state machine edges, re-approval after revocation, rating math, profile preconditions. */
let ct: Awaited<ReturnType<typeof testContainer>>;
let svc: OrganizerService;
let teams: TeamService;
const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'OK';
  } catch (e) {
    return e instanceof DomainError ? e.code : `ERR:${String(e)}`;
  }
};
const APP = { description: 'برگزارکننده مسابقات دانشگاهی', experience: null, contactPhone: null, documentFileIds: [] as string[] };
const LIMITS = { maxActiveEvents: 3, maxCapacityPerEvent: 64, paidEventsAllowed: true };
let n = 0;

async function mk(prefix: string): Promise<string> {
  const id = `${prefix}_${++n}`;
  const t = new Date().toISOString();
  await ct.c.principals.insertOne({ _id: id, kind: 'user', displayName: id, locale: 'fa', timeZone: 'Asia/Tehran', status: 'active', aclVersion: 0, deletedAt: null, anonymizedAt: null, createdAt: t, updatedAt: t, version: 0 });
  await ct.c.profiles.insertOne(createDefaultProfile(id, `nick_${id}`));
  return id;
}
async function mkOrg(owner: string) {
  n += 1;
  return teams.createOrganization(owner, { name: `سازمان گپ ${n}`, slug: `org-gap${n}`, description: null, city: 'تبریز', links: [], sponsors: [], logoFileId: null }, rid());
}
async function submitted() {
  const owner = await mk('u_gap');
  const org = await mkOrg(owner);
  const a = await svc.submit(owner, { ...APP, organizationId: org._id }, rid());
  return { owner, org, a };
}

beforeAll(async () => {
  ct = await testContainer({ seed: true });
  await seedOrganizerDomain(ct.c, ct.acl);
  svc = new OrganizerService(ct);
  teams = new TeamService(ct);
});
afterAll(async () => ct.drop());

describe('application state machine (ADM-002)', () => {
  it('approve only from under_review and only with level and limits; terminal states accept nothing', async () => {
    const { a } = await submitted();
    expect(await code(svc.review(seedIds.admin, a._id, { action: 'approve', note: 'x', level: 'basic', limits: LIMITS, expectedVersion: 0 }, rid()))).toBe('CONFLICT');
    const r1 = await svc.review(seedIds.admin, a._id, { action: 'start_review', note: 'بررسی', expectedVersion: 0 }, rid());
    expect(await code(svc.review(seedIds.admin, a._id, { action: 'start_review', note: 'again', expectedVersion: r1.version }, rid()))).toBe('CONFLICT');
    expect(await code(svc.review(seedIds.admin, a._id, { action: 'approve', note: 'x', expectedVersion: r1.version }, rid()))).toBe('VALIDATION_FAILED');
    expect(await code(svc.review(seedIds.admin, a._id, { action: 'approve', note: 'x', level: 'basic', expectedVersion: r1.version }, rid()))).toBe('VALIDATION_FAILED');
    expect((await ct.c.organizerApplications.findOne({ _id: a._id }))!.state).toBe('under_review');
    const rej = await svc.review(seedIds.admin, a._id, { action: 'reject', note: 'مدارک ناقص', expectedVersion: r1.version }, rid());
    expect(rej.state).toBe('rejected');
    for (const action of ['request_info', 'start_review', 'reject'] as const) {
      expect(await code(svc.review(seedIds.admin, a._id, { action, note: 'x', expectedVersion: rej.version }, rid()))).toBe('CONFLICT');
    }
    expect(rej.history.map((h) => h.state)).toEqual(['submitted', 'under_review', 'rejected']);
  });

  it('review refuses stale versions and unknown applications; resubmit only from needs_info by the applicant', async () => {
    const { owner, a } = await submitted();
    expect(await code(svc.review(seedIds.admin, a._id, { action: 'request_info', note: 'x', expectedVersion: 5 }, rid()))).toBe('VERSION_CONFLICT');
    expect(await code(svc.review(seedIds.admin, 'oap_missing', { action: 'request_info', note: 'x', expectedVersion: 0 }, rid()))).toBe('NOT_FOUND');
    expect(await code(svc.resubmit(owner, a._id, { note: 'x', expectedVersion: 0 }, rid()))).toBe('CONFLICT'); // still submitted
    const ni = await svc.review(seedIds.admin, a._id, { action: 'request_info', note: 'مدرک بیشتر', expectedVersion: 0 }, rid());
    const other = await mk('u_other');
    expect(await code(svc.resubmit(other, a._id, { note: 'x', expectedVersion: ni.version }, rid()))).toBe('NOT_FOUND'); // not disclosed to others
    expect(await code(svc.resubmit(owner, a._id, { note: 'x', documentFileIds: ['file_missing'], expectedVersion: ni.version }, rid()))).toBe('VALIDATION_FAILED');
    expect((await ct.c.organizerApplications.findOne({ _id: a._id }))!.state).toBe('needs_info');
    expect(await code(svc.queue(owner, undefined, rid()))).toBe('FORBIDDEN');
    expect((await svc.queue(seedIds.admin, 'needs_info', rid())).map((x) => x._id)).toContain(a._id);
  });

  it('concurrent submissions for one organization leave at most one open application', async () => {
    const owner = await mk('u_race');
    const org = await mkOrg(owner);
    await Promise.allSettled(Array.from({ length: 4 }, () => svc.submit(owner, { ...APP, organizationId: org._id }, rid())));
    const open = await ct.c.organizerApplications.countDocuments({ organizationId: org._id, state: { $in: ['submitted', 'needs_info', 'under_review'] } });
    expect(open).toBe(1);
  });
});

describe('re-approval after revocation (ADM-003/004)', () => {
  it('a new approval restores verification, the organizer grant and limits on the existing profile', async () => {
    const { owner, org, a } = await submitted();
    const r1 = await svc.review(seedIds.admin, a._id, { action: 'start_review', note: 'x', expectedVersion: 0 }, rid());
    await svc.review(seedIds.admin, a._id, { action: 'approve', note: 'ok', level: 'basic', limits: LIMITS, expectedVersion: r1.version }, rid());
    await svc.revokeVerification(seedIds.admin, org._id, 'تخلف ثبت‌شده', rid());
    expect(await ct.acl.can(owner, 'event.manage', { type: 'organization', id: org._id })).toBe(false);
    expect(await code(svc.updateProfile(owner, org._id, { intro: 'x', expectedVersion: 0 }, rid()))).toBe('FORBIDDEN');

    const b = await svc.submit(owner, { ...APP, organizationId: org._id }, rid());
    const b1 = await svc.review(seedIds.admin, b._id, { action: 'start_review', note: 'x', expectedVersion: 0 }, rid());
    const trusted = { maxActiveEvents: 10, maxCapacityPerEvent: 256, paidEventsAllowed: true };
    await svc.review(seedIds.admin, b._id, { action: 'approve', note: 'بازگشت', level: 'trusted', limits: trusted, expectedVersion: b1.version }, rid());
    expect(await ct.c.organizerProfiles.countDocuments({ _id: org._id })).toBe(1);
    const p = (await ct.c.organizerProfiles.findOne({ _id: org._id }))!;
    expect(p).toMatchObject({ level: 'trusted', limits: trusted, prizeGuarantee: false });
    expect(p.verified.state).toBe('verified');
    expect(await ct.acl.can(owner, 'event.manage', { type: 'organization', id: org._id })).toBe(true);
    expect(await ct.c.grants.countDocuments({ principalId: owner, role: 'organizer', 'scope.id': org._id, revokedAt: null })).toBe(1);
    await expect(svc.assertCanPublishEvent(org._id, { capacity: 200, paid: true, activeEventsCount: 9 })).resolves.toBeTruthy();
  });

  it('updateProfile and profileForEdit refuse a missing profile; assertCanPublishEvent reports every violated limit', async () => {
    const owner = await mk('u_np');
    const org = await mkOrg(owner);
    expect(await code(svc.profileForEdit(owner, org._id, rid()))).not.toBe('OK');
    const { org: ok } = await (async () => {
      const s = await submitted();
      const r = await svc.review(seedIds.admin, s.a._id, { action: 'start_review', note: 'x', expectedVersion: 0 }, rid());
      await svc.review(seedIds.admin, s.a._id, { action: 'approve', note: 'x', level: 'basic', limits: { maxActiveEvents: 1, maxCapacityPerEvent: 8, paidEventsAllowed: false }, expectedVersion: r.version }, rid());
      return s;
    })();
    const err = (await svc.assertCanPublishEvent(ok._id, { capacity: 9, paid: true, activeEventsCount: 1 }).catch((e: unknown) => e)) as DomainError;
    expect(err.code).toBe('PRECONDITION_FAILED');
    expect((err.details as { violations: string[] }).violations.sort()).toEqual(['maxActiveEvents', 'maxCapacityPerEvent', 'paidEventsAllowed']);
    // boundary: exactly at the capacity limit is allowed
    await expect(svc.assertCanPublishEvent(ok._id, { capacity: 8, paid: false, activeEventsCount: 0 })).resolves.toBeTruthy();
  });
});

describe('rating summary math (ADM-010)', () => {
  it('average is rounded to two decimals over visible ratings and the distribution covers 1..5', async () => {
    const orgId = `org_rate_${++n}`;
    const t = new Date().toISOString();
    const scores = [4, 5, 5];
    await ct.c.organizerRatings.insertMany(scores.map((score, i) => ({ _id: `orr_g${n}_${i}`, organizationId: orgId, eventId: `evt_r${i}`, principalId: `u_r${n}_${i}`, score, comment: null, state: 'visible' as const, moderation: null, createdAt: t, version: 0 })));
    await ct.c.organizerRatings.insertOne({ _id: `orr_g${n}_h`, organizationId: orgId, eventId: 'evt_rh', principalId: `u_r${n}_h`, score: 1, comment: null, state: 'hidden', moderation: null, createdAt: t, version: 0 });
    const s = await svc.ratingSummary(orgId);
    expect(s).toEqual({ count: 3, average: 4.67, distribution: { '1': 0, '2': 0, '3': 0, '4': 1, '5': 2 } });
    expect(await svc.ratingSummary('org_nobody')).toEqual({ count: 0, average: null, distribution: { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0 } });
  });

  it('a rating for an event of another organizer is NOT_FOUND; moderation of an unknown rating is NOT_FOUND', async () => {
    const owner = await mk('u_ro');
    const org = await mkOrg(owner);
    const t = new Date().toISOString();
    const e: EventDoc = { _id: `evt_g${++n}`, slug: `evt-g${n}`, name: 'x', organizerOrgId: 'org_someone_else', visibility: 'public', state: 'finished', timeZone: 'Asia/Tehran', startsAt: t, endsAt: null, rulesSnapshot: null, config: defaultEventConfig(), createdBy: 'x', createdAt: t, updatedAt: t, version: 0 };
    await ct.c.events.insertOne(e);
    const pl = await mk('u_rp');
    await ct.c.participations.insertOne({ _id: `ptc_g${n}`, eventId: e._id, disciplineId: 'd', kind: 'team', snapshot: { displayName: 'T', teamId: null, roster: [{ principalId: pl, displayName: 'x', role: 'player' }] }, acceptedRules: null, registrationState: 'confirmed', createdAt: t, updatedAt: t, version: 0 } as unknown as ParticipationDoc);
    expect(await code(svc.rate(pl, org._id, { eventId: e._id, score: 5, comment: null }, rid()))).toBe('NOT_FOUND');
    expect(await code(svc.moderate(seedIds.admin, 'orr_missing', 'hide', 'دلیل کافی', rid()))).toBe('NOT_FOUND');
    expect(await code(svc.moderationList(pl, {}, rid()))).toBe('FORBIDDEN');
  });
});
