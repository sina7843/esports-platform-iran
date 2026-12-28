import { DomainError, SITE_SCOPE } from '@esp/contracts';
import type { Container } from '../container.js';
import type { CourseDoc } from '../db/collections-academy.js';
import { managedSession, taughtSession } from './access.js';

const iso = (ms = Date.now()) => new Date(ms).toISOString();
const HOUR = 3600_000;
export const MAX_LIVE_MS = 6 * HOUR;
export const MAX_READY_MS = 24 * HOUR;
/** Longer than the provider may take to create a stream. */
export const CREATE_GRACE_MS = 120_000;

/** Live time is billed by the hour, so every path that ends or abandons a class deletes the provider stream. */
export class ClassService {
  constructor(private readonly ct: Container) {}
  private get c() { return this.ct.c; }
  private get api() { return this.ct.adapters.video; }

  // ponytail: every event carries the member list; fine for hundreds, give the class its own audience kind for thousands
  async members(course: CourseDoc): Promise<string[]> {
    return [course.teacherId, ...(await this.c.enrollments.find({ courseId: course._id, state: 'active' }, { projection: { principalId: 1 } }).toArray()).map((e) => e.principalId)];
  }
  private async changed(sessionId: string, course: CourseDoc): Promise<void> {
    await this.ct.realtime.publish({ channel: `chat:cls:${sessionId}`, type: 'class.changed', audience: { kind: 'principals', principalIds: await this.members(course) }, payload: { sessionId } });
  }
  private audit(actor: string, action: string, course: CourseDoc, details: Record<string, unknown>, requestId: string) {
    return this.ct.audit.append({ actorPrincipalId: actor, action, target: { type: 'course', id: course._id }, scope: SITE_SCOPE, outcome: 'success', details, requestId });
  }

  async prepare(sessionId: string, actor: string, requestId: string): Promise<void> {
    const { session, course } = await taughtSession(this.ct, sessionId, actor);
    if (course.state !== 'published') throw new DomainError('PRECONDITION_FAILED', 'publish the course first');
    const preparedAt = iso();
    const mine = { _id: sessionId, 'live.state': 'ready' as const, 'live.preparedAt': preparedAt };
    // claim first: a double click must not create two paid streams
    const claimed = await this.c.courseSessions.updateOne({ _id: sessionId, 'live.state': 'idle', 'live.streamId': null }, { $set: { 'live.state': 'ready', 'live.preparedAt': preparedAt } });
    if (!claimed.modifiedCount) throw new DomainError('ILLEGAL_TRANSITION', 'the class is already prepared or over');
    let stream: { streamId: string; playerUrl: string | null };
    try {
      const slug = `class${sessionId.replace(/[^a-z0-9]/gi, '').toLowerCase()}${Date.now().toString(36)}`;
      stream = await this.api.createStream({ title: session.title, slug });
    } catch (e) {
      await this.c.courseSessions.updateOne(mine, { $set: { 'live.state': 'idle', 'live.preparedAt': null } });
      throw e;
    }
    const kept = await this.c.courseSessions.updateOne(mine, { $set: { 'live.streamId': stream.streamId, 'live.playerUrl': stream.playerUrl } });
    if (!kept.matchedCount) {
      await this.api.deleteStream(stream.streamId); // cancelled after the grace period while the provider was still working
      throw new DomainError('CONFLICT', 'the preparation was cancelled');
    }
    await this.audit(actor, 'course.class.prepare', course, { sessionId }, requestId);
  }
  /** Back to idle; after a grace period also the way out when a crash left a prepared class without a stream. */
  async cancel(sessionId: string, actor: string): Promise<void> {
    await taughtSession(this.ct, sessionId, actor);
    if (!(await this.unprepare(sessionId))) throw new DomainError('ILLEGAL_TRANSITION', 'the class is not waiting to start');
  }
  private async unprepare(sessionId: string): Promise<boolean> {
    // not while the stream is being created: its id would be lost and the provider would keep it
    const settled = [{ 'live.streamId': { $ne: null } }, { 'live.preparedAt': { $lt: iso(Date.now() - CREATE_GRACE_MS) } }];
    const s = await this.c.courseSessions.findOneAndUpdate({ _id: sessionId, 'live.state': 'ready', $or: settled }, { $set: { 'live.state': 'idle', 'live.preparedAt': null } }, { returnDocument: 'after' });
    if (s) await this.dropStream(sessionId, s.live!.streamId);
    return !!s;
  }

  /** For OBS. The address carries the stream key: it is read from the provider each time and never stored. */
  async ingest(sessionId: string, actor: string) {
    const { session, course } = await taughtSession(this.ct, sessionId, actor);
    const l = session.live;
    if (!l?.streamId || (l.state !== 'ready' && l.state !== 'live')) throw new DomainError('ILLEGAL_TRANSITION', 'prepare the class first');
    const i = await this.api.classStream(l.streamId);
    if (i.playerUrl && i.playerUrl !== l.playerUrl) {
      await this.c.courseSessions.updateOne({ _id: sessionId, 'live.streamId': l.streamId }, { $set: { 'live.playerUrl': i.playerUrl } });
      if (l.state === 'live') await this.changed(sessionId, course); // viewers are already waiting for the player
    }
    return { ingestUrl: i.ingestUrl, status: i.status };
  }

