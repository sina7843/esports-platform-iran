import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DomainError, SITE_SCOPE } from '@esp/contracts';
import { DevVideoAdapter } from '../adapters/dev.js';
import { AccountService } from '../identity/account.js';
import { DataRequestService } from '../admin/privacy.js';
import { seedIds } from '../db/seed.js';
import { rid, testContainer } from '../test/harness.js';
import { CourseService } from './courses.js';
import { ABANDONED_MS, VideoService } from './videos.js';

let t: Awaited<ReturnType<typeof testContainer>>;
let svc: CourseService;
const teacher = seedIds.organizer;
const other = seedIds.referee;
const student = seedIds.player;
const admin = () => ({ principalId: seedIds.admin, requestId: rid() });
const makeTeacher = (principalId: string) => t.acl.grant({ principalId, role: 'teacher', scope: SITE_SCOPE, expiresAt: null, reason: 'test' }, admin());

beforeAll(async () => {
  t = await testContainer({ seed: true });
  svc = new CourseService(t);
  for (const p of [teacher, other]) await makeTeacher(p);
});
afterAll(async () => {
  await t.drop();
});

const base = { title: 'آموزش CS2', description: 'از صفر تا رقابت', gameId: null, coverFileId: null, capacity: null };
const live = { title: 'جلسه ۱', description: '', kind: 'live' as const, startsAt: new Date(Date.now() + 3600_000).toISOString() };
const video = { title: 'جلسه ۲', description: '', kind: 'video' as const, startsAt: null };
async function published(mode: 'online' | 'offline' | 'hybrid' = 'hybrid', capacity: number | null = null) {
  const c = await svc.create({ ...base, mode, capacity }, teacher, rid());
  const s = await svc.addSession(c._id, mode === 'offline' ? video : live, teacher, rid());
  await svc.setState(c._id, 'published', teacher, rid());
  return { courseId: c._id, sessionId: s._id };
}
const course = async (id: string) => (await t.c.courses.findOne({ _id: id }))!;

