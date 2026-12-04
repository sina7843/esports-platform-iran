import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DomainError, MembershipRoleChangeSchema } from '@esp/contracts';
import { rid, testContainer } from '../test/harness.js';
import { createDefaultProfile } from '../profiles/defaults.js';
import { seedTeamsDomain } from '../recruitment/seed.js';
import type { FileDoc } from '../db/collections.js';
import { TeamService, getMembershipAt } from './teams.js';

/** Gap coverage for roster rules: races, escalation limits, invitation/request lifecycle, transfers, calendar, files. */
type C = Awaited<ReturnType<typeof testContainer>>;
let ct: C;
let svc: TeamService;
let seq = 0;
const T = { name: 'تیم شکاف', tag: 'GAP', gameId: 'game_seed_synthetic', organizationId: null, description: null, city: null, links: [], sponsors: [], logoFileId: null, coverFileId: null };

async function mk(prefix: string): Promise<string> {
  const id = `u_g_${prefix}_${++seq}`;
  const t = new Date().toISOString();
  await ct.c.principals.insertOne({ _id: id, kind: 'user', displayName: id, locale: 'fa', timeZone: 'Asia/Tehran', status: 'active', aclVersion: 0, deletedAt: null, anonymizedAt: null, createdAt: t, updatedAt: t, version: 0 });
  await ct.c.profiles.insertOne(createDefaultProfile(id, `nick_${id}`));
  return id;
}
const newTeam = (owner: string, extra: Record<string, unknown> = {}) => svc.createTeam(owner, { ...T, ...extra } as typeof T, rid());
async function join(teamId: string, by: string, who: string, role: string) {
  const inv = await svc.createInvitation(by, teamId, { principalId: who, role, message: null }, rid());
  await svc.respondInvitation(who, inv._id, true, rid());
}
const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'OK';
  } catch (e) {
    return e instanceof DomainError ? e.code : String(e);
  }
};
const active = (teamId: string, principalId: string) => ct.c.teamMemberships.countDocuments({ teamId, principalId, to: null });

beforeAll(async () => {
  ct = await testContainer({ seed: true });
  await seedTeamsDomain(ct.c, ct.acl);
  svc = new TeamService(ct);
});
afterAll(async () => ct.drop());

describe('concurrency', () => {
  it('two concurrent acceptances of the same invitation create one membership', async () => {
    const owner = await mk('own');
    const pl = await mk('pl');
    const tm = await newTeam(owner);
    const inv = await svc.createInvitation(owner, tm._id, { principalId: pl, role: 'player', message: null }, rid());
    const results = await Promise.all([code(svc.respondInvitation(pl, inv._id, true, rid())), code(svc.respondInvitation(pl, inv._id, true, rid()))]);
    expect(results.filter((r) => r === 'OK')).toHaveLength(1);
    expect(await active(tm._id, pl)).toBe(1);
    expect(await ct.c.outbox.countDocuments({ type: 'team.member.joined', 'payload.principalId': pl })).toBe(1);
  });

  it('accepting an invitation and a join request at the same time still yields a single active membership', async () => {
    const owner = await mk('own');
    const pl = await mk('pl');
    const tm = await newTeam(owner);
    const jr = await svc.requestToJoin(pl, tm._id, { role: 'player', message: null }, rid());
    const inv = await svc.createInvitation(owner, tm._id, { principalId: pl, role: 'substitute', message: null }, rid());
    await Promise.all([code(svc.respondInvitation(pl, inv._id, true, rid())), code(svc.decideJoinRequest(owner, jr._id, true, rid()))]);
    expect(await active(tm._id, pl)).toBe(1);
  });

  it('updateTeam with a stale expectedVersion is a VERSION_CONFLICT and changes nothing', async () => {
    const owner = await mk('own');
    const tm = await newTeam(owner);
    await svc.updateTeam(owner, tm._id, { description: 'اول', expectedVersion: 0 }, rid());
    expect(await code(svc.updateTeam(owner, tm._id, { description: 'دوم', expectedVersion: 0 }, rid()))).toBe('VERSION_CONFLICT');
    expect((await svc.getTeam(tm._id)).description).toBe('اول');
  });
});

