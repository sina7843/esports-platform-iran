import { DomainError, SITE_SCOPE, VIDEO_CHUNK_BYTES } from '@esp/contracts';
import type { Container } from '../container.js';
import type { CourseDoc, CourseSessionDoc, SessionVideo } from '../db/collections-academy.js';
import { managedSession, memberSession, isEnrolled } from './access.js';

const iso = () => new Date().toISOString();
const REGISTER_GRACE_MS = 600_000;
/** An upload without a new chunk, or a failed video, for this long is deleted: stored bytes cost money. */
export const ABANDONED_MS = 7 * 86_400_000;
/** MP4 and MOV carry `ftyp` at byte 4, WebM starts with the EBML magic. */
const looksLikeVideo = (b: Buffer) => b.length >= 12 && (b.toString('latin1', 4, 8) === 'ftyp' || b.readUInt32BE(0) === 0x1a45dfa3);
const accepts = (c: CourseDoc, s: CourseSessionDoc) => s.kind === 'video' || (c.mode === 'hybrid' && s.live?.state === 'ended');

/** Session videos: resumable upload through our API to the provider, processing and playback. No byte is stored here. */
export class VideoService {
  constructor(private readonly ct: Container) {}
  private get c() { return this.ct.c; }
  private get api() { return this.ct.adapters.video; }
  /** Matches the session only while its video is still the one that was read. */
  private same(s: CourseSessionDoc) {
    return { _id: s._id, 'video.uploadId': s.video?.uploadId ?? null, 'video.state': s.video?.state ?? null, 'video.videoId': s.video?.videoId ?? null } as Record<string, unknown> & { _id: string };
  }

  /** Before the last reference to it goes away. */
  private discard(v: SessionVideo): Promise<void> {
    return v.videoId ? this.api.deleteVideo(v.videoId) : this.api.deleteUpload(v.uploadId);
  }

  async start(sessionId: string, input: { filename: string; size: number; contentType: string }, actor: string): Promise<{ offset: number; chunkBytes: number }> {
    const { session, course } = await managedSession(this.ct, sessionId, actor);
    if (!accepts(course, session)) throw new DomainError('CONFLICT', 'this session does not take a video');
    const v = session.video;
    if (v && v.state !== 'uploading' && v.state !== 'failed') throw new DomainError('CONFLICT', 'remove the current video first');
    if (v?.state === 'uploading' && v.filename === input.filename && v.size === input.size) {
      try {
        return { offset: await this.api.uploadOffset(v.uploadId), chunkBytes: VIDEO_CHUNK_BYTES };
      } catch (e) {
        if (!(e instanceof DomainError && e.code === 'NOT_FOUND')) throw e; // the provider dropped the upload: start over
      }
    }
    if (v) await this.discard(v);
    const { uploadId } = await this.api.createUpload(input);
    const r = await this.c.courseSessions.updateOne(this.same(session), { $set: { video: { state: 'uploading', uploadId, videoId: null, filename: input.filename, size: input.size, playerUrl: null, durationSeconds: null, updatedAt: iso() }, updatedAt: iso() } });
    if (!r.matchedCount) {
      await this.api.deleteUpload(uploadId);
      throw new DomainError('CONFLICT', 'the session changed meanwhile');
    }
    return { offset: 0, chunkBytes: VIDEO_CHUNK_BYTES };
  }

  private async uploading(sessionId: string, actor: string) {
    const { session } = await managedSession(this.ct, sessionId, actor);
    if (session.video?.state !== 'uploading') throw new DomainError('CONFLICT', 'no upload in progress');
    return { session, video: session.video };
  }
  async chunk(sessionId: string, offset: number, data: Buffer, actor: string): Promise<{ offset: number }> {
    const { video } = await this.uploading(sessionId, actor);
    if (!data.length || offset + data.length > video.size) throw new DomainError('VALIDATION_FAILED', 'chunk is outside the file');
    if (offset === 0 && !looksLikeVideo(data)) throw new DomainError('UNSUPPORTED_MEDIA_TYPE', 'this is not a supported video');
    try {
      const r = await this.api.uploadChunk({ uploadId: video.uploadId, offset, data });
      await this.c.courseSessions.updateOne({ _id: sessionId, 'video.uploadId': video.uploadId }, { $set: { 'video.updatedAt': iso() } }); // still in use
      return r;
    } catch (e) {
      if (e instanceof DomainError && e.code === 'CONFLICT') throw new DomainError('CONFLICT', 'wrong offset', { offset: await this.api.uploadOffset(video.uploadId) });
      throw e;
    }
  }
  async complete(sessionId: string, actor: string): Promise<void> {
    const { session, video } = await this.uploading(sessionId, actor);
    if ((await this.api.uploadOffset(video.uploadId)) !== video.size) throw new DomainError('PRECONDITION_FAILED', 'the upload is not finished');
    // claim first: a double click must not create two videos at the provider
    const claimed = await this.c.courseSessions.updateOne(this.same(session), { $set: { 'video.state': 'processing', 'video.updatedAt': iso() } });
    if (!claimed.modifiedCount) return;
    const mine = { _id: sessionId, 'video.uploadId': video.uploadId };
    try {
      const { videoId } = await this.api.createVideo({ uploadId: video.uploadId, title: session.title });
      await this.c.courseSessions.updateOne(mine, { $set: { 'video.videoId': videoId } });
    } catch (e) {
      await this.c.courseSessions.updateOne(mine, { $set: { 'video.state': 'uploading' } });
      throw e;
    }
  }

