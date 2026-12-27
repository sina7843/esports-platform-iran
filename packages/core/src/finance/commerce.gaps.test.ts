import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testContainer, rid } from '../test/harness.js';
import { clause, openEvent, preparePublishable } from '../test/esp03-fixture.js';
import { seedIds } from '../db/seed-ids.js';
import { CommerceService } from './commerce.js';
import { PaymentsService } from './payments.js';
import type { DevGatewayAdapter } from '../adapters/devGateway.js';

let t: Awaited<ReturnType<typeof testContainer>>;
let com: CommerceService;
let pay: PaymentsService;
let gw: DevGatewayAdapter;
let pkg: string;
beforeAll(async () => {
  t = await testContainer({ seed: true });
  com = new CommerceService(t);
  pay = new PaymentsService(t);
  gw = t.adapters.payment as unknown as DevGatewayAdapter;
  pkg = await preparePublishable(t, [clause('roster.min', 1)]);
});
afterAll(async () => {
  await t.drop();
});

async function paid(orderId: string, payer: string) {
  const { payment } = await pay.pay(orderId, payer, 'http://localhost/r', rid());
  await pay.handleCallback((await gw.settle(payment.gatewayRef!, 'success'))!, rid());
  await t.consumer.drain();
}
const past = () => new Date(Date.now() - 1000).toISOString();
async function evidence() {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 5)]);
  return (await t.files.upload({ data: png, originalName: 'transfer.png', declaredMime: 'image/png', visibility: 'private', scope: { type: 'site', id: 'site' }, retentionClass: 'dispute_evidence' }, { principalId: seedIds.admin, requestId: rid() }))._id;
}
async function approved(amountRial: number) {
  const a = await t.approvals.request({ action: 'finance.payout', scope: { type: 'site', id: 'site' }, payload: { organizationId: seedIds.orgB, amountRial }, reason: 'settlement' }, { principalId: seedIds.finance, requestId: rid() });
  await t.approvals.decide(a._id, { decision: 'approve', reason: 'checked', expectedVersion: 0 }, { principalId: seedIds.finance2, requestId: rid() });
  return a._id;
}
/** Credits an organizer payable directly through the ledger (as a paid entry order would). */
async function owe(orgId: string, amount: number) {
  await t.dbh.withTransaction((s) => pay.ledger.post({ lines: [{ account: 'cash:psp:dev-gateway', amountRial: amount }, { account: `payable:organization:${orgId}`, amountRial: -amount }], kind: 'payment', refs: { test: 'owe' }, reason: null, createdBy: 'test' }, s));
}
const discountInput = (code: string, over: Record<string, unknown> = {}) => ({ code, kind: 'percent' as const, value: 10, appliesTo: ['entry' as const], maxUses: 10, validFrom: null, validTo: null, ...over });

