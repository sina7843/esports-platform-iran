import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DomainError, SITE_SCOPE } from '@esp/contracts';
import { DevVideoAdapter } from '../adapters/dev.js';
import { CommunityService } from '../community/community.js';
import { seedIds } from '../db/seed.js';
import { rid, testContainer } from '../test/harness.js';
import { CREATE_GRACE_MS, ClassService, MAX_LIVE_MS, MAX_READY_MS } from './classes.js';
import { CourseService } from './courses.js';
import { VideoService } from './videos.js';

let t: Awaited<ReturnType<typeof testContainer>>;
let courses: CourseService;
let classes: ClassService;
let chat: CommunityService;
const teacher = seedIds.organizer;
const student = seedIds.player;
const other = seedIds.captain;
const stranger = seedIds.referee;

beforeAll(async () => {
  t = await testContainer({ seed: true });
  courses = new CourseService(t);
  classes = new ClassService(t);
  chat = new CommunityService(t);
  await t.acl.grant({ principalId: teacher, role: 'teacher', scope: SITE_SCOPE, expiresAt: null, reason: 'test' }, { principalId: seedIds.admin, requestId: rid() });
});
afterAll(async () => {
  await t.drop();
});
beforeEach(async () => {
  vi.restoreAllMocks();
  await t.c.chatMessages.deleteMany({ roomId: /^cls:/ }); // the per-minute limit counts across rooms
});

/** A published course with two students and one live session. */
async function room(upTo: 'idle' | 'ready' | 'live' = 'live') {
  const c = await courses.create({ title: 'آموزش CS2', description: 'از صفر تا رقابت', gameId: null, coverFileId: null, capacity: null, mode: 'online' }, teacher, rid());
  const s = await courses.addSession(c._id, { title: 'جلسه ۱', description: '', kind: 'live', startsAt: new Date().toISOString() }, teacher, rid());
  await courses.setState(c._id, 'published', teacher, rid());
  for (const p of [student, other]) await courses.enroll(c._id, p, rid());
  if (upTo !== 'idle') await classes.prepare(s._id, teacher, rid());
  if (upTo === 'live') await classes.start(s._id, teacher, rid());
  return { courseId: c._id, id: s._id, room: `cls:${s._id}` };
}
const live = async (id: string) => (await t.c.courseSessions.findOne({ _id: id }))!.live!;

