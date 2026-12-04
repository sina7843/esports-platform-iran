import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pino from 'pino';
import { testContainer, rid } from '../test/harness.js';
import { OutboxConsumer } from './consumer.js';

/** Gap coverage: claim eligibility, backoff, prefix routing, partial-consumer idempotency, lease races, replay errors. */
let t: Awaited<ReturnType<typeof testContainer>>;
const logger = pino({ level: 'silent' });
const actor = { principalId: 'usr_test', kind: 'user' as const };
const mkConsumer = (workerId = 'w-gaps', leaseMs = 30_000) => new OutboxConsumer(t.dbh, t.c, t.audit, { workerId, pollMs: 10, leaseMs, logger });
const ev = (type: string, id = 'a1') => t.outbox.append({ type, aggregate: { type: 'x', id }, aggregateVersion: 0, actor, payload: { n: 1 }, correlationId: rid() });

beforeAll(async () => {
  t = await testContainer();
});
afterAll(async () => {
  await t.drop();
});
beforeEach(async () => {
  // each test owns the queue: earlier records cannot be claimed
  await t.c.outbox.updateMany({ status: { $ne: 'done' } }, { $set: { status: 'done' } });
});

describe('outbox writer validation', () => {
  it('rejects event types that do not follow domain.entity.action and writes nothing', async () => {
    const before = await t.c.outbox.countDocuments();
    await expect(ev('NotAType')).rejects.toThrow();
    await expect(ev('a.b.c.d')).rejects.toThrow();
    expect(await t.c.outbox.countDocuments()).toBe(before);
  });

  it('defaults id, occurredAt, attempts and maxAttempts from config; nextAttemptAt equals occurredAt', async () => {
    const d = await ev('test.writer');
    expect(d._id).toMatch(/^evt/);
    expect(d).toMatchObject({ status: 'pending', attempts: 0, maxAttempts: t.config.OUTBOX_MAX_ATTEMPTS, replayOf: null, leaseOwner: null });
    expect(d.nextAttemptAt).toBe(d.occurredAt);
  });
});

describe('consumer claim and retry', () => {
  it('does not claim a record whose nextAttemptAt is in the future, nor one under a live lease', async () => {
    const c = mkConsumer();
    const d = await ev('test.future');
    await t.c.outbox.updateOne({ _id: d._id }, { $set: { nextAttemptAt: new Date(Date.now() + 60_000).toISOString() } });
    expect(await c.claim()).toBeNull();
    await t.c.outbox.updateOne({ _id: d._id }, { $set: { status: 'processing', leaseUntil: new Date(Date.now() + 60_000).toISOString(), leaseOwner: 'other' } });
    expect(await c.claim()).toBeNull();
  });

  it('claims increment attempts and record the lease owner', async () => {
    const c = mkConsumer('w-owner', 5_000);
    const d = await ev('test.lease');
    const before = Date.now();
    const claimed = await c.claim();
    expect(claimed?._id).toBe(d._id);
    expect(claimed).toMatchObject({ status: 'processing', attempts: 1, leaseOwner: 'w-owner' });
    expect(Date.parse(claimed!.leaseUntil!)).toBeGreaterThanOrEqual(before + 4_000);
  });

  it('two workers racing for one record: exactly one claim wins', async () => {
    const d = await ev('test.race');
    const [a, b] = await Promise.all([mkConsumer('w-a').claim(), mkConsumer('w-b').claim()]);
    const winners = [a, b].filter(Boolean);
    expect(winners).toHaveLength(1);
    expect(winners[0]!._id).toBe(d._id);
  });

  it('a failure schedules exponential backoff (500ms * 2^attempts) and stores the error', async () => {
    const c = mkConsumer();
    c.register({ name: 'boom', matches: ['test.backoff'], handle: async () => { throw new Error('provider down'); } });
    const d = await ev('test.backoff');
    const start = Date.now();
    expect(await c.process((await c.claim())!)).toBe('retry');
    const after = (await t.c.outbox.findOne({ _id: d._id }))!;
    expect(after).toMatchObject({ status: 'pending', lastError: 'provider down', leaseOwner: null, leaseUntil: null, attempts: 1 });
    const delay = Date.parse(after.nextAttemptAt) - start;
    expect(delay).toBeGreaterThanOrEqual(900); // 500 * 2^1
    expect(delay).toBeLessThan(5_000);
    // the backoff makes it ineligible right now
    expect(await c.claim()).toBeNull();
  });

  it('backoff is capped at 60 seconds', async () => {
    const c = mkConsumer();
    c.register({ name: 'boom2', matches: ['test.cap'], handle: async () => { throw new Error('x'); } });
    const d = await ev('test.cap');
    await t.c.outbox.updateOne({ _id: d._id }, { $set: { attempts: 15, maxAttempts: 100 } });
    const start = Date.now();
    expect(await c.process((await c.claim())!)).toBe('retry');
    const delay = Date.parse((await t.c.outbox.findOne({ _id: d._id }))!.nextAttemptAt) - start;
    expect(delay).toBeGreaterThan(55_000);
    expect(delay).toBeLessThanOrEqual(61_000);
  });
});

