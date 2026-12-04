import { describe, expect, it } from 'vitest';
import { DiscountCreateSchema, ManualPaymentSchema, PrizePayoutSchema, RefundRequestSchema } from './finance.js';

const discount = { code: 'NOWRUZ', kind: 'percent' as const, value: 20, appliesTo: ['entry' as const], maxUses: 10 };

describe('finance reference ids and discount bounds', () => {
  it('rejects empty or blank approval/evidence/order ids', () => {
    expect(ManualPaymentSchema.safeParse({ orderId: '', evidenceFileId: 'f1', approvalId: 'a1', note: 'paid' }).success).toBe(false);
    expect(ManualPaymentSchema.safeParse({ orderId: 'o1', evidenceFileId: '   ', approvalId: 'a1', note: 'paid' }).success).toBe(false);
    expect(PrizePayoutSchema.safeParse({ approvalId: '', expectedVersion: 0 }).success).toBe(false);
    expect(RefundRequestSchema.safeParse({ amountRial: 10, reason: 'manual', idempotencyKey: 'idem-0001', approvalId: '' }).success).toBe(false);
    expect(ManualPaymentSchema.parse({ orderId: ' o1 ', evidenceFileId: 'f1', approvalId: 'a1', note: 'paid' }).orderId).toBe('o1');
  });

  it('caps a percent discount at 100 but not an amount discount', () => {
    expect(DiscountCreateSchema.safeParse({ ...discount, value: 100 }).success).toBe(true);
    expect(DiscountCreateSchema.safeParse({ ...discount, value: 101 }).success).toBe(false);
    expect(DiscountCreateSchema.safeParse({ ...discount, kind: 'amount', value: 5_000_000 }).success).toBe(true);
  });

  it('requires validTo after validFrom', () => {
    expect(DiscountCreateSchema.safeParse({ ...discount, validFrom: '2026-12-10T00:00:00Z', validTo: '2026-12-01T00:00:00Z' }).success).toBe(false);
    expect(DiscountCreateSchema.safeParse({ ...discount, validFrom: '2026-12-01T00:00:00Z', validTo: '2026-12-10T00:00:00Z' }).success).toBe(true);
  });
});
