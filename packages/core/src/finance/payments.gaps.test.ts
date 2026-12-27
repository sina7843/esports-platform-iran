import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { RefundRequestSchema } from '@esp/contracts';
import { testContainer, rid } from '../test/harness.js';
import { seedIds } from '../db/seed-ids.js';
import { PaymentsService } from './payments.js';
import { CommerceService } from './commerce.js';
import type { DevGatewayAdapter } from '../adapters/devGateway.js';
import type { CallbackPayload } from '../adapters/types.js';

let t: Awaited<ReturnType<typeof testContainer>>;
let pay: PaymentsService;
let gw: DevGatewayAdapter;
beforeAll(async () => {
  t = await testContainer({ seed: true });
  pay = new PaymentsService(t);
  gw = t.adapters.payment as unknown as DevGatewayAdapter;
});
afterAll(async () => {
  await t.drop();
});

const payer = seedIds.player;
const credit = 'payable:organization:org_seed_a';
async function order(opts: { amount?: number; quantity?: number; discountCode?: string | null; productKey?: string | null; kind?: 'entry' | 'ticket' | 'organizer_service' } = {}) {
  return t.dbh.withTransaction((s) =>
    pay.createOrder({ kind: opts.kind ?? 'entry', payerPrincipalId: payer, items: [{ productKey: 'entry:gap', description: 'ورودی مسابقه', amountRial: opts.amount ?? 500_000, quantity: opts.quantity ?? 1 }], refs: {}, productKey: opts.productKey ?? null, discountCode: opts.discountCode ?? null, creditAccount: credit }, s),
  );
}
async function started(amount = 500_000) {
  const o = await order({ amount });
  const r = await pay.pay(o._id, payer, 'http://localhost/return', rid());
  return { o, p: r.payment };
}
async function paid(amount = 1_000_000) {
  const { o, p } = await started(amount);
  await pay.handleCallback((await gw.settle(p.gatewayRef!, 'success')) as CallbackPayload, rid());
  return { o, p: (await t.c.payments.findOne({ _id: p._id }))! };
}
const discount = (code: string, over: Partial<{ kind: 'percent' | 'amount'; value: number; appliesTo: string[]; maxUses: number; validFrom: string | null; validTo: string | null }> = {}) =>
  t.c.discounts.insertOne({ _id: code, kind: 'percent', value: 10, appliesTo: ['entry'], maxUses: 5, used: 0, validFrom: null, validTo: null, createdBy: 'test', createdAt: new Date().toISOString(), ...over } as never);
const lines = (orderId: string) => t.c.ledger.find({ 'refs.orderId': orderId }).toArray();
const evidencePng = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 9)]);