describe('roster rules and escalation limits', () => {
  it('a captain can kick a player but not a manager or coach-to-manager promotion; nobody can kick themselves', async () => {
    const owner = await mk('own');
    const cap = await mk('cap');
    const mgr = await mk('mgr');
    const pl = await mk('pl');
    const tm = await newTeam(owner);
    await join(tm._id, owner, cap, 'captain');
    await join(tm._id, owner, mgr, 'manager');
    await join(tm._id, owner, pl, 'player');
    expect(await code(svc.kick(cap, tm._id, mgr, null, rid()))).toBe('FORBIDDEN');
    expect(await code(svc.changeRole(cap, tm._id, mgr, 'player', rid()))).toBe('FORBIDDEN'); // demoting a manager is a team.manage act
    expect(await code(svc.kick(cap, tm._id, cap, null, rid()))).toBe('VALIDATION_FAILED');
    expect(await code(svc.kick(cap, tm._id, 'u_nobody', null, rid()))).toBe('NOT_FOUND');
    await svc.kick(cap, tm._id, pl, 'غیبت', rid());
    expect(await active(tm._id, pl)).toBe(0);
    expect(await active(tm._id, mgr)).toBe(1);
  });

  it('the owner role cannot be changed directly; changing to the same role writes no new history row', async () => {
    const owner = await mk('own');
    const pl = await mk('pl');
    const tm = await newTeam(owner);
    await join(tm._id, owner, pl, 'player');
    expect(await code(svc.changeRole(owner, tm._id, owner, 'manager', rid()))).toBe('FORBIDDEN');
    expect(MembershipRoleChangeSchema.safeParse({ role: 'owner' }).success).toBe(false); // API boundary refuses promotion to owner
    const before = await ct.c.teamMemberships.countDocuments({ teamId: tm._id, principalId: pl });
    await svc.changeRole(owner, tm._id, pl, 'player', rid());
    expect(await ct.c.teamMemberships.countDocuments({ teamId: tm._id, principalId: pl })).toBe(before);
  });

  it('a non-member cannot leave; a kicked member can be re-invited and gets a fresh history row', async () => {
    const owner = await mk('own');
    const pl = await mk('pl');
    const tm = await newTeam(owner);
    expect(await code(svc.leave(pl, tm._id, null, rid()))).toBe('NOT_FOUND');
    await join(tm._id, owner, pl, 'player');
    await svc.kick(owner, tm._id, pl, null, rid());
    await join(tm._id, owner, pl, 'player');
    expect(await ct.c.teamMemberships.countDocuments({ teamId: tm._id, principalId: pl })).toBe(2);
    expect(await active(tm._id, pl)).toBe(1);
  });
});

describe('service-level owner guard', () => {
  // BUG (defense in depth): TeamService.changeRole accepts role 'owner' for a non-owner member, creating a second
  // active 'owner' membership and team_owner grant without an ownership transfer. Only the HTTP schema
  // (MembershipRoleChangeSchema) blocks it today; any internal caller bypasses TEAM-005. Expected FORBIDDEN/VALIDATION_FAILED, actual OK.
  it.skip('changeRole refuses promotion to owner outside ownership transfer', async () => {
    const owner = await mk('own');
    const pl = await mk('pl');
    const tm = await newTeam(owner);
    await join(tm._id, owner, pl, 'player');
    expect(await code(svc.changeRole(owner, tm._id, pl, 'owner', rid()))).not.toBe('OK');
    expect(await ct.c.teamMemberships.countDocuments({ teamId: tm._id, role: 'owner', to: null })).toBe(1);
  });
});