  async start(sessionId: string, actor: string, requestId: string): Promise<void> {
    const { course } = await taughtSession(this.ct, sessionId, actor);
    if (course.state !== 'published') throw new DomainError('PRECONDITION_FAILED', 'publish the course first');
    await this.ct.dbh.withTransaction(async (s) => {
      const r = await this.c.courseSessions.updateOne({ _id: sessionId, 'live.state': 'ready', 'live.streamId': { $ne: null } }, { $set: { 'live.state': 'live', 'live.startedAt': iso() } }, { session: s });
      if (!r.modifiedCount) throw new DomainError('ILLEGAL_TRANSITION', 'prepare the class first');
      await this.ct.outbox.append({ type: 'academy.class.started', aggregate: { type: 'course_session', id: sessionId }, aggregateVersion: 0, actor: { principalId: actor, kind: 'user' }, payload: { sessionId }, correlationId: requestId }, s);
    });
    await this.changed(sessionId, course);
    await this.audit(actor, 'course.class.start', course, { sessionId }, requestId);
  }
  /** The teacher, or a site admin who has to stop a stream. */
  async finish(sessionId: string, actor: string, requestId: string): Promise<void> {
    const { course } = await managedSession(this.ct, sessionId, actor);
    if (!(await this.end(sessionId))) throw new DomainError('ILLEGAL_TRANSITION', 'the class is not live');
    await this.audit(actor, 'course.class.finish', course, { sessionId }, requestId);
  }
  private async end(sessionId: string): Promise<boolean> {
    const s = await this.c.courseSessions.findOneAndUpdate({ _id: sessionId, 'live.state': 'live' }, { $set: { 'live.state': 'ended', 'live.endedAt': iso() } }, { returnDocument: 'after' });
    if (!s) return false;
    await this.dropStream(sessionId, s.live!.streamId);
    const course = await this.c.courses.findOne({ _id: s.courseId });
    if (course) await this.changed(sessionId, course);
    return true;
  }
  /** Best effort now; `sweep` repeats it until the provider confirms. */
  private async dropStream(sessionId: string, streamId: string | null): Promise<void> {
    if (!streamId) return;
    try {
      await this.api.deleteStream(streamId);
      await this.c.courseSessions.updateOne({ _id: sessionId, 'live.streamId': streamId }, { $set: { 'live.streamId': null, 'live.playerUrl': null } });
    } catch (err) {
      this.ct.logger.warn({ err, sessionId }, 'stream not deleted yet');
    }
  }
  /** Worker: forgotten classes, abandoned preparations and streams the provider has not confirmed as deleted. */
  async sweep(now = Date.now()): Promise<void> {
    const ids = async (q: Record<string, unknown>) => (await this.c.courseSessions.find(q, { projection: { _id: 1 } }).toArray()).map((s) => s._id);
    const each = async (list: string[], fn: (id: string) => Promise<unknown>) => {
      for (const id of list) await fn(id).catch((err: unknown) => this.ct.logger.warn({ err, sessionId: id }, 'class sweep failed'));
    };
    await each(await ids({ 'live.state': 'live', 'live.startedAt': { $lt: iso(now - MAX_LIVE_MS) } }), (id) => this.end(id));
    await each(await ids({ 'live.state': 'ready', 'live.preparedAt': { $lt: iso(now - MAX_READY_MS) } }), (id) => this.unprepare(id));
    for (const s of await this.c.courseSessions.find({ 'live.state': { $in: ['idle', 'ended'] }, 'live.streamId': { $ne: null } }).toArray()) await this.dropStream(s._id, s.live!.streamId);
  }

  // ---- moderation by the teacher
  async mute(sessionId: string, principalId: string, muted: boolean, actor: string, requestId: string): Promise<void> {
    const { course } = await taughtSession(this.ct, sessionId, actor);
    if (muted && !(await this.c.enrollments.findOne({ _id: `${course._id}:${principalId}` }))) throw new DomainError('NOT_FOUND', 'not a student of this course');
    await this.c.courseSessions.updateOne({ _id: sessionId }, muted ? { $addToSet: { mutedIds: principalId } } : { $pull: { mutedIds: principalId } });
    await this.changed(sessionId, course);
    await this.audit(actor, muted ? 'course.chat.mute' : 'course.chat.unmute', course, { sessionId, principalId }, requestId);
  }
  async hideMessage(sessionId: string, messageId: string, actor: string, requestId: string): Promise<void> {
    const { course } = await taughtSession(this.ct, sessionId, actor);
    const r = await this.c.chatMessages.updateOne({ _id: messageId, roomId: `cls:${sessionId}`, hidden: null }, { $set: { hidden: { by: actor, reason: 'removed by the teacher', at: iso() } } });
    if (!r.modifiedCount) throw new DomainError('NOT_FOUND', 'message not found');
    await this.changed(sessionId, course);
    await this.audit(actor, 'course.chat.hide', course, { sessionId, messageId }, requestId);
  }
}
