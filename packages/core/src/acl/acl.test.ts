import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role, Scope } from '@esp/contracts';
import { testContainer, rid } from '../test/harness.js';
import { seedIds } from '../db/seed.js';

let t: Awaited<ReturnType<typeof testContainer>>;
beforeAll(async () => {
  t = await testContainer({ seed: true });
});
afterAll(async () => {
  await t.drop();
});

describe('contextual ACL (ACL-001..004, chapter 3 acceptance)', () => {
  it('referee of event A cannot read evidence or lobby of event B, and the attempt is audited (AC-17)', async () => {
    expect(await t.acl.can(seedIds.referee, 'event.evidence.read', { type: 'event', id: seedIds.eventA })).toBe(true);
    expect(await t.acl.can(seedIds.referee, 'event.evidence.read', { type: 'event', id: seedIds.eventB })).toBe(false);
    expect(await t.acl.can(seedIds.referee, 'match.lobby.read', { type: 'match', id: seedIds.matchA })).toBe(true);
    expect(await t.acl.can(seedIds.referee, 'match.lobby.read', { type: 'match', id: seedIds.matchB })).toBe(false);
    const requestId = rid();
    await expect(t.acl.require(seedIds.referee, 'match.lobby.read', { type: 'match', id: seedIds.matchB }, requestId)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await t.c.audit.countDocuments({ requestId, outcome: 'denied' })).toBe(1);
  });

  it('is deny-by-default: unknown principals and missing resources are rejected', async () => {
    expect(await t.acl.can('usr_nobody', 'event.read_private', { type: 'event', id: seedIds.eventA })).toBe(false);
    await expect(t.acl.can(seedIds.admin, 'event.manage', { type: 'event', id: 'evt_missing' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('organizer grants inherit from organization to its events and matches, but not to other organizations', async () => {
    expect(await t.acl.can(seedIds.organizer, 'event.manage', { type: 'event', id: seedIds.eventA })).toBe(true);
    expect(await t.acl.can(seedIds.organizer, 'match.manage', { type: 'match', id: seedIds.matchA })).toBe(true);
    expect(await t.acl.can(seedIds.organizer, 'event.manage', { type: 'event', id: seedIds.eventB })).toBe(false);
    expect(await t.acl.can(seedIds.organizerB, 'event.manage', { type: 'event', id: seedIds.eventA })).toBe(false);
  });

  it('reporter can draft news for the event but can never verify or correct results', async () => {
    expect(await t.acl.can(seedIds.reporter, 'news.draft', { type: 'event', id: seedIds.eventA })).toBe(true);
    expect(await t.acl.can(seedIds.reporter, 'match.result.verify', { type: 'match', id: seedIds.matchA })).toBe(false);
    expect(await t.acl.can(seedIds.reporter, 'match.result.correct', { type: 'match', id: seedIds.matchA })).toBe(false);
  });

  it('platform admin does not reach match lobby credentials or event evidence (no ambiguous global role)', async () => {
    expect(await t.acl.can(seedIds.admin, 'acl.grant', { type: 'event', id: seedIds.eventB })).toBe(true);
    expect(await t.acl.can(seedIds.admin, 'match.lobby.read', { type: 'match', id: seedIds.matchA })).toBe(false);
    expect(await t.acl.can(seedIds.admin, 'event.evidence.read', { type: 'event', id: seedIds.eventA })).toBe(false);
  });

  it('revocation is immediate for the next request and bumps aclVersion', async () => {
    const before = (await t.c.principals.findOne({ _id: seedIds.refereeB }))!.aclVersion;
    const grant = (await t.c.grants.findOne({ principalId: seedIds.refereeB, revokedAt: null }))!;
    expect(await t.acl.can(seedIds.refereeB, 'event.evidence.read', { type: 'event', id: seedIds.eventB })).toBe(true);
    await t.acl.revoke(grant._id, { principalId: seedIds.admin, requestId: rid() }, 'test');
    expect(await t.acl.can(seedIds.refereeB, 'event.evidence.read', { type: 'event', id: seedIds.eventB })).toBe(false);
    expect((await t.c.principals.findOne({ _id: seedIds.refereeB }))!.aclVersion).toBe(before + 1);
    expect(await t.c.outbox.countDocuments({ type: 'acl.grant.revoked', 'payload.grantId': grant._id })).toBe(1);
  });

  it('rejects grants in scope types the role does not allow, and expired grants do not count', async () => {
    await expect(t.acl.grant({ principalId: seedIds.player, role: 'referee', scope: { type: 'team', id: seedIds.teamA }, expiresAt: null, reason: null }, { principalId: seedIds.admin, requestId: rid() })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await t.acl.grant({ principalId: seedIds.player, role: 'referee', scope: { type: 'event', id: seedIds.eventB }, expiresAt: new Date(Date.now() - 1000).toISOString(), reason: 'expired' }, { principalId: seedIds.admin, requestId: rid() });
    expect(await t.acl.can(seedIds.player, 'event.evidence.read', { type: 'event', id: seedIds.eventB })).toBe(false);
  });

  it('blocks conflict of interest: a team member cannot judge their own match', async () => {
    await t.acl.grant({ principalId: seedIds.captain, role: 'referee', scope: { type: 'match', id: seedIds.matchA }, expiresAt: null, reason: 'test' }, { principalId: seedIds.admin, requestId: rid() });
    expect(await t.acl.can(seedIds.captain, 'match.result.verify', { type: 'match', id: seedIds.matchA })).toBe(true);
    await expect(t.acl.requireNoConflict(seedIds.captain, { type: 'match', id: seedIds.matchA }, rid())).rejects.toMatchObject({ code: 'CONFLICT_OF_INTEREST' });
    await expect(t.acl.requireNoConflict(seedIds.referee, { type: 'match', id: seedIds.matchA }, rid())).resolves.toBeUndefined();
  });
});

describe('independent second approval (ACL-003)', () => {
  it('requester cannot approve their own request; a different finance officer can; consumption is single-use', async () => {
    const req = await t.approvals.request({ action: 'finance.payout', scope: { type: 'site', id: 'site' }, payload: { organizationId: seedIds.orgA, amountRial: 1000 }, reason: 'prize' }, { principalId: seedIds.finance, requestId: rid() });
    await expect(t.approvals.decide(req._id, { decision: 'approve', reason: 'ok', expectedVersion: 0 }, { principalId: seedIds.finance, requestId: rid() })).rejects.toMatchObject({ code: 'SEPARATION_OF_DUTIES' });
    await expect(t.approvals.decide(req._id, { decision: 'approve', reason: 'ok', expectedVersion: 0 }, { principalId: seedIds.reporter, requestId: rid() })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(t.approvals.decide(req._id, { decision: 'approve', reason: 'ok', expectedVersion: 5 }, { principalId: seedIds.finance2, requestId: rid() })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    const approved = await t.approvals.decide(req._id, { decision: 'approve', reason: 'ok', expectedVersion: 0 }, { principalId: seedIds.finance2, requestId: rid() });
    expect(approved.state).toBe('approved');
    // the approver agreed to 1,000 for orgA: another amount or payee does not pass, and the approval stays usable
    for (const other of [{ organizationId: seedIds.orgA, amountRial: 9000 }, { organizationId: seedIds.orgB, amountRial: 1000 }, { paymentId: 'pay_x', amountRial: 1000 }]) {
      await expect(t.approvals.consume(req._id, 'finance.payout', { type: 'site', id: 'site' }, other, { principalId: seedIds.finance, requestId: rid() })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    }
    expect(await t.c.audit.countDocuments({ action: 'approval.mismatch_blocked', 'target.id': req._id })).toBe(3);
    await expect(t.approvals.consume(req._id, 'finance.refund.large', { type: 'site', id: 'site' }, { organizationId: seedIds.orgA, amountRial: 1000 }, { principalId: seedIds.finance, requestId: rid() })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    const used = await t.approvals.consume(req._id, 'finance.payout', { type: 'site', id: 'site' }, { organizationId: seedIds.orgA, amountRial: 1000 }, { principalId: seedIds.finance, requestId: rid() });
    expect(used.state).toBe('executed');
    await expect(t.approvals.consume(req._id, 'finance.payout', { type: 'site', id: 'site' }, { organizationId: seedIds.orgA, amountRial: 1000 }, { principalId: seedIds.finance, requestId: rid() })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  });

  it('an approval that ran out after the decision can no longer be used', async () => {
    const req = await t.approvals.request({ action: 'finance.payout', scope: { type: 'site', id: 'site' }, payload: { amountRial: 5 }, reason: 'late' }, { principalId: seedIds.finance, requestId: rid() });
    await t.approvals.decide(req._id, { decision: 'approve', reason: 'ok', expectedVersion: 0 }, { principalId: seedIds.finance2, requestId: rid() });
    await t.c.approvals.updateOne({ _id: req._id }, { $set: { expiresAt: new Date(Date.now() - 1000).toISOString() } });
    await expect(t.approvals.consume(req._id, 'finance.payout', { type: 'site', id: 'site' }, { amountRial: 5 }, { principalId: seedIds.finance, requestId: rid() })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect((await t.c.approvals.findOne({ _id: req._id }))!.state).toBe('expired');
  });
});

describe('who may hand out which role (ACL-003)', () => {
  const event = { type: 'event', id: seedIds.eventA } as const;
  const org = { type: 'organization', id: seedIds.orgA } as const;
  const may = (actor: string, role: Role, scope: Scope, principalId: string = seedIds.player) => t.acl.requireGrantable(actor, { principalId, role, scope }, rid()).then(() => 'ok', (e: { code?: string }) => e.code);

  it('an organizer staffs the event but cannot mint a finance officer; an official cannot mint an organizer', async () => {
    expect(await may(seedIds.organizer, 'referee', event)).toBe('ok');
    expect(await may(seedIds.organizer, 'organizer', org)).toBe('ok');
    expect(await may(seedIds.organizer, 'finance_officer', event)).toBe('FORBIDDEN');
    const head = seedIds.captain;
    await t.acl.grant({ principalId: head, role: 'head_referee', scope: event, expiresAt: null, reason: 'test' }, { principalId: seedIds.admin, requestId: rid() });
    expect(await may(head, 'referee', event)).toBe('ok');
    for (const role of ['organizer', 'head_referee', 'finance_officer'] as const) expect(await may(head, role, event)).toBe('FORBIDDEN');
    expect(await may(seedIds.admin, 'finance_officer', event)).toBe('ok');
  });

  it('nobody grants a role to themselves, and the authority must reach the scope', async () => {
    expect(await may(seedIds.organizer, 'referee', event, seedIds.organizer)).toBe('SEPARATION_OF_DUTIES');
    expect(await may(seedIds.admin, 'finance_officer', event, seedIds.admin)).toBe('SEPARATION_OF_DUTIES');
    expect(await may(seedIds.organizerB, 'referee', event)).toBe('FORBIDDEN');
  });
});