describe('courses and sessions', () => {
  it('only a teacher creates courses, and only the owner or an admin manages one', async () => {
    await expect(svc.create({ ...base, mode: 'online' }, student, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const { courseId } = await published();
    await expect(svc.setState(courseId, 'archived', other, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await svc.setState(courseId, 'archived', seedIds.admin, rid());
    await expect(svc.setState(courseId, 'published', teacher, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await svc.setState(courseId, 'published', seedIds.admin, rid())).state).toBe('published');
  });

  it('losing the teacher role ends management at once', async () => {
    const { courseId } = await published();
    const g = (await t.c.grants.findOne({ principalId: teacher, role: 'teacher', revokedAt: null }))!;
    await t.acl.revoke(g._id, admin(), 'test');
    await expect(svc.setState(courseId, 'archived', teacher, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await makeTeacher(teacher);
  });

  it('session kinds follow the course mode', async () => {
    const on = await svc.create({ ...base, mode: 'online' }, teacher, rid());
    await expect(svc.addSession(on._id, video, teacher, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const off = await svc.create({ ...base, mode: 'offline' }, teacher, rid());
    await expect(svc.addSession(off._id, live, teacher, rid())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('a course is published with a session and keeps its last one', async () => {
    const c = await svc.create({ ...base, mode: 'online' }, teacher, rid());
    await expect(svc.setState(c._id, 'published', teacher, rid())).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    const { sessionId } = await published();
    await expect(svc.removeSession(sessionId, teacher, rid())).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await t.c.courseSessions.findOne({ _id: sessionId })).not.toBeNull();
  });

  it('a partial update keeps the other fields and refuses a stale version', async () => {
    const c = await svc.create({ ...base, mode: 'online', capacity: 5 }, teacher, rid());
    const u = await svc.update(c._id, { title: 'عنوان تازه', capacity: undefined, expectedVersion: 0 }, teacher, rid());
    expect(u).toMatchObject({ title: 'عنوان تازه', capacity: 5, description: base.description });
    await expect(svc.update(c._id, { title: 'دیگر', expectedVersion: 0 }, teacher, rid())).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
  });
});

describe('enrollment', () => {
  it('the last seat goes to exactly one of two simultaneous students', async () => {
    const { courseId } = await published('online', 1);
    const r = await Promise.allSettled([svc.enroll(courseId, student, rid()), svc.enroll(courseId, seedIds.captain, rid())]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(r.find((x) => x.status === 'rejected')).toMatchObject({ reason: { code: 'CONFLICT' } });
    expect((await course(courseId)).enrolledCount).toBe(1);
  });

  it('enrolling twice counts once; withdrawing frees the seat; the mode stays locked', async () => {
    const { courseId } = await published('online', 1);
    await svc.enroll(courseId, student, rid());
    await svc.enroll(courseId, student, rid());
    expect((await course(courseId)).enrolledCount).toBe(1);
    await svc.withdraw(courseId, student, rid());
    await expect(svc.withdraw(courseId, student, rid())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const c = await course(courseId);
    expect(c.enrolledCount).toBe(0);
    await expect(svc.update(courseId, { mode: 'hybrid', expectedVersion: c.version }, teacher, rid())).rejects.toMatchObject({ code: 'CONFLICT' });
    await svc.enroll(courseId, seedIds.captain, rid());
    expect((await course(courseId)).enrolledCount).toBe(1);
  });

  it('capacity never drops below the enrolled count', async () => {
    const { courseId } = await published('online');
    await svc.enroll(courseId, student, rid());
    await svc.enroll(courseId, seedIds.captain, rid());
    await expect(svc.update(courseId, { capacity: 1, expectedVersion: (await course(courseId)).version }, teacher, rid())).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('an enrollment does not make the open edit form of the teacher stale', async () => {
    const { courseId } = await published('online');
    const { version } = await course(courseId);
    await svc.enroll(courseId, student, rid());
    expect(await svc.update(courseId, { title: 'عنوان تازه', expectedVersion: version }, teacher, rid())).toMatchObject({ title: 'عنوان تازه', enrolledCount: 1 });
  });

  it('deleting an account frees its seats and closes the courses it taught', async () => {
    const leaver = 'usr_academy_leaver';
    await t.c.principals.insertOne({ ...(await t.c.principals.findOne({ _id: student }))!, _id: leaver });
    const { courseId } = await published('online', 1);
    await svc.enroll(courseId, leaver, rid());
    const own = await published('online');
    await t.c.courses.updateOne({ _id: own.courseId }, { $set: { teacherId: leaver } });
    expect(JSON.stringify((await new DataRequestService(t).exportAll(leaver, rid())).data)).toContain(own.courseId);
    await new AccountService(t).anonymize(leaver, seedIds.admin, rid());
    expect((await course(courseId)).enrolledCount).toBe(0);
    await svc.enroll(courseId, student, rid());
    expect((await course(own.courseId)).state).toBe('archived');
  });

  it('drafts are invisible to others; an archived course stays open to its students only', async () => {
    const d = await svc.create({ ...base, mode: 'online' }, teacher, rid());
    await expect(svc.detail(d._id, student)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(svc.enroll(d._id, student, rid())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const { courseId } = await published();
    await svc.enroll(courseId, student, rid());
    await svc.setState(courseId, 'archived', teacher, rid());
    expect((await svc.detail(courseId, student)).enrolled).toBe(true);
    await expect(svc.detail(courseId, null)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(svc.enroll(courseId, seedIds.captain, rid())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await svc.list()).some((c) => c.id === courseId)).toBe(false);
    expect((await svc.mine(student)).some((c) => c.id === courseId)).toBe(true);
  });

  it('enrollments are part of the personal data export', async () => {
    const { courseId } = await published();
    await svc.enroll(courseId, student, rid());
    expect(JSON.stringify((await new DataRequestService(t).exportAll(student, rid())).data)).toContain(courseId);
  });
});

describe('session videos', () => {
  const videos = () => new VideoService(t);
  const bytes = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(20)]);
  const file = { filename: 'a.mp4', size: bytes.length, contentType: 'video/mp4' };
  const stored = async (id: string) => (await t.c.courseSessions.findOne({ _id: id }))!.video;
  async function uploaded(sessionId: string) {
    const v = videos();
    await v.start(sessionId, file, teacher);
    await v.chunk(sessionId, 0, bytes, teacher);
    await v.complete(sessionId, teacher);
  }

  it('only whoever manages the course uploads, and only a real video', async () => {
    const { sessionId } = await published('offline');
    const v = videos();
    for (const p of [other, student]) await expect(v.start(sessionId, file, p)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await v.start(sessionId, file, teacher);
    await expect(v.chunk(sessionId, 0, bytes, other)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(v.chunk(sessionId, 0, Buffer.alloc(20, 'x'), teacher)).rejects.toMatchObject({ code: 'UNSUPPORTED_MEDIA_TYPE' });
    await expect(v.chunk(sessionId, 0, Buffer.concat([bytes, bytes]), teacher)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('continues an interrupted upload and reports the real offset for a repeated chunk', async () => {
    const { sessionId } = await published('offline');
    const v = videos();
    await v.start(sessionId, file, teacher);
    await v.chunk(sessionId, 0, bytes.subarray(0, 16), teacher);
    await expect(v.chunk(sessionId, 0, bytes.subarray(0, 16), teacher)).rejects.toMatchObject({ code: 'CONFLICT', details: { offset: 16 } });
    await expect(v.complete(sessionId, teacher)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect((await v.start(sessionId, file, teacher)).offset).toBe(16);
    expect((await v.start(sessionId, { ...file, filename: 'b.mp4' }, teacher)).offset).toBe(0); // another file starts over
  });

  it('is watchable by students only, after processing, until they leave', async () => {
    const { courseId, sessionId } = await published('offline');
    const v = videos();
    await svc.enroll(courseId, student, rid());
    await uploaded(sessionId);
    expect((await v.watch(sessionId, student)).video).toMatchObject({ state: 'processing', playerUrl: null });
    await expect(v.start(sessionId, file, teacher)).rejects.toMatchObject({ code: 'CONFLICT' });
    await v.pollProcessing();
    expect(await v.watch(sessionId, student)).toMatchObject({ canManage: false, simulated: true, video: { state: 'ready' } });
    await expect(v.watch(sessionId, seedIds.captain)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await svc.withdraw(courseId, student, rid());
    await expect(v.watch(sessionId, student)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('completing twice registers one video, and a failed registration can be repeated', async () => {
    const { sessionId } = await published('offline');
    const v = videos();
    await v.start(sessionId, file, teacher);
    await v.chunk(sessionId, 0, bytes, teacher);
    const create = vi.spyOn(DevVideoAdapter.prototype, 'createVideo').mockRejectedValueOnce(new DomainError('VALIDATION_FAILED', 'no'));
    try {
      await expect(v.complete(sessionId, teacher)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      expect((await stored(sessionId))!.state).toBe('uploading');
      await Promise.allSettled([v.complete(sessionId, teacher), v.complete(sessionId, teacher)]);
      expect(create).toHaveBeenCalledTimes(2);
      expect((await stored(sessionId))!.videoId).toBeTruthy();
    } finally {
      create.mockRestore();
    }
  });

  it('removing deletes at the provider, and replacing a failed video does too', async () => {
    const { sessionId } = await published('offline');
    const v = videos();
    const del = vi.spyOn(DevVideoAdapter.prototype, 'deleteVideo');
    try {
      await uploaded(sessionId);
      const first = (await stored(sessionId))!.videoId;
      await t.c.courseSessions.updateOne({ _id: sessionId }, { $set: { 'video.state': 'failed' } });
      expect((await v.start(sessionId, file, teacher)).offset).toBe(0);
      expect(del).toHaveBeenLastCalledWith(first);
      await v.chunk(sessionId, 0, bytes, teacher);
      await v.complete(sessionId, teacher);
      const second = (await stored(sessionId))!.videoId;
      await v.remove(sessionId, teacher, rid());
      expect(del).toHaveBeenLastCalledWith(second);
      expect(await stored(sessionId)).toBeNull();
    } finally {
      del.mockRestore();
    }
  });

  it('no unfinished upload stays at the provider: replaced, discarded, lost to another tab or abandoned', async () => {
    const v = videos();
    const del = vi.spyOn(DevVideoAdapter.prototype, 'deleteUpload');
    try {
      const { sessionId } = await published('offline');
      const upload = async () => (await stored(sessionId))!.uploadId;
      await v.start(sessionId, file, teacher);
      const first = await upload();
      await v.start(sessionId, { ...file, filename: 'b.mp4' }, teacher);
      expect(del).toHaveBeenLastCalledWith(first);
      const second = await upload();
      await v.remove(sessionId, teacher, rid());
      expect(del).toHaveBeenLastCalledWith(second);

      del.mockClear();
      const r = await Promise.allSettled([v.start(sessionId, file, teacher), v.start(sessionId, { ...file, filename: 'c.mp4' }, teacher)]);
      expect(del).toHaveBeenCalledTimes(1);
      expect(del).not.toHaveBeenCalledWith(await upload());
      expect(r.some((x) => x.status === 'fulfilled')).toBe(true);

      const last = await upload();
      await v.sweepAbandoned(Date.now() + ABANDONED_MS - 60_000);
      expect(await upload()).toBe(last);
      await v.sweepAbandoned(Date.now() + ABANDONED_MS + 60_000);
      expect(del).toHaveBeenLastCalledWith(last);
      expect(await stored(sessionId)).toBeNull();
    } finally {
      del.mockRestore();
    }
  });

  it('a live session takes a video only in a hybrid course and after the class', async () => {
    const v = videos();
    const online = await published('online');
    const hybrid = await published('hybrid');
    for (const s of [online, hybrid]) await expect(v.start(s.sessionId, file, teacher)).rejects.toMatchObject({ code: 'CONFLICT' });
    await t.c.courseSessions.updateMany({ _id: { $in: [online.sessionId, hybrid.sessionId] } }, { $set: { 'live.state': 'ended' } });
    await expect(v.start(online.sessionId, file, teacher)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await v.start(hybrid.sessionId, file, teacher)).offset).toBe(0);
  });
});