describe('class lifecycle', () => {
  it('only the teacher prepares and sees the stream key, which is stored nowhere', async () => {
    const { id } = await room('idle');
    for (const p of [seedIds.admin, student, stranger]) await expect(classes.prepare(id, p, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await classes.prepare(id, teacher, rid());
    for (const p of [seedIds.admin, student]) await expect(classes.ingest(id, p)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const { ingestUrl } = await classes.ingest(id, teacher);
    expect(ingestUrl).toMatch(/^rtmp:/);
    for (const col of await t.dbh.db.listCollections().toArray()) expect(JSON.stringify(await t.dbh.db.collection(col.name).find().toArray()), col.name).not.toContain('rtmp:');
  });

  it('two clicks create one stream, and a failed creation can be repeated', async () => {
    const { id } = await room('idle');
    const create = vi.spyOn(DevVideoAdapter.prototype, 'createStream').mockRejectedValueOnce(new DomainError('RATE_LIMITED', 'busy'));
    await expect(classes.prepare(id, teacher, rid())).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    const r = await Promise.allSettled([classes.prepare(id, teacher, rid()), classes.prepare(id, teacher, rid())]);
    expect(r.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('cancelling frees the class, but not while the provider is still creating the stream', async () => {
    const { id } = await room('ready');
    await classes.cancel(id, teacher);
    expect(await live(id)).toMatchObject({ state: 'idle', streamId: null });
    const del = vi.spyOn(DevVideoAdapter.prototype, 'deleteStream');
    vi.spyOn(DevVideoAdapter.prototype, 'createStream').mockImplementationOnce(async () => {
      await expect(classes.cancel(id, teacher)).rejects.toMatchObject({ code: 'ILLEGAL_TRANSITION' });
      await expect(courses.removeSession(id, teacher, rid())).rejects.toMatchObject({ code: 'CONFLICT' });
      await t.c.courseSessions.updateOne({ _id: id }, { $set: { 'live.preparedAt': new Date(Date.now() - CREATE_GRACE_MS - 1000).toISOString() } });
      await classes.cancel(id, teacher); // looks like a crash by now
      return { streamId: 'late', playerUrl: null };
    });
    await expect(classes.prepare(id, teacher, rid())).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(del).toHaveBeenCalledWith('late');
    expect(await live(id)).toMatchObject({ state: 'idle', streamId: null });
  });

  it('starting needs a prepared class and rings the bell of active students once, without SMS', async () => {
    const r = await room('idle');
    await expect(classes.start(r.id, teacher, rid())).rejects.toMatchObject({ code: 'ILLEGAL_TRANSITION' });
    await courses.withdraw(r.courseId, other, rid());
    await classes.prepare(r.id, teacher, rid());
    await classes.start(r.id, teacher, rid());
    await t.consumer.drain();
    const redelivered = await t.c.outbox.updateMany({ 'aggregate.id': r.id }, { $set: { status: 'pending', nextAttemptAt: new Date().toISOString() } });
    expect(redelivered.modifiedCount).toBe(1);
    await t.consumer.drain();
    const sent = await t.c.notifications.find({ link: `/academy/sessions/${r.id}` }).toArray();
    expect(sent.map((n) => n.principalId)).toEqual([student]);
    expect(Object.fromEntries(sent[0]!.channels.map((c) => [c.channel, c.status]))).toEqual({ in_app: 'sent', sms: 'skipped', email: 'skipped', push: 'skipped' });
  });

  it('ending works while the provider is down; the job deletes the stream later', async () => {
    const { id } = await room();
    const del = vi.spyOn(DevVideoAdapter.prototype, 'deleteStream').mockRejectedValueOnce(new DomainError('VALIDATION_FAILED', 'down'));
    await classes.finish(id, teacher, rid());
    expect((await live(id)).state).toBe('ended');
    expect((await live(id)).streamId).not.toBeNull();
    await classes.sweep();
    expect(del).toHaveBeenCalledTimes(2);
    expect((await live(id)).streamId).toBeNull();
    await expect(classes.finish(id, teacher, rid())).rejects.toMatchObject({ code: 'ILLEGAL_TRANSITION' });
  });

  it('a prepared class does not start after its course is archived', async () => {
    const r = await room('ready');
    await courses.setState(r.courseId, 'archived', teacher, rid());
    await expect(classes.start(r.id, teacher, rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  });

  it('a site admin can end a live class but not start one', async () => {
    const ready = await room('ready');
    await expect(classes.start(ready.id, seedIds.admin, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const { id } = await room();
    await expect(classes.finish(id, student, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await classes.finish(id, seedIds.admin, rid());
    expect(await live(id)).toMatchObject({ state: 'ended', streamId: null });
    expect(await t.c.audit.findOne({ action: 'course.class.finish', actorPrincipalId: seedIds.admin })).toMatchObject({ details: { sessionId: id } });
  });

  it('the job ends a forgotten class and drops an unused preparation, and leaves current ones alone', async () => {
    const forgotten = await room();
    const unused = await room('ready');
    await classes.sweep(Date.now() + MAX_LIVE_MS - 60_000);
    expect([(await live(forgotten.id)).state, (await live(unused.id)).state]).toEqual(['live', 'ready']);
    await classes.sweep(Date.now() + MAX_LIVE_MS + 60_000);
    expect(await live(forgotten.id)).toMatchObject({ state: 'ended', streamId: null });
    expect((await live(unused.id)).state).toBe('ready');
    await classes.sweep(Date.now() + MAX_READY_MS + 60_000);
    expect(await live(unused.id)).toMatchObject({ state: 'idle', streamId: null });
  });
});

describe('class chat', () => {
  const texts = async (roomId: string, who: string) => (await chat.messages(roomId, who, { limit: 50 })).map((m) => m.text);

  it('is read and written by the teacher and active students only', async () => {
    const r = await room();
    await chat.send(r.room, 'سلام', student);
    await chat.send(r.room, 'خوش آمدید', teacher);
    expect((await texts(r.room, other)).sort()).toEqual(['خوش آمدید', 'سلام'].sort());
    for (const f of [() => chat.send(r.room, 'x', stranger), () => texts(r.room, stranger)]) await expect(f()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(chat.send(r.room, 'x', seedIds.admin)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const events = async (principalId: string | null) => (await t.realtime.poll({ principalId, sessionId: principalId && (await t.sessions.create(principalId)).session._id }, 0, [`chat:${r.room}`], 100)).events.length;
    expect(await events(student)).toBeGreaterThan(0);
    expect([await events(null), await events(stranger)]).toEqual([0, 0]);
    await courses.withdraw(r.courseId, student, rid());
    await expect(texts(r.room, student)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('is written only while the class is live and stays readable after it', async () => {
    const r = await room('ready');
    await expect(chat.send(r.room, 'زود', student)).rejects.toMatchObject({ code: 'ILLEGAL_TRANSITION' });
    await classes.start(r.id, teacher, rid());
    await chat.send(r.room, 'سلام', student);
    await classes.finish(r.id, teacher, rid());
    await expect(chat.send(r.room, 'دیر', student)).rejects.toMatchObject({ code: 'ILLEGAL_TRANSITION' });
    expect(await texts(r.room, student)).toEqual(['سلام']);
  });

  it('the teacher mutes, unmutes and hides; students cannot', async () => {
    const r = await room();
    const m = await chat.send(r.room, 'ناسزا', student);
    await expect(classes.mute(r.id, other, true, student, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(classes.hideMessage(r.id, m._id, other, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(classes.mute(r.id, stranger, true, teacher, rid())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const elsewhere = await room();
    await expect(classes.hideMessage(elsewhere.id, m._id, teacher, rid())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await classes.hideMessage(r.id, m._id, teacher, rid());
    expect(await chat.messages(r.room, other, { limit: 5 })).toMatchObject([{ text: '', removed: true }]);

    await classes.mute(r.id, student, true, teacher, rid());
    await expect(chat.send(r.room, 'باز', student)).rejects.toMatchObject({ code: 'FORBIDDEN', details: { reason: 'muted' } });
    const v = new VideoService(t);
    expect(await v.watch(r.id, student)).toMatchObject({ muted: true, live: { state: 'live' } });
    expect(await v.watch(r.id, student)).not.toHaveProperty('mutedIds');
    expect(await v.watch(r.id, teacher)).toMatchObject({ mutedIds: [student] });
    await classes.mute(r.id, student, false, teacher, rid());
    await chat.send(r.room, 'ببخشید', student);
  });

  it('a student who blocks the teacher cannot write unseen', async () => {
    const r = await room();
    await t.c.blocks.insertOne({ _id: `${student}:${teacher}`, blockerId: student, blockedId: teacher, createdAt: new Date().toISOString() } as never);
    await chat.send(r.room, 'پنهانی', student);
    expect(await texts(r.room, teacher)).toEqual(['پنهانی']);
    await t.c.blocks.deleteOne({ blockerId: student, blockedId: teacher });
  });

  it('keeps the site limits: ten messages a minute, and reports reach the moderators', async () => {
    const r = await room();
    let last = '';
    for (let i = 0; i < 10; i++) last = (await chat.send(r.room, `پیام ${i}`, student))._id;
    await expect(chat.send(r.room, 'یازدهم', student)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    const report = await chat.report({ targetType: 'chat', targetId: last, reason: 'اسپم' }, other);
    expect((await chat.queue(seedIds.admin, rid())).map((x) => x._id)).toContain(report._id);
  });
});