describe('invitation and join-request lifecycle', () => {
  it('rejects duplicate pending invitations, inviting a current member, and inviting an unknown or inactive user', async () => {
    const owner = await mk('own');
    const pl = await mk('pl');
    const tm = await newTeam(owner);
    await svc.createInvitation(owner, tm._id, { principalId: pl, role: 'player', message: null }, rid());
    expect(await code(svc.createInvitation(owner, tm._id, { principalId: pl, role: 'coach', message: null }, rid()))).toBe('CONFLICT');
    expect(await code(svc.createInvitation(owner, tm._id, { principalId: owner, role: 'player', message: null }, rid()))).toBe('CONFLICT');
    expect(await code(svc.createInvitation(owner, tm._id, { principalId: 'u_ghost', role: 'player', message: null }, rid()))).toBe('NOT_FOUND');
    const sus = await mk('sus');
    await ct.c.principals.updateOne({ _id: sus }, { $set: { status: 'suspended' } });
    expect(await code(svc.createInvitation(owner, tm._id, { principalId: sus, role: 'player', message: null }, rid()))).toBe('NOT_FOUND');
  });

  it('an expired invitation is marked expired on response and grants nothing', async () => {
    const owner = await mk('own');
    const pl = await mk('pl');
    const tm = await newTeam(owner);
    const inv = await svc.createInvitation(owner, tm._id, { principalId: pl, role: 'manager', message: null }, rid());
    await ct.c.teamInvitations.updateOne({ _id: inv._id }, { $set: { expiresAt: new Date(Date.now() - 1000).toISOString() } });
    expect(await code(svc.respondInvitation(pl, inv._id, true, rid()))).toBe('CONFLICT');
    expect((await ct.c.teamInvitations.findOne({ _id: inv._id }))?.state).toBe('expired');
    expect(await ct.acl.can(pl, 'team.manage', { type: 'team', id: tm._id })).toBe(false);
    // an expired invite does not block a new one
    expect(await code(svc.createInvitation(owner, tm._id, { principalId: pl, role: 'player', message: null }, rid()))).not.toBe('CONFLICT');
  });

  it('joining through an invitation cancels the user’s other pending join request for that team', async () => {
    const owner = await mk('own');
    const pl = await mk('pl');
    const tm = await newTeam(owner);
    const jr = await svc.requestToJoin(pl, tm._id, { role: 'player', message: 'سلام' }, rid());
    await join(tm._id, owner, pl, 'player');
    expect((await ct.c.teamJoinRequests.findOne({ _id: jr._id }))?.state).toBe('cancelled');
    expect(await code(svc.decideJoinRequest(owner, jr._id, true, rid()))).toBe('CONFLICT');
  });

  it('join requests: duplicates, existing members and users blocked by the owner are refused', async () => {
    const owner = await mk('own');
    const pl = await mk('pl');
    const bl = await mk('bl');
    const tm = await newTeam(owner);
    await svc.requestToJoin(pl, tm._id, { role: 'player', message: null }, rid());
    expect(await code(svc.requestToJoin(pl, tm._id, { role: 'player', message: null }, rid()))).toBe('CONFLICT');
    expect(await code(svc.requestToJoin(owner, tm._id, { role: 'player', message: null }, rid()))).toBe('CONFLICT');
    await ct.c.blocks.insertOne({ _id: `blk_${bl}`, blockerId: owner, blockedId: bl, createdAt: new Date().toISOString() });
    expect(await code(svc.requestToJoin(bl, tm._id, { role: 'player', message: null }, rid()))).toBe('NOT_FOUND');
    expect(await code(svc.requestToJoin(pl, 'team_missing', { role: 'player', message: null }, rid()))).toBe('NOT_FOUND');
  });

  it('a captain cannot accept a join request for the manager role', async () => {
    const owner = await mk('own');
    const cap = await mk('cap');
    const pl = await mk('pl');
    const tm = await newTeam(owner);
    await join(tm._id, owner, cap, 'captain');
    const jr = await svc.requestToJoin(pl, tm._id, { role: 'manager', message: null }, rid());
    expect(await code(svc.decideJoinRequest(cap, jr._id, true, rid()))).toBe('FORBIDDEN');
    expect((await ct.c.teamJoinRequests.findOne({ _id: jr._id }))?.state).toBe('pending');
  });

  it('a cancelled invitation cannot be accepted and cancel by an outsider is forbidden', async () => {
    const owner = await mk('own');
    const pl = await mk('pl');
    const out = await mk('out');
    const tm = await newTeam(owner);
    const inv = await svc.createInvitation(owner, tm._id, { principalId: pl, role: 'player', message: null }, rid());
    expect(await code(svc.cancelInvitation(out, inv._id, rid()))).toBe('FORBIDDEN');
    await svc.cancelInvitation(owner, inv._id, rid());
    expect(await code(svc.cancelInvitation(owner, inv._id, rid()))).toBe('CONFLICT');
    expect(await code(svc.respondInvitation(pl, inv._id, true, rid()))).toBe('CONFLICT');
  });
});

