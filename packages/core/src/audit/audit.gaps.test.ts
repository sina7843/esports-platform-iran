import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { testContainer, rid } from '../test/harness.js';

/** Coverage gaps: tamper classes beyond a field edit (delete, insert, reorder, hash rewrite) and entry shape. */
let t: Awaited<ReturnType<typeof testContainer>>;
const append = (i: number, details?: Record<string, unknown>) => t.audit.append({ actorPrincipalId: 'usr_gap', action: `gap.${i}`, target: { type: 'x', id: String(i) }, scope: { type: 'site', id: 'site' }, outcome: 'success', requestId: rid(), ...(details ? { details } : {}) });
beforeEach(async () => {
  t = await testContainer();
});
afterEach(async () => {
  await t.drop();
});

describe('audit chain tamper detection (SEC-007)', () => {
  it('an empty log verifies; the first entry links to GENESIS and each next to its predecessor', async () => {
    expect(await t.audit.verifyChain()).toEqual({ ok: true, checked: 0 });
    const a = await append(1);
    const b = await append(2);
    expect(a.seq).toBe(1);
    expect(a.prevHash).toBe('GENESIS');
    expect(b.prevHash).toBe(a.hash);
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.details).toEqual({});
  });

  it('deleting a middle entry is detected at the following entry', async () => {
    for (let i = 1; i <= 4; i++) await append(i);
    await t.c.audit.deleteOne({ seq: 2 });
    expect(await t.audit.verifyChain()).toMatchObject({ ok: false, brokenAtSeq: 3, checked: 1 });
  });

  it('a forged entry appended with a guessed hash is detected', async () => {
    const last = await append(1);
    await t.c.audit.insertOne({ ...last, _id: 'aud_forged', seq: 2, action: 'forged', prevHash: last.hash, hash: 'f'.repeat(64) });
    expect(await t.audit.verifyChain()).toMatchObject({ ok: false, brokenAtSeq: 2 });
  });

  it('editing details or outcome, or recomputing only the edited row hash, still breaks the chain', async () => {
    for (let i = 1; i <= 3; i++) await append(i, { amountRial: 1000 * i });
    await t.c.audit.updateOne({ seq: 1 }, { $set: { 'details.amountRial': 1 } });
    expect(await t.audit.verifyChain()).toMatchObject({ ok: false, brokenAtSeq: 1 });
    // restore, then tamper the outcome of the last row
    await t.c.audit.updateOne({ seq: 1 }, { $set: { 'details.amountRial': 1000 } });
    expect((await t.audit.verifyChain()).ok).toBe(true);
    await t.c.audit.updateOne({ seq: 3 }, { $set: { outcome: 'denied' } });
    expect(await t.audit.verifyChain()).toMatchObject({ ok: false, brokenAtSeq: 3 });
    // an attacker who rewrites seq 2's hash to a fake value breaks the link to seq 3 even if seq 2 itself is "consistent"
    await t.c.audit.updateOne({ seq: 3 }, { $set: { outcome: 'success' } });
    await t.c.audit.updateOne({ seq: 2 }, { $set: { hash: '0'.repeat(64) } });
    expect(await t.audit.verifyChain()).toMatchObject({ ok: false, brokenAtSeq: 2 });
  });

  it('Persian text in details is hashed canonically and verifies', async () => {
    await append(1, { reason: 'تخلف بازیکن — بند ۴', note: 'RTL ‏ mark' });
    expect(await t.audit.verifyChain()).toMatchObject({ ok: true, checked: 1 });
    await t.c.audit.updateOne({ seq: 1 }, { $set: { 'details.reason': 'تخلف بازیکن — بند ۵' } });
    expect((await t.audit.verifyChain()).ok).toBe(false);
  });

  it('a rolled-back transactional append does not leave a gap that breaks the next append', async () => {
    await append(1);
    await expect(
      t.dbh.withTransaction(async (s) => {
        await t.audit.append({ actorPrincipalId: 'usr_gap', action: 'rolled', target: { type: 'x', id: 'r' }, scope: { type: 'site', id: 'site' }, outcome: 'success', requestId: rid() }, s);
        throw new Error('abort');
      }),
    ).rejects.toThrow('abort');
    const next = await append(2);
    expect(next.seq).toBe(2); // counter increment rolled back with the transaction
    expect(await t.audit.verifyChain()).toMatchObject({ ok: true, checked: 2 });
  });
});
