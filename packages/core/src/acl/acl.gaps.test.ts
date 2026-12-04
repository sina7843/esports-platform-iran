import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testContainer, rid, teamDoc } from '../test/harness.js';
import { seedIds } from '../db/seed.js';
import { Acl, type ResourceContext } from './acl.js';
import type { GrantDoc } from '../db/collections.js';

/** Coverage gaps: grant/revoke error paths, side effects, scope resolution and the pure decision function. */
let t: Awaited<ReturnType<typeof testContainer>>;
const actor = () => ({ principalId: seedIds.admin, requestId: rid() });
beforeAll(async () => {
  t = await testContainer({ seed: true });
});
afterAll(async () => {
  await t.drop();
});

const g = (role: GrantDoc['role'], scope: GrantDoc['scope']): GrantDoc => ({ _id: 'grt_x', principalId: 'usr_x', role, scope, grantedBy: 'x', grantedAt: '', expiresAt: null, revokedAt: null, revokedBy: null, reason: null });

describe('Acl.decide (pure)', () => {
  const matchCtx: ResourceContext = { scope: { type: 'match', id: 'm1' }, ancestors: [{ type: 'event', id: 'e1' }, { type: 'organization', id: 'o1' }, { type: 'site', id: 'site' }] };

  it('denies with no grants and returns the authorising grant otherwise', () => {
    expect(Acl.decide([], 'match.lobby.read', matchCtx)).toEqual({ allowed: false });
    const via = g('referee', { type: 'event', id: 'e1' });
    expect(Acl.decide([via], 'match.lobby.read', matchCtx)).toEqual({ allowed: true, via });
  });

  it('an ancestor grant only applies when the role inherits into that scope type', () => {
    // reporter inherits into event only; an event-scoped reporter grant does not reach the match below it
    expect(Acl.decide([g('reporter', { type: 'event', id: 'e1' })], 'news.draft', matchCtx).allowed).toBe(false);
    // a referee of a different event does not reach this match
    expect(Acl.decide([g('referee', { type: 'event', id: 'e2' })], 'match.lobby.read', matchCtx).allowed).toBe(false);
  });

  it('a grant whose role lacks the permission never allows, even with the exact scope', () => {
    expect(Acl.decide([g('player', { type: 'site', id: 'site' })], 'platform.settings', { scope: { type: 'site', id: 'site' }, ancestors: [] }).allowed).toBe(false);
  });

  it('a descendant grant never reaches upward (match referee cannot act on the event)', () => {
    const evCtx: ResourceContext = { scope: { type: 'event', id: 'e1' }, ancestors: [{ type: 'organization', id: 'o1' }, { type: 'site', id: 'site' }] };
    expect(Acl.decide([g('referee', { type: 'match', id: 'm1' })], 'event.evidence.read', evCtx).allowed).toBe(false);
  });
});