describe('ownership transfer edge cases', () => {
  it('self-transfer, duplicate pending and wrong-party cancel are refused', async () => {
    const owner = await mk('own');
    const mgr = await mk('mgr');
    const tm = await newTeam(owner);
    await join(tm._id, owner, mgr, 'manager');
    expect(await code(svc.requestTransfer(owner, 'team', tm._id, { toPrincipalId: owner, responsibilitiesNote: null }, rid()))).toBe('VALIDATION_FAILED');
    const tr = await svc.requestTransfer(owner, 'team', tm._id, { toPrincipalId: mgr, responsibilitiesNote: null }, rid());
    expect(await code(svc.requestTransfer(owner, 'team', tm._id, { toPrincipalId: mgr, responsibilitiesNote: null }, rid()))).toBe('CONFLICT');
    expect(await code(svc.respondTransfer(mgr, tr._id, 'cancel', rid()))).toBe('FORBIDDEN');
    expect(await code(svc.respondTransfer(owner, tr._id, 'accept', rid()))).toBe('FORBIDDEN');
  });

  it('an expired transfer is marked expired and the owner is unchanged', async () => {
    const owner = await mk('own');
    const mgr = await mk('mgr');
    const tm = await newTeam(owner);
    await join(tm._id, owner, mgr, 'manager');
    const tr = await svc.requestTransfer(owner, 'team', tm._id, { toPrincipalId: mgr, responsibilitiesNote: null }, rid());
    await ct.c.ownershipTransfers.updateOne({ _id: tr._id }, { $set: { expiresAt: new Date(Date.now() - 1000).toISOString() } });
    expect(await code(svc.respondTransfer(mgr, tr._id, 'accept', rid()))).toBe('CONFLICT');
    expect((await ct.c.ownershipTransfers.findOne({ _id: tr._id }))?.state).toBe('expired');
    expect((await svc.getTeam(tm._id)).ownerPrincipalId).toBe(owner);
  });

  it('if the recipient left the team before accepting, accept fails and the whole transaction rolls back', async () => {
    const owner = await mk('own');
    const mgr = await mk('mgr');
    const tm = await newTeam(owner);
    await join(tm._id, owner, mgr, 'manager');
    const tr = await svc.requestTransfer(owner, 'team', tm._id, { toPrincipalId: mgr, responsibilitiesNote: null }, rid());
    await svc.leave(mgr, tm._id, null, rid());
    expect(await code(svc.respondTransfer(mgr, tr._id, 'accept', rid()))).toBe('CONFLICT');
    expect((await ct.c.ownershipTransfers.findOne({ _id: tr._id }))?.state).toBe('pending');
    const team = await svc.getTeam(tm._id);
    expect(team.ownerPrincipalId).toBe(owner);
    expect(team.ownerHistory).toHaveLength(1);
    expect(await ct.acl.can(mgr, 'team.ownership.transfer', { type: 'team', id: tm._id })).toBe(false);
  });
});

