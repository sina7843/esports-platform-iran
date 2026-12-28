import { DomainError, SITE_SCOPE, type CourseMode, type SessionKind } from '@esp/contracts';
import type { Container } from '../container.js';
import type { CourseDoc, CourseSessionDoc } from '../db/collections-academy.js';
import { newId } from '../ids.js';
import { canManage, isEnrolled, managed, managedSession } from './access.js';

const iso = () => new Date().toISOString();
const ALLOWED: Record<CourseMode, readonly SessionKind[]> = { online: ['live'], offline: ['video'], hybrid: ['live', 'video'] };
type CourseInput = Pick<CourseDoc, 'title' | 'description' | 'mode' | 'gameId' | 'coverFileId' | 'capacity'>;
type Patch<T> = { [K in keyof T]?: T[K] | undefined };
/** Drops undefined keys, which MongoDB would otherwise store as null. */
const defined = (o: object): Record<string, unknown> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

export class CourseService {
  constructor(private readonly ct: Container) {}
  private get c() { return this.ct.c; }
  private audit(actor: string, action: string, courseId: string, details: Record<string, unknown>, requestId: string) {
    return this.ct.audit.append({ actorPrincipalId: actor, action, target: { type: 'course', id: courseId }, scope: SITE_SCOPE, outcome: 'success', details, requestId });
  }
  private async check(input: Patch<CourseInput>, actor: string, keepCover: string | null = null) {
    if (input.gameId && !(await this.c.games.findOne({ _id: input.gameId }, { projection: { _id: 1 } }))) throw new DomainError('VALIDATION_FAILED', 'unknown game');
    if (input.coverFileId && input.coverFileId !== keepCover) {
      const f = await this.ct.files.get(input.coverFileId);
      if (!f || f.ownerPrincipalId !== actor || f.visibility !== 'public' || f.quarantined || !f.mimeType.startsWith('image/')) throw new DomainError('VALIDATION_FAILED', 'cover must be one of your own public images');
    }
  }

  async create(input: CourseInput, actor: string, requestId: string): Promise<CourseDoc> {
    await this.ct.acl.require(actor, 'course.teach', SITE_SCOPE, requestId);
    await this.check(input, actor);
    const doc: CourseDoc = { _id: newId('crs'), teacherId: actor, ...input, state: 'draft', enrolledCount: 0, publishedAt: null, createdAt: iso(), updatedAt: iso(), version: 0 };
    await this.c.courses.insertOne(doc);
    await this.audit(actor, 'course.create', doc._id, { mode: doc.mode }, requestId);
    return doc;
  }

  async update(id: string, input: Patch<CourseInput> & { expectedVersion: number }, actor: string, requestId: string): Promise<CourseDoc> {
    const course = await managed(this.ct, id, actor);
    const { expectedVersion, ...set } = input;
    await this.check(set, actor, course.coverFileId);
    if (set.mode && set.mode !== course.mode) {
      if (await this.c.enrollments.findOne({ courseId: id })) throw new DomainError('CONFLICT', 'the mode is locked after the first enrollment');
      if (await this.c.courseSessions.findOne({ courseId: id, kind: { $nin: [...ALLOWED[set.mode]] } })) throw new DomainError('CONFLICT', 'existing sessions do not fit this mode');
    }
    if (set.capacity != null && set.capacity < course.enrolledCount) throw new DomainError('CONFLICT', 'capacity is below the number of enrolled students');
    // enrolledCount in the filter: a seat taken between the read and the write must not pass the two checks above
    const r = await this.c.courses.findOneAndUpdate({ _id: id, version: expectedVersion, enrolledCount: course.enrolledCount }, { $set: { ...defined(set), updatedAt: iso() }, $inc: { version: 1 } }, { returnDocument: 'after' });
    if (!r) throw new DomainError('VERSION_CONFLICT', 'course was modified');
    await this.audit(actor, 'course.update', id, { fields: Object.keys(defined(set)) }, requestId);
    return r;
  }