describe('order pricing: integer rial math (FIN-011)', () => {
  it('subtotal multiplies quantity; percent discounts round down to whole rial', async () => {
    await discount('PCT33', { value: 33 });
    const o = await order({ amount: 111_111, quantity: 3, discountCode: 'PCT33' });
    expect(o.subtotalRial).toBe(333_333);
    expect(o.discountRial).toBe(109_999); // floor(333_333 * 0.33)
    expect(o.totalRial).toBe(223_334);
    expect(Number.isInteger(o.totalRial)).toBe(true);
    expect((await t.c.discounts.findOne({ _id: 'PCT33' }))!.used).toBe(1);
  });

  it('a fixed-amount discount larger than the subtotal is capped and makes the order free (paid without gateway, no cash ledger lines)', async () => {
    await discount('BIGAMT', { kind: 'amount', value: 9_000_000 });
    const o = await order({ amount: 250_000, discountCode: 'BIGAMT' });
    expect([o.discountRial, o.totalRial]).toEqual([250_000, 0]);
    const stored = (await t.c.orders.findOne({ _id: o._id }))!;
    expect(stored.state).toBe('paid');
    expect(stored.receiptNo).toMatch(/^RC-/);
    expect(await lines(o._id)).toEqual([]);
    expect(await t.c.outbox.countDocuments({ type: 'finance.order.paid', 'payload.orderId': o._id })).toBe(1);
  });

  it('a platform fee comes from the active price version in basis points and is floored; the paid ledger splits cash/payable/fee', async () => {
    await new CommerceService(t).createPriceVersion({ productKey: 'organizer_service:gap', kind: 'organizer_service', amountRial: 1, feeBps: 250, effectiveFrom: new Date(Date.now() - 1000).toISOString() }, seedIds.admin, rid());
    const o = await order({ amount: 1_000_003, productKey: 'organizer_service:gap', kind: 'organizer_service' });
    expect(o.feeRial).toBe(25_000); // floor(1_000_003 * 250 / 10000) = floor(25000.075)
    expect(o.priceVersion).toBe(1);
    const r = await pay.pay(o._id, payer, 'http://localhost/r', rid());
    await pay.handleCallback((await gw.settle(r.payment.gatewayRef!, 'success'))!, rid());
    const l = await lines(o._id);
    const byAcct = Object.fromEntries(l.map((x) => [x.account, x.amountRial]));
    expect(byAcct).toEqual({ 'cash:psp:dev-gateway': 1_000_003, [credit]: -975_003, 'fee:platform': -25_000 });
    expect(await pay.ledger.unbalancedTransactions()).toEqual([]);
  });

  it('a paid discounted order records balanced discount memo lines', async () => {
    await discount('MEMO10', { value: 10 });
    const o = await order({ amount: 800_000, discountCode: 'MEMO10' });
    const r = await pay.pay(o._id, payer, 'http://localhost/r', rid());
    expect(r.payment.amountRial).toBe(720_000);
    await pay.handleCallback((await gw.settle(r.payment.gatewayRef!, 'success'))!, rid());
    const memo = (await lines(o._id)).filter((x) => x.kind === 'discount');
    expect(memo.map((x) => [x.account, x.amountRial]).sort()).toEqual([['discount:MEMO10', 80_000], ['discount:granted', -80_000]]);
  });

  it.each([
    ['for another product kind', { appliesTo: ['ticket'] }],
    ['after it expired', { validTo: new Date(Date.now() - 60_000).toISOString() }],
    ['before it starts', { validFrom: new Date(Date.now() + 3_600_000).toISOString() }],
    ['when used up', { maxUses: 1, used: 1 }],
  ])('rejects a discount code %s and does not consume it', async (_label, over) => {
    const code = `BAD${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    await discount(code, over as never);
    const usedBefore = (await t.c.discounts.findOne({ _id: code }))!.used;
    await expect(order({ discountCode: code })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect((await t.c.discounts.findOne({ _id: code }))!.used).toBe(usedBefore);
  });

  it('an unknown discount code is rejected and no order is left behind', async () => {
    const before = await t.c.orders.countDocuments();
    await expect(order({ discountCode: 'NOPE' })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(await t.c.orders.countDocuments()).toBe(before);
  });
});

describe('order and payment access', () => {
  it('getOrder: payer and finance may read; others are forbidden; unknown is NOT_FOUND', async () => {
    const o = await order();
    expect((await pay.getOrder(o._id, payer, rid()))._id).toBe(o._id);
    expect((await pay.getOrder(o._id, seedIds.finance, rid()))._id).toBe(o._id);
    await expect(pay.getOrder(o._id, seedIds.captain, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(pay.getOrder('ord_missing', payer, rid())).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('paymentStatus is payer/finance only and a reconciliation queue needs finance.read', async () => {
    const { p } = await started();
    await expect(pay.paymentStatus(p._id, seedIds.captain, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(pay.paymentStatus('pay_missing', payer, rid())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(pay.reconciliationQueue(seedIds.player, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('pay: unknown order is NOT_FOUND; a paid order cannot be paid again', async () => {
    await expect(pay.pay('ord_missing', payer, 'http://localhost/r', rid())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const { o } = await paid(300_000);
    await expect(pay.pay(o._id, payer, 'http://localhost/r', rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(await t.c.payments.countDocuments({ orderId: o._id })).toBe(1);
  });

  it('a second pay click on an in-flight payment returns the same payment with a redirect', async () => {
    const { o, p } = await started();
    const again = await pay.pay(o._id, payer, 'http://localhost/r', rid());
    expect(again.payment._id).toBe(p._id);
    expect(again.redirectUrl).toContain(p.gatewayRef!);
  });

  it('a provider that refuses to create the payment marks it failed and surfaces PROVIDER_UNAVAILABLE', async () => {
    const o = await order();
    const spy = vi.spyOn(gw, 'createPayment').mockRejectedValueOnce(new Error('psp down'));
    try {
      await expect(pay.pay(o._id, payer, 'http://localhost/r', rid())).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    } finally {
      spy.mockRestore();
    }
    const p = (await t.c.payments.findOne({ orderId: o._id }))!;
    expect(p.state).toBe('failed');
    expect(p.lastError).toContain('psp down');
    // the order can be retried with a new payment
    const retry = await pay.pay(o._id, payer, 'http://localhost/r', rid());
    expect(retry.payment._id).not.toBe(p._id);
    expect(retry.payment.state).toBe('awaiting_gateway');
  });
});

describe('callbacks: trust boundary and concurrency (FIN-002/004)', () => {
  it('a callback whose signed fields were tampered (amount) is rejected and logged', async () => {
    const { o, p } = await started();
    const cb = (await gw.settle(p.gatewayRef!, 'success'))!;
    await expect(pay.handleCallback({ ...cb, amountRial: 1 }, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await t.c.orders.findOne({ _id: o._id }))!.state).toBe('open');
    expect(await t.c.gatewayCallbacks.countDocuments({ gatewayRef: p.gatewayRef!, signatureValid: false, outcome: 'rejected' })).toBe(1);
  });

  it('a correctly signed callback for another merchant is rejected', async () => {
    const { p } = await started();
    const cb = (await gw.settle(p.gatewayRef!, 'success'))!;
    await expect(pay.handleCallback({ ...cb, merchantId: 'OTHER-MERCHANT' }, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('a validly signed callback for a reference the platform never created is logged as unknown_ref without effect', async () => {
    const stray = await gw.createPayment({ orderId: 'ord_stray', amount: { amount: 10_000, currency: 'IRR' }, description: 'x', callbackUrl: 'http://localhost/r' });
    const cb = (await gw.settle(stray.gatewayRef, 'success'))!;
    expect(await pay.handleCallback(cb, rid())).toEqual({ outcome: 'unknown_ref', paymentId: null });
    expect(await t.c.gatewayCallbacks.countDocuments({ gatewayRef: stray.gatewayRef, outcome: 'unknown_ref' })).toBe(1);
  });

  it('a provider-side amount that differs from the order fails the payment; the order stays open and unpaid', async () => {
    const { o, p } = await started(600_000);
    await t.dbh.db.collection('dev_gateway').updateOne({ _id: p.gatewayRef! as never }, { $set: { amountRial: 6_000 } });
    const cb = (await gw.settle(p.gatewayRef!, 'success'))!;
    expect((await pay.handleCallback(cb, rid())).outcome).toBe('failed');
    expect((await t.c.payments.findOne({ _id: p._id }))!.state).toBe('failed');
    expect((await t.c.orders.findOne({ _id: o._id }))!.state).toBe('open');
    expect(await lines(o._id)).toEqual([]);
  });

  it('a failure callback fails the payment once and emits one failure event, even when repeated', async () => {
    const { p } = await started();
    const cb = (await gw.settle(p.gatewayRef!, 'failed'))!;
    expect((await pay.handleCallback(cb, rid())).outcome).toBe('failed');
    expect((await pay.handleCallback(cb, rid())).outcome).toBe('already_final');
    expect(await t.c.outbox.countDocuments({ type: 'finance.payment.failed', 'aggregate.id': p._id })).toBe(1);
    expect(await t.c.audit.countDocuments({ action: 'finance.payment.failed', 'target.id': p._id })).toBe(1);
  });

  it('concurrent duplicate callbacks, browser return and reconciliation apply the payment exactly once', async () => {
    const { o, p } = await started(700_000);
    const cb = (await gw.settle(p.gatewayRef!, 'success'))!;
    const res = await Promise.all([pay.handleCallback(cb, rid()), pay.handleCallback(cb, rid()), pay.paymentStatus(p._id, payer, rid()), pay.verifyWithProvider(p._id, 'system:reconcile', rid()), pay.handleCallback(cb, rid())]);
    const outcomes = [res[0].outcome, res[1].outcome, res[3], res[4].outcome];
    expect(outcomes.filter((x) => x === 'verified').length).toBeLessThanOrEqual(1);
    expect((await t.c.orders.findOne({ _id: o._id }))!.state).toBe('paid');
    expect((await lines(o._id)).filter((l) => l.kind === 'payment')).toHaveLength(2);
    expect(await t.c.outbox.countDocuments({ type: 'finance.order.paid', 'payload.orderId': o._id })).toBe(1);
    expect(await t.c.audit.countDocuments({ action: 'finance.payment.verified', 'target.id': p._id })).toBe(1);
  });
});

describe('refunds: idempotency, compensation and retries (FIN-006/004)', () => {
  it('the API boundary rejects zero and negative refund amounts', () => {
    const base = { reason: 'manual', idempotencyKey: 'boundary-key-1' };
    expect(RefundRequestSchema.safeParse({ ...base, amountRial: 0 }).success).toBe(false);
    expect(RefundRequestSchema.safeParse({ ...base, amountRial: -100 }).success).toBe(false);
    expect(RefundRequestSchema.safeParse({ ...base, amountRial: 1.5 }).success).toBe(false);
    expect(RefundRequestSchema.safeParse({ ...base, amountRial: 100 }).success).toBe(true);
  });

  it('reusing an idempotency key with different parameters is a CONFLICT and changes nothing', async () => {
    const { p } = await paid(500_000);
    const key = `idem-${p._id}`;
    await pay.requestRefund({ paymentId: p._id, amountRial: 100_000, reason: 'manual', idempotencyKey: key, approvalId: null, evidenceFileId: null }, seedIds.finance, rid());
    await expect(pay.requestRefund({ paymentId: p._id, amountRial: 200_000, reason: 'manual', idempotencyKey: key, approvalId: null, evidenceFileId: null }, seedIds.finance, rid())).rejects.toMatchObject({ code: 'CONFLICT' });
    const other = await paid(500_000);
    await expect(pay.requestRefund({ paymentId: other.p._id, amountRial: 100_000, reason: 'manual', idempotencyKey: key, approvalId: null, evidenceFileId: null }, seedIds.finance, rid())).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await t.c.payments.findOne({ _id: p._id }))!.refundedRial).toBe(100_000);
    expect((await t.c.payments.findOne({ _id: other.p._id }))!.refundedRial).toBe(0);
  });

  it('an unverified payment is not refundable', async () => {
    const { p } = await started();
    await expect(pay.requestRefund({ paymentId: p._id, amountRial: 1_000, reason: 'manual', idempotencyKey: `unv-${p._id}`, approvalId: null, evidenceFileId: null }, seedIds.finance, rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(await t.c.refunds.countDocuments({ paymentId: p._id })).toBe(0);
  });

  it('a provider rejection compensates: reserved amount returned, payment back to verified, no ledger refund lines', async () => {
    const { o, p } = await paid(400_000);
    await gw.settle(p.gatewayRef!, 'failed'); // provider now refuses refunds for this transaction
    const r = await pay.requestRefund({ paymentId: p._id, amountRial: 150_000, reason: 'manual', idempotencyKey: `rej-${p._id}`, approvalId: null, evidenceFileId: null }, seedIds.finance, rid());
    expect(r.state).toBe('failed');
    const after = (await t.c.payments.findOne({ _id: p._id }))!;
    expect([after.state, after.refundedRial]).toEqual(['verified', 0]);
    expect((await t.c.orders.findOne({ _id: o._id }))!.state).toBe('paid');
    expect((await lines(o._id)).filter((l) => l.kind === 'refund')).toEqual([]);
    expect(await t.c.audit.countDocuments({ action: 'finance.refund.failed', 'target.id': r._id })).toBe(1);
  });

  it('an unreachable provider leaves the refund "sent"; reconciliation retries it once to confirmation', async () => {
    const { o, p } = await paid(900_000);
    const spy = vi.spyOn(gw, 'refund').mockRejectedValueOnce(new Error('timeout'));
    const r = await pay.requestRefund({ paymentId: p._id, amountRial: 300_000, reason: 'manual', idempotencyKey: `unk-${p._id}`, approvalId: null, evidenceFileId: null }, seedIds.finance, rid());
    spy.mockRestore();
    expect(r.state).toBe('sent');
    expect((await t.c.payments.findOne({ _id: p._id }))!.state).toBe('awaiting_refund');
    expect((await pay.reconciliationQueue(seedIds.finance, rid())).openRefunds.map((x) => x._id)).toContain(r._id);
    await pay.reconcile();
    await pay.reconcile();
    expect((await t.c.refunds.findOne({ _id: r._id }))!.state).toBe('confirmed');
    const after = (await t.c.payments.findOne({ _id: p._id }))!;
    expect([after.state, after.refundedRial]).toEqual(['refunded_partial', 300_000]);
    expect((await t.c.orders.findOne({ _id: o._id }))!.state).toBe('partially_refunded');
    expect((await lines(o._id)).filter((l) => l.kind === 'refund')).toHaveLength(2);
    expect(await t.c.outbox.countDocuments({ type: 'finance.refund.confirmed', 'payload.refundId': r._id })).toBe(1);
  });

  it('a confirmed partial refund returns the money to the payer side: payable debited, cash credited', async () => {
    const { o, p } = await paid(1_000_000);
    const payableBefore = await pay.ledger.balance(credit);
    await pay.requestRefund({ paymentId: p._id, amountRial: 250_000, reason: 'withdrawal', idempotencyKey: `dir-${p._id}`, approvalId: null, evidenceFileId: null }, seedIds.finance, rid());
    expect((await pay.ledger.balance(credit)) - payableBefore).toBe(250_000);
    const rf = (await lines(o._id)).filter((l) => l.kind === 'refund');
    expect(Object.fromEntries(rf.map((l) => [l.account, l.amountRial]))).toEqual({ [credit]: 250_000, 'cash:psp:dev-gateway': -250_000 });
  });

  it('refundOrder (system) floors the percentage of the remaining amount, bypasses the approval threshold, and returns null when nothing is left', async () => {
    const big = t.config.REFUND_APPROVAL_THRESHOLD_RIAL * 2 + 1;
    const { o, p } = await paid(big);
    const r = (await pay.refundOrder(o._id, 50, 'event_cancelled', `ro-${o._id}`, 'system', rid()))!;
    expect(r.amountRial).toBe(Math.floor(big / 2));
    expect(r.state).toBe('confirmed');
    const rest = (await pay.refundOrder(o._id, 100, 'event_cancelled', `ro2-${o._id}`, 'system', rid()))!;
    expect(rest.amountRial).toBe(big - Math.floor(big / 2));
    expect((await t.c.payments.findOne({ _id: p._id }))!.state).toBe('refunded_full');
    expect(await pay.refundOrder(o._id, 100, 'event_cancelled', `ro3-${o._id}`, 'system', rid())).toBeNull();
    const unpaid = await order();
    expect(await pay.refundOrder(unpaid._id, 100, 'manual', `ro4-${unpaid._id}`, 'system', rid())).toBeNull();
  });

  it('refundOrder with a percentage that rounds to zero rial creates no refund', async () => {
    const { o } = await paid(99);
    expect(await pay.refundOrder(o._id, 1, 'manual', `tiny-${o._id}`, 'system', rid())).toBeNull();
    expect(await t.c.refunds.countDocuments({ orderId: o._id })).toBe(0);
  });
});

describe('manual payments (FIN-005)', () => {
  async function approvedManual(orderId: string) {
    const { totalRial: amountRial } = (await t.c.orders.findOne({ _id: orderId }))!;
    const a = await t.approvals.request({ action: 'finance.manual_payment', scope: { type: 'site', id: 'site' }, payload: { orderId, amountRial }, reason: 'bank transfer' }, { principalId: seedIds.finance, requestId: rid() });
    await t.approvals.decide(a._id, { decision: 'approve', reason: 'checked', expectedVersion: 0 }, { principalId: seedIds.finance2, requestId: rid() });
    return a._id;
  }
  const upload = (visibility: 'private' | 'public') => t.files.upload({ data: evidencePng(), originalName: 'receipt.png', declaredMime: 'image/png', visibility, scope: { type: 'site', id: 'site' }, retentionClass: 'dispute_evidence' }, { principalId: seedIds.admin, requestId: rid() });

  it('needs finance.read and private clean evidence', async () => {
    const o = await order({ amount: 200_000 });
    const f = await upload('private');
    await expect(pay.recordManualPayment({ orderId: o._id, evidenceFileId: f._id, approvalId: 'apr_x', note: 'x' }, seedIds.player, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const pub = await upload('public');
    await expect(pay.recordManualPayment({ orderId: o._id, evidenceFileId: pub._id, approvalId: 'apr_x', note: 'x' }, seedIds.finance, rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    await t.c.files.updateOne({ _id: f._id }, { $set: { quarantined: true } });
    await expect(pay.recordManualPayment({ orderId: o._id, evidenceFileId: f._id, approvalId: 'apr_x', note: 'x' }, seedIds.finance, rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    await expect(pay.recordManualPayment({ orderId: o._id, evidenceFileId: 'fil_missing', approvalId: 'apr_x', note: 'x' }, seedIds.finance, rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect((await t.c.orders.findOne({ _id: o._id }))!.state).toBe('open');
  });

  it('cannot pay an already paid order; the approval cannot be reused', async () => {
    const { o } = await paid(200_000);
    const f = await upload('private');
    const a = await approvedManual(o._id);
    await expect(pay.recordManualPayment({ orderId: o._id, evidenceFileId: f._id, approvalId: a, note: 'dup' }, seedIds.finance, rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(await t.c.payments.countDocuments({ orderId: o._id, adapter: 'manual' })).toBe(0);
    const o2 = await order();
    await expect(pay.recordManualPayment({ orderId: o2._id, evidenceFileId: f._id, approvalId: a, note: 'reuse' }, seedIds.finance, rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  });

  it('refunding a manual payment requires transfer evidence; without it nothing is reserved', async () => {
    const o = await order();
    const f = await upload('private');
    const p = await pay.recordManualPayment({ orderId: o._id, evidenceFileId: f._id, approvalId: await approvedManual(o._id), note: 'transfer' }, seedIds.finance, rid());
    await expect(pay.requestRefund({ paymentId: p._id, amountRial: 100_000, reason: 'manual', idempotencyKey: `man-${p._id}`, approvalId: null, evidenceFileId: null }, seedIds.finance, rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect((await t.c.payments.findOne({ _id: p._id }))!.refundedRial).toBe(0);
    expect(await t.c.refunds.countDocuments({ paymentId: p._id })).toBe(0);
    const r = await pay.requestRefund({ paymentId: p._id, amountRial: 100_000, reason: 'manual', idempotencyKey: `man2-${p._id}`, approvalId: null, evidenceFileId: f._id }, seedIds.finance, rid());
    expect(r.state).toBe('confirmed');
    expect(r.providerRef).toBe(`manual:${f._id}`);
    const rf = (await lines(o._id)).filter((l) => l.kind === 'refund');
    expect(rf.map((l) => l.account)).toContain('cash:manual');
  });
});