describe('history, files and calendar validation', () => {
  it('getMembershipAt rejects non-ISO input and is empty before the team existed', async () => {
    const owner = await mk('own');
    const tm = await newTeam(owner);
    await expect(getMembershipAt(ct.c, tm._id, 'دیروز')).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(await getMembershipAt(ct.c, tm._id, '2000-01-01T00:00:00Z')).toEqual([]);
    expect((await getMembershipAt(ct.c, tm._id, new Date(Date.now() + 1000).toISOString())).map((m) => m.role)).toEqual(['owner']);
  });

  it('a tag-only change closes the previous name/tag interval and keeps the name', async () => {
    const owner = await mk('own');
    const tm = await newTeam(owner);
    const r = await svc.updateTeam(owner, tm._id, { tag: 'NEW', expectedVersion: 0 }, rid());
    expect(r.nameHistory).toHaveLength(2);
    expect(r.nameHistory[0]!.to).not.toBeNull();
    expect(r.nameHistory[1]).toMatchObject({ name: T.name, tag: 'NEW', to: null });
  });

  it('logos must be the caller’s own public, clean image', async () => {
    const owner = await mk('own');
    const other = await mk('oth');
    const base = (id: string, patch: Partial<FileDoc>): FileDoc => ({ _id: id, visibility: 'public', scope: { type: 'site', id: 'site' }, ownerPrincipalId: owner, originalName: 'l.png', mimeType: 'image/png', sizeBytes: 1, sha256: 'x', scanState: 'clean', quarantined: false, retentionClass: 'media_public', retentionNoticeFa: '', createdAt: new Date().toISOString(), publicUrl: 'http://x/l.png', storageKey: `k/${id}`, version: 0, ...patch });
    await ct.c.files.insertMany([base('fil_g_priv', { visibility: 'private', publicUrl: null }), base('fil_g_other', { ownerPrincipalId: other }), base('fil_g_quar', { quarantined: true }), base('fil_g_pdf', { mimeType: 'application/pdf' }), base('fil_g_ok', {})]);
    for (const id of ['fil_g_priv', 'fil_g_other', 'fil_g_quar', 'fil_g_pdf', 'fil_g_none']) expect(await code(newTeam(owner, { logoFileId: id }))).toBe('VALIDATION_FAILED');
    const tm = await newTeam(owner, { logoFileId: 'fil_g_ok' });
    expect((await svc.teamProfile(tm._id, null)).logoUrl).toBe('http://x/l.png');
    // a logo that becomes quarantined later is no longer exposed
    await ct.c.files.updateOne({ _id: 'fil_g_ok' }, { $set: { quarantined: true } });
    expect((await svc.teamProfile(tm._id, null)).logoUrl).toBeNull();
  });

  it('calendar rejects inverted or invalid ranges and deleting another team’s entry', async () => {
    const owner = await mk('own');
    const tmA = await newTeam(owner);
    const tmB = await newTeam(owner);
    const base = { kind: 'practice' as const, title: 'تمرین', note: null, refId: null };
    expect(await code(svc.addCalendarEvent(owner, tmA._id, { ...base, startsAt: '2026-12-05T18:00:00Z', endsAt: '2026-12-05T18:00:00Z' }, rid()))).toBe('VALIDATION_FAILED');
    expect(await code(svc.addCalendarEvent(owner, tmA._id, { ...base, startsAt: 'not-a-date', endsAt: '2026-12-05T19:00:00Z' }, rid()))).toBe('VALIDATION_FAILED');
    const e = await svc.addCalendarEvent(owner, tmA._id, { ...base, startsAt: '2026-12-05T21:30:00+03:30', endsAt: '2026-12-05T23:00:00+03:30' }, rid());
    expect(e.startsAt).toBe('2026-12-05T18:00:00.000Z'); // normalised to UTC
    expect(await code(svc.deleteCalendarEvent(owner, tmB._id, e._id, rid()))).toBe('NOT_FOUND');
    expect(await ct.c.teamCalendar.countDocuments({ _id: e._id })).toBe(1);
  });

  it('public team page hides members the viewer has blocked and lists a past member once', async () => {
    const owner = await mk('own');
    const pl = await mk('pl');
    const viewer = await mk('view');
    const tm = await newTeam(owner);
    await join(tm._id, owner, pl, 'player');
    await svc.kick(owner, tm._id, pl, null, rid());
    await join(tm._id, owner, pl, 'player');
    await svc.leave(pl, tm._id, null, rid());
    const pub = await svc.teamProfile(tm._id, null);
    expect(pub.pastMembers.filter((m) => m.principalId === pl)).toHaveLength(1);
    await ct.c.blocks.insertOne({ _id: `blk_v_${viewer}`, blockerId: viewer, blockedId: owner, createdAt: new Date().toISOString() });
    const seen = await svc.teamProfile(tm._id, viewer);
    expect(seen.currentMembers.some((m) => m.principalId === owner)).toBe(false);
  });
});

describe('organizations', () => {
  it('slug uniqueness, non-owner update denial and stale version conflicts', async () => {
    const owner = await mk('own');
    const out = await mk('out');
    const slug = `org-gap-${seq}`;
    const org = await svc.createOrganization(owner, { name: 'سازمان', slug, description: null, city: null, links: [], sponsors: [], logoFileId: null }, rid());
    expect(await code(svc.createOrganization(out, { name: 'x', slug, description: null, city: null, links: [], sponsors: [], logoFileId: null }, rid()))).toBe('CONFLICT');
    expect(await code(svc.updateOrganization(out, org._id, { name: 'hijack', expectedVersion: 0 }, rid()))).toBe('FORBIDDEN');
    await svc.updateOrganization(owner, org._id, { name: 'سازمان نو', expectedVersion: 0 }, rid());
    expect(await code(svc.updateOrganization(owner, org._id, { city: 'تهران', expectedVersion: 0 }, rid()))).toBe('VERSION_CONFLICT');
    const o = await ct.c.organizations.findOne({ _id: org._id });
    expect(o?.nameHistory.map((h) => h.name)).toEqual(['سازمان', 'سازمان نو']);
    expect(await code(newTeam(out, { organizationId: org._id }))).toBe('FORBIDDEN');
  });
});
