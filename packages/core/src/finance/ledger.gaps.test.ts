import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testContainer } from '../test/harness.js';
import { Ledger } from './ledger.js';

let t: Awaited<ReturnType<typeof testContainer>>;
let ledger: Ledger;
beforeAll(async () => {
  t = await testContainer();
  ledger = new Ledger(t.c);
});
afterAll(async () => {
  await t.drop();
});

const post = (lines: Array<{ account: string; amountRial: number }>, kind: 'payment' | 'payout' = 'payment') =>
  t.dbh.withTransaction((s) => ledger.post({ lines, kind, refs: { test: 'ledger-gaps' }, reason: null, createdBy: 'test' }, s));

describe('ledger validation (FIN-003)', () => {
  it('rejects a transaction with fewer than two lines', async () => {
    await expect(post([{ account: 'a', amountRial: 1 }])).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(post([])).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it.each([
    ['zero', 0],
    ['fractional rial', 0.5],
    ['NaN', Number.NaN],
    ['unsafe integer', Number.MAX_SAFE_INTEGER + 1],
  ])('rejects %s amounts', async (_label, amount) => {
    await expect(post([{ account: 'a', amountRial: amount }, { account: 'b', amountRial: -amount }])).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('rejects an unbalanced transaction and writes nothing', async () => {
    const before = await t.c.ledger.countDocuments();
    await expect(post([{ account: 'cash:x', amountRial: 100 }, { account: 'rev:x', amountRial: -99 }])).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(await t.c.ledger.countDocuments()).toBe(before);
  });

  it('lines posted inside a transaction that later aborts are rolled back', async () => {
    let txId = '';
    await expect(
      t.dbh.withTransaction(async (s) => {
        txId = await ledger.post({ lines: [{ account: 'cash:rb', amountRial: 500 }, { account: 'rev:rb', amountRial: -500 }], kind: 'payment', refs: {}, reason: null, createdBy: 'test' }, s);
        throw new Error('abort after post');
      }),
    ).rejects.toThrow('abort after post');
    expect(txId).not.toBe('');
    expect(await t.c.ledger.countDocuments({ txId })).toBe(0);
    expect(await ledger.balance('cash:rb')).toBe(0);
  });
});

describe('ledger sequencing and balances', () => {
  it('concurrent posts get unique, gap-free sequence numbers and every transaction balances', async () => {
    const before = await t.c.ledger.countDocuments();
    await Promise.all(Array.from({ length: 6 }, (_, i) => post([{ account: 'cash:seq', amountRial: 1000 + i }, { account: 'rev:seq', amountRial: -(1000 + i) }])));
    const all = await t.c.ledger.find({}).sort({ seq: 1 }).toArray();
    expect(all.length).toBe(before + 12);
    const seqs = all.map((l) => l.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    // the counter is incremented inside the same transaction, so aborted attempts leave no gaps
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => seqs[0]! + i));
    expect(await ledger.balance('cash:seq')).toBe(6 * 1000 + 15);
    expect(await ledger.balance('rev:seq')).toBe(-(6 * 1000 + 15));
    expect(await ledger.unbalancedTransactions()).toEqual([]);
  });

  it('balance of an unknown account is zero', async () => {
    expect(await ledger.balance('nobody:here')).toBe(0);
  });

  it('a multi-line transaction is balanced across all lines (fee split)', async () => {
    const txId = await post([{ account: 'cash:split', amountRial: 1_000_000 }, { account: 'payable:split', amountRial: -975_000 }, { account: 'fee:split', amountRial: -25_000 }]);
    const lines = await t.c.ledger.find({ txId }).toArray();
    expect(lines).toHaveLength(3);
    expect(lines.reduce((a, l) => a + l.amountRial, 0)).toBe(0);
    expect(new Set(lines.map((l) => l.txId)).size).toBe(1);
  });

  it('unbalancedTransactions detects a tampered (directly inserted) line', async () => {
    await t.c.ledger.insertOne({ _id: 'led_tampered', seq: 999_999, txId: 'ltx_tampered', account: 'cash:tamper', amountRial: 7, kind: 'payment', refs: {}, reason: null, reversalOf: null, createdBy: 'attacker', createdAt: new Date().toISOString() });
    expect(await ledger.unbalancedTransactions()).toEqual(['ltx_tampered']);
    await t.c.ledger.deleteOne({ _id: 'led_tampered' });
  });
});

describe('ledger reversal', () => {
  it('reverses a transaction with mirrored lines, links it, and refuses a second reversal', async () => {
    const txId = await post([{ account: 'cash:rev', amountRial: 300 }, { account: 'payable:rev', amountRial: -300 }], 'payout');
    const revId = await t.dbh.withTransaction((s) => ledger.reverse(txId, 'posted in error', 'usr_fin', s));
    const rev = await t.c.ledger.find({ txId: revId }).toArray();
    expect(rev.map((l) => [l.account, l.amountRial]).sort()).toEqual([['cash:rev', -300], ['payable:rev', 300]]);
    expect(rev.every((l) => l.kind === 'reversal' && l.reversalOf === txId && l.refs['reversed'] === txId && l.reason === 'posted in error')).toBe(true);
    expect(await ledger.balance('cash:rev')).toBe(0);
    // original lines are untouched (append-only)
    expect(await t.c.ledger.countDocuments({ txId })).toBe(2);
    await expect(t.dbh.withTransaction((s) => ledger.reverse(txId, 'again', 'usr_fin', s))).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('concurrent reversals of the same transaction have a single effect', async () => {
    const txId = await post([{ account: 'cash:rev2', amountRial: 40 }, { account: 'payable:rev2', amountRial: -40 }]);
    const res = await Promise.allSettled([1, 2, 3].map(() => t.dbh.withTransaction((s) => ledger.reverse(txId, 'race', 'usr_fin', s))));
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await t.c.ledger.countDocuments({ reversalOf: txId })).toBe(2);
    expect(await ledger.balance('cash:rev2')).toBe(0);
  });

  it('reversing an unknown transaction is NOT_FOUND', async () => {
    await expect(t.dbh.withTransaction((s) => ledger.reverse('ltx_missing', 'x', 'usr_fin', s))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