  async setState(id: string, to: 'published' | 'archived', actor: string, requestId: string): Promise<CourseDoc> {
    const course = await managed(this.ct, id, actor);
    if (course.state === to) return course;
    if (to === 'archived' && course.state !== 'published') throw new DomainError('ILLEGAL_TRANSITION', 'only a published course is archived');
    if (to === 'published') {
      if (course.state === 'archived') await this.ct.acl.require(actor, 'course.manage_any', SITE_SCOPE, requestId);
      if (!(await this.c.courseSessions.findOne({ courseId: id }))) throw new DomainError('PRECONDITION_FAILED', 'add a session before publishing');
    }
    const r = await this.c.courses.findOneAndUpdate({ _id: id, state: course.state }, { $set: { state: to, updatedAt: iso(), ...(to === 'published' ? { publishedAt: iso() } : {}) }, $inc: { version: 1 } }, { returnDocument: 'after' });
    if (!r) throw new DomainError('VERSION_CONFLICT', 'course was modified');
    await this.audit(actor, `course.${to}`, id, {}, requestId);
    return r;
  }

  async addSession(courseId: string, input: { title: string; description: string; kind: SessionKind; startsAt: string | null }, actor: string, requestId: string): Promise<CourseSessionDoc> {
    const course = await managed(this.ct, courseId, actor);
    if (!ALLOWED[course.mode].includes(input.kind)) throw new DomainError('VALIDATION_FAILED', `a ${course.mode} course has no ${input.kind} sessions`);
    const last = await this.c.courseSessions.find({ courseId }).sort({ order: -1 }).limit(1).next();
    const doc: CourseSessionDoc = {
      _id: newId('cse'), courseId, ...input, order: (last?.order ?? 0) + 1,
      live: input.kind === 'live' ? { state: 'idle', streamId: null, playerUrl: null, preparedAt: null, startedAt: null, endedAt: null } : null,
      video: null, mutedIds: [], createdAt: iso(), updatedAt: iso(),
    };
    await this.c.courseSessions.insertOne(doc);
    await this.audit(actor, 'course.session.add', courseId, { sessionId: doc._id, kind: doc.kind }, requestId);
    return doc;
  }
  async updateSession(sessionId: string, input: Patch<Pick<CourseSessionDoc, 'title' | 'description' | 'startsAt' | 'order'>>, actor: string): Promise<CourseSessionDoc> {
    const { session } = await managedSession(this.ct, sessionId, actor);
    if (session.kind === 'live' && input.startsAt === null) throw new DomainError('VALIDATION_FAILED', 'a live session needs a start time');
    return (await this.c.courseSessions.findOneAndUpdate({ _id: sessionId }, { $set: { ...defined(input), updatedAt: iso() } }, { returnDocument: 'after' }))!;
  }
  async removeSession(sessionId: string, actor: string, requestId: string): Promise<void> {
    const { session, course } = await managedSession(this.ct, sessionId, actor);
    // the filter repeats the check, so an upload or class started meanwhile is never orphaned at the provider
    const r = await this.c.courseSessions.deleteOne({ _id: sessionId, video: null, 'live.streamId': null, 'live.state': { $nin: ['ready', 'live'] } });
    if (!r.deletedCount) throw new DomainError('CONFLICT', 'remove the video or end the class first');
    if (course.state === 'published' && !(await this.c.courseSessions.findOne({ courseId: course._id }))) {
      await this.c.courseSessions.insertOne(session);
      throw new DomainError('CONFLICT', 'a published course keeps at least one session');
    }
    await this.audit(actor, 'course.session.remove', course._id, { sessionId }, requestId);
  }