describe('resourceContext (ancestors from stored documents)', () => {
  it('resolves match → event → organization → site and lists interested principals', async () => {
    const ctx = await t.acl.resourceContext({ type: 'match', id: seedIds.matchA });
    expect(ctx.ancestors).toEqual([{ type: 'event', id: seedIds.eventA }, { type: 'organization', id: seedIds.orgA }, { type: 'site', id: 'site' }]);
    expect(ctx.interestedPrincipalIds).toEqual(expect.arrayContaining([seedIds.captain, seedIds.player]));
  });

  it('a team without an organization has only the site ancestor; missing team/org/match are NOT_FOUND', async () => {
    await t.c.teams.insertOne(teamDoc('team_gap_free', null, 'GF'));
    expect((await t.acl.resourceContext({ type: 'team', id: 'team_gap_free' })).ancestors).toEqual([{ type: 'site', id: 'site' }]);
    for (const type of ['team', 'organization', 'match'] as const) await expect(t.acl.resourceContext({ type, id: `${type}_missing` })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('an organizer grant on org A does not manage a team of org A it does not own (no inheritance into team)', async () => {
    await t.c.teams.insertOne(teamDoc('team_gap_orga', seedIds.orgA, 'GA'));
    expect(await t.acl.can(seedIds.organizer, 'event.manage', { type: 'event', id: seedIds.eventA })).toBe(true);
    expect(await t.acl.can(seedIds.organizer, 'team.manage', { type: 'team', id: 'team_gap_orga' })).toBe(false);
  });
});

describe('grant / revoke error paths and side effects (ACL-002/004)', () => {
  it('grant to an unknown principal or into a missing scope is refused and leaves no grant', async () => {
    const before = await t.c.grants.countDocuments({});
    await expect(t.acl.grant({ principalId: 'usr_ghost', role: 'referee', scope: { type: 'event', id: seedIds.eventA }, expiresAt: null, reason: null }, actor())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(t.acl.grant({ principalId: seedIds.player, role: 'referee', scope: { type: 'event', id: 'evt_missing' }, expiresAt: null, reason: null }, actor())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await t.c.grants.countDocuments({})).toBe(before);
  });

  it('a duplicate active grant is a CONFLICT; after revocation the same grant can be issued again', async () => {
    const a = await t.acl.grant({ principalId: seedIds.reporter, role: 'reporter', scope: { type: 'event', id: seedIds.eventB }, expiresAt: null, reason: 'gap' }, actor());
    await expect(t.acl.grant({ principalId: seedIds.reporter, role: 'reporter', scope: { type: 'event', id: seedIds.eventB }, expiresAt: null, reason: 'gap' }, actor())).rejects.toMatchObject({ code: 'CONFLICT' });
    await t.acl.revoke(a._id, actor(), 'cycle');
    const b = await t.acl.grant({ principalId: seedIds.reporter, role: 'reporter', scope: { type: 'event', id: seedIds.eventB }, expiresAt: null, reason: 'gap' }, actor());
    expect(b._id).not.toBe(a._id);
  });

  it('grant bumps aclVersion and writes an audit row and an outbox event', async () => {
    const before = (await t.c.principals.findOne({ _id: seedIds.player }))!.aclVersion;
    const req = actor();
    const gr = await t.acl.grant({ principalId: seedIds.player, role: 'reporter', scope: { type: 'event', id: seedIds.eventA }, expiresAt: null, reason: 'gap' }, req);
    expect((await t.c.principals.findOne({ _id: seedIds.player }))!.aclVersion).toBe(before + 1);
    expect(await t.c.audit.findOne({ action: 'acl.grant', 'target.id': gr._id, requestId: req.requestId, actorPrincipalId: seedIds.admin })).toBeTruthy();
    expect(await t.c.outbox.countDocuments({ type: 'acl.grant.created', 'payload.grantId': gr._id })).toBe(1);
  });

  it('revoking twice or an unknown grant is NOT_FOUND, and the second attempt changes nothing', async () => {
    const gr = await t.acl.grant({ principalId: seedIds.captain, role: 'reporter', scope: { type: 'event', id: seedIds.eventA }, expiresAt: null, reason: 'gap' }, actor());
    await t.acl.revoke(gr._id, actor(), 'first');
    const v = (await t.c.principals.findOne({ _id: seedIds.captain }))!.aclVersion;
    await expect(t.acl.revoke(gr._id, actor(), 'second')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(t.acl.revoke('grt_missing', actor(), null)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await t.c.principals.findOne({ _id: seedIds.captain }))!.aclVersion).toBe(v);
    expect((await t.c.grants.findOne({ _id: gr._id }))!.reason).toBe('first');
  });

  it('a grant that has not yet expired authorises, and stops the moment its expiry passes', async () => {
    const soon = new Date(Date.now() + 60_000).toISOString();
    const gr = await t.acl.grant({ principalId: seedIds.refereeB, role: 'referee', scope: { type: 'event', id: seedIds.eventA }, expiresAt: soon, reason: 'gap' }, actor());
    expect(await t.acl.can(seedIds.refereeB, 'event.evidence.read', { type: 'event', id: seedIds.eventA })).toBe(true);
    await t.c.grants.updateOne({ _id: gr._id }, { $set: { expiresAt: new Date(Date.now() - 1).toISOString() } });
    expect(await t.acl.can(seedIds.refereeB, 'event.evidence.read', { type: 'event', id: seedIds.eventA })).toBe(false);
  });

  it('require returns the authorising grant; listForScope excludes revoked grants', async () => {
    const via = await t.acl.require(seedIds.referee, 'match.lobby.read', { type: 'match', id: seedIds.matchA }, rid());
    expect(via).toMatchObject({ principalId: seedIds.referee, role: 'referee', scope: { type: 'event', id: seedIds.eventA } });
    const gr = await t.acl.grant({ principalId: seedIds.organizerB, role: 'reporter', scope: { type: 'event', id: seedIds.eventA }, expiresAt: null, reason: 'gap' }, actor());
    expect((await t.acl.listForScope({ type: 'event', id: seedIds.eventA })).map((x) => x._id)).toContain(gr._id);
    await t.acl.revoke(gr._id, actor(), null);
    expect((await t.acl.listForScope({ type: 'event', id: seedIds.eventA })).map((x) => x._id)).not.toContain(gr._id);
  });

  it('a conflict-of-interest denial is audited', async () => {
    const requestId = rid();
    await expect(t.acl.requireNoConflict(seedIds.player, { type: 'match', id: seedIds.matchA }, requestId)).rejects.toMatchObject({ code: 'CONFLICT_OF_INTEREST' });
    expect(await t.c.audit.countDocuments({ requestId, action: 'acl.conflict_of_interest', outcome: 'denied' })).toBe(1);
    // non-match scopes have no interested parties
    await expect(t.acl.requireNoConflict(seedIds.player, { type: 'event', id: seedIds.eventA }, rid())).resolves.toBeUndefined();
  });

  it('a site-scoped player grant never reaches organizer permissions anywhere', async () => {
    expect(await t.acl.can(seedIds.player, 'event.manage', { type: 'event', id: seedIds.eventA })).toBe(false);
    expect(await t.acl.can(seedIds.player, 'acl.grant', { type: 'site', id: 'site' })).toBe(false);
  });
});