describe('consumer routing and idempotency', () => {
  it('prefix registrations match a whole domain; exact registrations do not match longer types', async () => {
    const c = mkConsumer();
    const seen: string[] = [];
    c.register({ name: 'prefix', matches: ['gapsdom.'], handle: async (e) => { seen.push(`prefix:${e.type}`); } });
    c.register({ name: 'exact', matches: ['gapsdom.thing'], handle: async (e) => { seen.push(`exact:${e.type}`); } });
    await ev('gapsdom.thing.created');
    await ev('gapsdom.thing');
    expect(await c.drain()).toBe(2);
    expect(seen.sort()).toEqual(['exact:gapsdom.thing', 'prefix:gapsdom.thing', 'prefix:gapsdom.thing.created']);
  });

  it('refuses a duplicate consumer name', () => {
    const c = mkConsumer();
    c.register({ name: 'dup', matches: ['x.y'], handle: async () => undefined });
    expect(() => c.register({ name: 'dup', matches: ['x.z'], handle: async () => undefined })).toThrow(/duplicate consumer/);
  });

  it('when the second of two consumers fails, the first is not re-applied on retry', async () => {
    const c = mkConsumer();
    let firstCalls = 0;
    let secondCalls = 0;
    c.register({ name: 'first', matches: ['test.multi'], handle: async (e, s) => { firstCalls++; await t.c.counters.updateOne({ _id: `multi:${e.id}` }, { $inc: { value: 1 } }, { upsert: true, session: s }); } });
    c.register({ name: 'second', matches: ['test.multi'], handle: async () => { secondCalls++; if (secondCalls === 1) throw new Error('second fails once'); } });
    const d = await ev('test.multi');
    expect(await c.process((await c.claim())!)).toBe('retry');
    expect(await t.c.processedEvents.countDocuments({ eventId: d._id })).toBe(1);
    await t.c.outbox.updateOne({ _id: d._id }, { $set: { nextAttemptAt: new Date(0).toISOString() } });
    expect(await c.process((await c.claim())!)).toBe('done');
    expect(firstCalls).toBe(1);
    expect(secondCalls).toBe(2);
    expect((await t.c.counters.findOne({ _id: `multi:${d._id}` }))?.value).toBe(1);
    expect(await t.c.processedEvents.countDocuments({ eventId: d._id })).toBe(2);
  });

  it('the handler receives the event exactly as written (id, payload, correlation)', async () => {
    const c = mkConsumer();
    let got: unknown = null;
    c.register({ name: 'echo', matches: ['test.echo'], handle: async (e) => { got = e; } });
    const d = await ev('test.echo', 'agg-9');
    await c.drain();
    expect(got).toEqual({ id: d._id, type: 'test.echo', aggregate: { type: 'x', id: 'agg-9' }, aggregateVersion: 0, occurredAt: d.occurredAt, actor, payload: { n: 1 }, correlationId: d.correlationId });
  });
});

describe('shutdown, replay and stats', () => {
  it('stop() releases only this worker’s leases', async () => {
    const mine = mkConsumer('w-mine');
    const a = await ev('test.stopa');
    const b = await ev('test.stopb');
    const far = new Date(Date.now() + 60_000).toISOString();
    await t.c.outbox.updateOne({ _id: a._id }, { $set: { status: 'processing', leaseOwner: 'w-mine', leaseUntil: far } });
    await t.c.outbox.updateOne({ _id: b._id }, { $set: { status: 'processing', leaseOwner: 'w-other', leaseUntil: far } });
    await mine.stop();
    expect((await t.c.outbox.findOne({ _id: a._id }))?.status).toBe('pending');
    expect((await t.c.outbox.findOne({ _id: b._id }))).toMatchObject({ status: 'processing', leaseOwner: 'w-other' });
  });

  it('replay of an unknown or non-dead-lettered record is refused and writes no audit', async () => {
    const c = mkConsumer();
    const before = await t.c.audit.countDocuments({ action: 'outbox.replay' });
    await expect(c.replay('evt_missing', { principalId: 'usr_admin', requestId: rid() })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const d = await ev('test.notdead');
    await expect(c.replay(d._id, { principalId: 'usr_admin', requestId: rid() })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(await t.c.audit.countDocuments({ action: 'outbox.replay' })).toBe(before);
  });

  it('a replayed copy keeps the original payload and type, the original stays dead-lettered with a pointer', async () => {
    const c = mkConsumer();
    c.register({ name: 'dies', matches: ['test.dies'], handle: async () => { throw new Error('fatal'); } });
    const d = await ev('test.dies');
    await t.c.outbox.updateOne({ _id: d._id }, { $set: { maxAttempts: 1 } });
    expect(await c.process((await c.claim())!)).toBe('dead_letter');
    const copy = await c.replay(d._id, { principalId: 'usr_admin', requestId: rid() });
    expect(copy).toMatchObject({ type: 'test.dies', payload: { n: 1 }, attempts: 0, replayOf: d._id, status: 'pending', maxAttempts: 1 });
    const orig = (await t.c.outbox.findOne({ _id: d._id }))!;
    expect(orig.status).toBe('dead_letter');
    expect(orig.lastError).toBe(`replayed as ${copy._id}`);
  });

  it('stats groups records by status', async () => {
    const c = mkConsumer();
    await ev('test.stats');
    const s = await c.stats();
    expect(s['pending']).toBeGreaterThanOrEqual(1);
    expect(s['done']).toBeGreaterThanOrEqual(1);
  });
});