describe('discount administration', () => {
  it('only platform settings may create discounts; percent > 100 is rejected; duplicate codes conflict', async () => {
    await expect(com.createDiscount(discountInput('GAPFIN'), seedIds.finance, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(com.createDiscount(discountInput('GAP101', { value: 101 }), seedIds.admin, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const d = await com.createDiscount(discountInput('GAPOK'), seedIds.admin, rid());
    expect([d._id, d.used]).toEqual(['GAPOK', 0]);
    await expect(com.createDiscount(discountInput('GAPOK', { value: 50 }), seedIds.admin, rid())).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await t.c.discounts.findOne({ _id: 'GAPOK' }))!.value).toBe(10);
    expect(await t.c.audit.countDocuments({ action: 'finance.discount.create', 'target.id': 'GAPOK' })).toBe(1);
  });
});

describe('subscriptions: idempotent activation', () => {
  it('a replayed paid event for the same order extends the period only once; pending subscriptions grant no features', async () => {
    await com.createPriceVersion({ productKey: 'subscription:player_pro', kind: 'subscription', amountRial: 500_000, feeBps: 0, effectiveFrom: past() }, seedIds.admin, rid());
    const { subscription, orderId } = await com.subscribe('player_pro', seedIds.captain, false, null, seedIds.captain, rid());
    expect(await com.hasFeature(seedIds.captain, 'profile_highlight')).toBe(false);
    await paid(orderId, seedIds.captain);
    const first = (await t.c.subscriptions.findOne({ _id: subscription._id }))!;
    expect(first.state).toBe('active');
    await com.onSubscriptionPaid(subscription._id, orderId);
    await com.onSubscriptionPaid(subscription._id, orderId);
    const again = (await t.c.subscriptions.findOne({ _id: subscription._id }))!;
    expect(again.periodEnd).toBe(first.periodEnd);
    expect(again.version).toBe(first.version);
    // an order that does not belong to the subscription cannot extend it
    await com.onSubscriptionPaid(subscription._id, 'ord_foreign');
    expect((await t.c.subscriptions.findOne({ _id: subscription._id }))!.periodEnd).toBe(first.periodEnd);
  });

  it('cancel on an unknown subscription is NOT_FOUND; cancelling an active one keeps the paid period', async () => {
    await expect(com.cancelSubscription('sbs_missing', seedIds.captain, rid())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const s = (await t.c.subscriptions.findOne({ 'holder.ref': seedIds.captain, state: 'active' }))!;
    const c = await com.cancelSubscription(s._id, seedIds.captain, rid());
    expect([c.state, c.autoRenew, c.periodEnd]).toEqual(['active', false, s.periodEnd]);
    expect(await com.hasFeature(seedIds.captain, 'profile_highlight')).toBe(true);
  });
});

describe('tickets (FIN-001)', () => {
  it('ticket sales need a configured price and an offline/hybrid event', async () => {
    const { eventId } = await openEvent(t, { packageId: pkg, disciplines: [{ name: 'A', participantKind: 'player', capacity: 2 }] });
    await expect(com.buyTickets(eventId, 1, seedIds.player, rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    await expect(com.buyTickets('evt_missing', 1, seedIds.player, rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    await expect(com.configureTickets(eventId, 10, 10_000, seedIds.organizerB, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await t.c.events.updateOne({ _id: eventId }, { $set: { 'config.presence': 'online' } });
    await expect(com.configureTickets(eventId, 10, 10_000, seedIds.organizer, rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  });

  it('a price change creates a new version and later orders use it; the total is price x quantity', async () => {
    const { eventId } = await openEvent(t, { packageId: pkg, disciplines: [{ name: 'B', participantKind: 'player', capacity: 2 }] });
    await com.configureTickets(eventId, 10, 40_000, seedIds.organizer, rid());
    await com.configureTickets(eventId, 10, 40_000, seedIds.organizer, rid()); // same price: no new version
    await com.configureTickets(eventId, 10, 55_000, seedIds.organizer, rid());
    const h = await com.priceHistory(`ticket:${eventId}`);
    expect(h.map((x) => [x.version, x.amountRial, x.supersededAt === null])).toEqual([[1, 40_000, false], [2, 55_000, true]]);
    const { orderId, tickets } = await com.buyTickets(eventId, 3, seedIds.player, rid());
    expect(tickets).toHaveLength(3);
    expect(new Set(tickets.map((x) => x.code)).size).toBe(3);
    const o = (await t.c.orders.findOne({ _id: orderId }))!;
    expect([o.totalRial, o.priceVersion, o.creditAccount]).toEqual([165_000, 2, `payable:organization:${seedIds.orgA}`]);
  });

  it('an unpaid ticket cannot admit; unknown codes are NOT_FOUND', async () => {
    const { eventId } = await openEvent(t, { packageId: pkg, disciplines: [{ name: 'C', participantKind: 'player', capacity: 2 }] });
    await com.configureTickets(eventId, 5, 20_000, seedIds.organizer, rid());
    const { tickets } = await com.buyTickets(eventId, 1, seedIds.player, rid());
    await expect(com.useTicket(tickets[0]!.code, seedIds.organizer, rid())).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(com.useTicket('no-such-code', seedIds.organizer, rid())).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('paid tickets move from held to confirmed capacity exactly once, even if the paid event replays', async () => {
    const { eventId } = await openEvent(t, { packageId: pkg, disciplines: [{ name: 'D', participantKind: 'player', capacity: 2 }] });
    await com.configureTickets(eventId, 5, 20_000, seedIds.organizer, rid());
    const { orderId } = await com.buyTickets(eventId, 2, seedIds.player, rid());
    expect((await t.c.capacityCounters.findOne({ _id: `${eventId}:tickets` }))!).toMatchObject({ held: 2, confirmed: 0 });
    await paid(orderId, seedIds.player);
    await com.onTicketsPaid(orderId);
    expect((await t.c.capacityCounters.findOne({ _id: `${eventId}:tickets` }))!).toMatchObject({ held: 0, confirmed: 2 });
  });

  it('event cancellation voids tickets, cancels unpaid orders and refunds paid ones by the given percentage', async () => {
    const { eventId } = await openEvent(t, { packageId: pkg, disciplines: [{ name: 'E', participantKind: 'player', capacity: 2 }] });
    await com.configureTickets(eventId, 10, 30_001, seedIds.organizer, rid());
    const paidBuy = await com.buyTickets(eventId, 2, seedIds.player, rid());
    await paid(paidBuy.orderId, seedIds.player);
    const openBuy = await com.buyTickets(eventId, 1, seedIds.captain, rid());
    expect(await com.voidTicketsForEvent(eventId, 50, rid())).toBe(2);
    expect(await t.c.tickets.countDocuments({ eventId, state: { $ne: 'void' } })).toBe(0);
    expect((await t.c.orders.findOne({ _id: openBuy.orderId }))!.state).toBe('cancelled');
    const refunds = await t.c.refunds.find({ orderId: paidBuy.orderId }).toArray();
    expect(refunds.map((r) => [r.amountRial, r.state, r.reason])).toEqual([[30_001, 'confirmed', 'event_cancelled']]); // floor(60_002 * 50%)
    // replaying the cancellation does not refund twice (idempotency key per order)
    await com.voidTicketsForEvent(eventId, 50, rid());
    expect(await t.c.refunds.countDocuments({ orderId: paidBuy.orderId })).toBe(1);
  });
});

describe('organizer settlement double-spend protection (FIN-008)', () => {
  it('concurrent settlements with different keys can never pay out more than the balance', async () => {
    await owe(seedIds.orgB, 1_000_000);
    const before = await com.organizerBalance(seedIds.orgB);
    const [a1, a2, f1, f2] = await Promise.all([approved(600_000), approved(600_000), evidence(), evidence()]);
    const res = await Promise.allSettled([
      com.settleOrganizer(seedIds.orgB, 600_000, a1, f1, `race-a-${a1}`, seedIds.finance, rid()),
      com.settleOrganizer(seedIds.orgB, 600_000, a2, f2, `race-b-${a2}`, seedIds.finance, rid()),
    ]);
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(res.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: 'PRECONDITION_FAILED' } });
    expect(await com.organizerBalance(seedIds.orgB)).toBe(before - 600_000);
    expect(await pay.ledger.unbalancedTransactions()).toEqual([]);
  });

  it('concurrent settlements with the same key settle once', async () => {
    await owe(seedIds.orgB, 500_000);
    const before = await com.organizerBalance(seedIds.orgB);
    const key = `same-key-${Date.now()}`;
    const [a1, a2, f] = await Promise.all([approved(100_000), approved(100_000), evidence()]);
    const res = await Promise.allSettled([com.settleOrganizer(seedIds.orgB, 100_000, a1, f, key, seedIds.finance, rid()), com.settleOrganizer(seedIds.orgB, 100_000, a2, f, key, seedIds.finance, rid())]);
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await com.organizerBalance(seedIds.orgB)).toBe(before - 100_000);
    expect(await t.c.ledger.countDocuments({ kind: 'payout', 'refs.idempotencyKey': key })).toBe(2);
  });

  it('a rejected amount (zero, negative, over balance) leaves the key reusable and nothing posted', async () => {
    const f = await evidence();
    const key = `retry-key-${Date.now()}`;
    await expect(com.settleOrganizer(seedIds.orgB, 0, await approved(0), f, key, seedIds.finance, rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    await expect(com.settleOrganizer(seedIds.orgB, -5, await approved(-5), f, key, seedIds.finance, rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    const owed = await com.organizerBalance(seedIds.orgB);
    await expect(com.settleOrganizer(seedIds.orgB, owed + 1, await approved(owed + 1), f, key, seedIds.finance, rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(await t.c.ledger.countDocuments({ 'refs.idempotencyKey': key })).toBe(0);
    await com.settleOrganizer(seedIds.orgB, owed, await approved(owed), f, key, seedIds.finance, rid());
    // organizerBalance negates the ledger sum, so a settled-to-zero balance is -0 (serialises as 0 in JSON)
    expect((await com.organizerBalance(seedIds.orgB)) === 0).toBe(true);
  });

  it('settlement needs clean private evidence and an unused approval', async () => {
    await owe(seedIds.orgB, 50_000);
    const f = await evidence();
    await t.c.files.updateOne({ _id: f }, { $set: { quarantined: true } });
    await expect(com.settleOrganizer(seedIds.orgB, 10_000, await approved(10_000), f, `q-${Date.now()}`, seedIds.finance, rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    const clean = await evidence();
    const a = await approved(10_000);
    await expect(com.settleOrganizer(seedIds.orgB, 20_000, a, clean, `more-${Date.now()}`, seedIds.finance, rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', details: { fields: ['amountRial'] } });
    await com.settleOrganizer(seedIds.orgB, 10_000, a, clean, `ok-${Date.now()}`, seedIds.finance, rid());
    await expect(com.settleOrganizer(seedIds.orgB, 10_000, a, clean, `reuse-${Date.now()}`, seedIds.finance, rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  });
});

describe('reports and exports', () => {
  it('event financials: organizer and finance may read, others not; totals reflect paid ticket orders', async () => {
    const { eventId } = await openEvent(t, { packageId: pkg, disciplines: [{ name: 'F', participantKind: 'player', capacity: 2 }] });
    await com.configureTickets(eventId, 10, 25_000, seedIds.organizer, rid());
    const b = await com.buyTickets(eventId, 2, seedIds.player, rid());
    await paid(b.orderId, seedIds.player);
    await com.buyTickets(eventId, 1, seedIds.captain, rid()); // stays open
    await expect(com.eventFinancials(eventId, seedIds.player, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(com.eventFinancials('evt_missing', seedIds.finance, rid())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const r = await com.eventFinancials(eventId, seedIds.organizer, rid());
    expect(r.currency).toBe('IRR');
    expect(r.ordersByKind['ticket']).toEqual({ count: 1, grossRial: 50_000 });
    expect(r.openOrders).toBe(1);
    expect(r.prizes.guaranteeShown).toBe(false);
    expect((await com.eventFinancials(eventId, seedIds.finance, rid())).ordersByKind['ticket']).toEqual({ count: 1, grossRial: 50_000 });
  });

  it('the ledger CSV export needs finance.read, neutralises formula injection and keeps Persian text', async () => {
    const acct = '=HYPERLINK("http://evil")';
    await t.dbh.withTransaction((s) => pay.ledger.post({ lines: [{ account: acct, amountRial: 10 }, { account: 'cash:csv', amountRial: -10 }], kind: 'payment', refs: { note: 'تسویه' }, reason: '+cmd|calc', createdBy: 'test' }, s));
    await expect(com.ledgerCsv({ account: acct }, seedIds.player, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const csv = await com.ledgerCsv({ account: acct }, seedIds.finance, rid());
    const rows = csv.replace(/^\uFEFF/, '').trim().split('\r\n');
    expect(rows).toHaveLength(2);
    expect(rows[1]).toContain(`"'=HYPERLINK(""http://evil"")"`);
    expect(rows[1]).toContain("'+cmd|calc");
    expect(rows[1]).toContain('تسویه');
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(await t.c.audit.countDocuments({ action: 'finance.export.ledger', actorPrincipalId: seedIds.finance })).toBeGreaterThanOrEqual(1);
  });
});