  async remove(sessionId: string, actor: string, requestId: string): Promise<void> {
    const { session, course } = await managedSession(this.ct, sessionId, actor);
    const v = session.video;
    if (!v) return;
    // a crash between the claim and createVideo leaves no videoId; after the grace period the teacher may start over
    if (!v.videoId && v.state === 'processing' && Date.now() - Date.parse(v.updatedAt) < REGISTER_GRACE_MS) throw new DomainError('CONFLICT', 'wait until the video is registered');
    await this.discard(v);
    const { 'video.state': _state, ...filter } = this.same(session);
    // the worker may move processing to ready meanwhile, which is still this video; a claimed upload is not
    const r = await this.c.courseSessions.updateOne(v.videoId ? { ...filter, _id: sessionId } : this.same(session), { $set: { video: null, updatedAt: iso() } });
    if (!r.matchedCount) throw new DomainError('CONFLICT', 'the session changed meanwhile');
    await this.ct.audit.append({ actorPrincipalId: actor, action: 'course.video.remove', target: { type: 'course', id: course._id }, scope: SITE_SCOPE, outcome: 'success', details: { sessionId }, requestId });
  }

  /** What a member sees on the session page. The player address exists only in this response. */
  async watch(sessionId: string, actor: string, viewerIp?: string) {
    const { session, course, manager } = await memberSession(this.ct, sessionId, actor);
    const v = session.video;
    let playerUrl = v?.state === 'ready' ? v.playerUrl : null;
    if (v?.state === 'ready' && v.videoId && this.ct.config.ARVAN_SECURE_LINK) playerUrl = (await this.api.videoInfo(v.videoId, viewerIp)).playerUrl;
    return {
      id: session._id, title: session.title, description: session.description, kind: session.kind, startsAt: session.startsAt,
      course: { id: course._id, title: course.title, mode: course.mode, teacherId: course.teacherId }, canManage: manager,
      video: v ? { state: v.state, playerUrl, durationSeconds: v.durationSeconds } : null,
      live: session.live ? { state: session.live.state, playerUrl: session.live.state === 'live' ? session.live.playerUrl : null, startedAt: session.live.startedAt } : null,
      canChat: !manager || course.teacherId === actor || (await isEnrolled(this.ct, course._id, actor)), // an admin only reads
      muted: session.mutedIds.includes(actor), ...(manager && course.teacherId === actor ? { mutedIds: session.mutedIds } : {}), simulated: this.api.mode === 'development_double',
    };
  }

  /** Worker: uploads nobody continues and failed videos nobody replaces. */
  async sweepAbandoned(now = Date.now()): Promise<void> {
    const old = { 'video.state': { $in: ['uploading' as const, 'failed' as const] }, 'video.updatedAt': { $lt: new Date(now - ABANDONED_MS).toISOString() } };
    for (const s of await this.c.courseSessions.find(old).limit(50).toArray()) {
      try {
        await this.discard(s.video!);
        await this.c.courseSessions.updateOne(this.same(s), { $set: { video: null } });
      } catch (err) {
        this.ct.logger.warn({ err, sessionId: s._id }, 'abandoned video not deleted yet');
      }
    }
  }
  /** Worker: one provider failure must not stop the others. */
  async pollProcessing(): Promise<void> {
    // oldest check first, so more than 50 waiting videos all get their turn
    for (const s of await this.c.courseSessions.find({ 'video.state': 'processing', 'video.videoId': { $ne: null } }).sort({ 'video.updatedAt': 1 }).limit(50).toArray()) {
      const videoId = s.video!.videoId!;
      try {
        const i = await this.api.videoInfo(videoId);
        await this.c.courseSessions.updateOne({ _id: s._id, 'video.videoId': videoId }, { $set: { 'video.state': i.status, 'video.playerUrl': i.playerUrl, 'video.durationSeconds': i.durationSeconds, 'video.updatedAt': iso() } });
      } catch (err) {
        this.ct.logger.warn({ err, sessionId: s._id }, 'video status check failed');
      }
    }
  }
}