  async enroll(courseId: string, actor: string, requestId: string): Promise<void> {
    const _id = `${courseId}:${actor}`;
    await this.ct.dbh.withTransaction(async (s) => {
      const course = await this.c.courses.findOne({ _id: courseId, state: 'published' }, { session: s });
      if (!course) throw new DomainError('NOT_FOUND', 'course not found');
      if (course.teacherId === actor) throw new DomainError('CONFLICT', 'you teach this course');
      if (await this.c.enrollments.findOne({ _id, state: 'active' }, { session: s })) return;
      if (course.capacity !== null && course.enrolledCount >= course.capacity) throw new DomainError('CONFLICT', 'the course is full', { reason: 'full' });
      // two transactions writing the same course conflict; the driver retries the loser, which then sees the new count
      await this.c.courses.updateOne({ _id: courseId }, { $inc: { enrolledCount: 1 } }, { session: s });
      await this.c.enrollments.updateOne({ _id }, { $set: { courseId, principalId: actor, state: 'active', enrolledAt: iso(), withdrawnAt: null } }, { upsert: true, session: s });
    });
    await this.audit(actor, 'course.enroll', courseId, {}, requestId);
  }
  async withdraw(courseId: string, actor: string, requestId: string): Promise<void> {
    await this.ct.dbh.withTransaction(async (s) => {
      const r = await this.c.enrollments.updateOne({ _id: `${courseId}:${actor}`, state: 'active' }, { $set: { state: 'withdrawn', withdrawnAt: iso() } }, { session: s });
      if (!r.modifiedCount) throw new DomainError('NOT_FOUND', 'you are not enrolled');
      await this.c.courses.updateOne({ _id: courseId }, { $inc: { enrolledCount: -1 } }, { session: s });
    });
    await this.audit(actor, 'course.withdraw', courseId, {}, requestId);
  }

  private async cards(rows: CourseDoc[]) {
    const names = new Map((await this.c.profiles.find({ _id: { $in: rows.map((r) => r.teacherId) } }, { projection: { nickname: 1 } }).toArray()).map((p) => [p._id, p.nickname]));
    const covers = new Map((await this.c.files.find({ _id: { $in: rows.flatMap((r) => r.coverFileId ?? []) }, visibility: 'public', quarantined: false }).toArray()).map((f) => [f._id, f.publicUrl]));
    return rows.map((r) => ({
      id: r._id, title: r.title, description: r.description, mode: r.mode, gameId: r.gameId, coverFileId: r.coverFileId, coverUrl: covers.get(r.coverFileId ?? '') ?? null,
      capacity: r.capacity, enrolledCount: r.enrolledCount, state: r.state, teacher: { id: r.teacherId, nickname: names.get(r.teacherId) ?? null }, publishedAt: r.publishedAt, version: r.version,
    }));
  }
  // ponytail: newest 100, add cursor paging when there are more courses than that
  async list() { return this.cards(await this.c.courses.find({ state: 'published' }).sort({ publishedAt: -1 }).limit(100).toArray()); }
  async mine(actor: string) {
    const ids = (await this.c.enrollments.find({ principalId: actor, state: 'active' }).toArray()).map((e) => e.courseId);
    return this.cards(await this.c.courses.find({ _id: { $in: ids } }).sort({ publishedAt: -1 }).toArray());
  }
  async teaching(actor: string, requestId: string) {
    const all = await this.ct.acl.can(actor, 'course.manage_any', SITE_SCOPE);
    if (!all) await this.ct.acl.require(actor, 'course.teach', SITE_SCOPE, requestId);
    return this.cards(await this.c.courses.find(all ? {} : { teacherId: actor }).sort({ createdAt: -1 }).limit(200).toArray());
  }
  /** Session titles are public marketing; playback data is never included here. */
  async detail(courseId: string, viewer: string | null) {
    const course = await this.c.courses.findOne({ _id: courseId });
    if (!course) throw new DomainError('NOT_FOUND', 'course not found');
    const manager = await canManage(this.ct, course, viewer);
    const enrolled = await isEnrolled(this.ct, courseId, viewer);
    if (!manager && course.state !== 'published' && !(enrolled && course.state === 'archived')) throw new DomainError('NOT_FOUND', 'course not found');
    const sessions = await this.c.courseSessions.find({ courseId }).sort({ order: 1 }).toArray();
    return {
      ...(await this.cards([course]))[0]!, enrolled, canManage: manager,
      sessions: sessions.map((s) => ({ id: s._id, kind: s.kind, title: s.title, description: s.description, order: s.order, startsAt: s.startsAt, liveState: s.live?.state ?? null, videoState: s.video?.state ?? null, durationSeconds: s.video?.durationSeconds ?? null, ...(manager ? { videoFile: s.video?.filename ?? null } : {}) })),
    };
  }
}
