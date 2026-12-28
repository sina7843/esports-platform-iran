import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ChunkQuerySchema, CourseCreateSchema, CoursePatchSchema, CourseStateSchema, DomainError, ErrorResponse, MuteSchema, SessionCreateSchema, SessionPatchSchema, VIDEO_CHUNK_BYTES, VideoUploadStartSchema } from '@esp/contracts';
import { ClassService, CourseService, VideoService, type Container } from '@esp/core';
import { perViewer } from '../plugins/auth.js';

const Id = z.object({ id: z.string().min(1).max(64) });
const Out = z.record(z.string(), z.unknown());
const Items = z.object({ items: z.array(Out) });
const Ok = z.object({ ok: z.literal(true) });
const ok = { ok: true as const };
const errors = { 400: ErrorResponse, 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, 409: ErrorResponse, 412: ErrorResponse, 415: ErrorResponse, 429: ErrorResponse, 503: ErrorResponse };
const tags = ['academy'];

const me = (req: { requireAuth(): { principal: { _id: string } } }) => req.requireAuth().principal._id;

/** Academy: free courses, their sessions, videos and enrollment. Every write re-checks ownership or role in the service. */
export function academyRoutes(app: FastifyInstance, ct: Container): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const courses = new CourseService(ct);
  const videos = new VideoService(ct);
  const classes = new ClassService(ct);

  r.get('/academy/courses', { schema: { tags, response: { 200: Items, ...errors } } }, async () => ({ items: await courses.list() }));
  r.get('/academy/my-courses', { schema: { tags, response: { 200: Items, ...errors } } }, async (req) => ({ items: await courses.mine(me(req)) }));
  r.get('/academy/teaching', { schema: { tags, response: { 200: Items, ...errors } } }, async (req) => ({ items: await courses.teaching(me(req), req.id) }));
  r.get('/academy/courses/:id', { schema: { tags, params: Id, response: { 200: Out, ...errors } } }, async (req) => courses.detail(req.params.id, req.auth?.principal._id ?? null));

  r.post('/academy/courses', { schema: { tags, body: CourseCreateSchema, response: { 200: Out, ...errors } } }, async (req) => {
    const c = await courses.create(req.body, me(req), req.id);
    return courses.detail(c._id, me(req));
  });
  r.patch('/academy/courses/:id', { schema: { tags, params: Id, body: CoursePatchSchema, response: { 200: Out, ...errors } } }, async (req) => {
    await courses.update(req.params.id, req.body, me(req), req.id);
    return courses.detail(req.params.id, me(req));
  });
  r.post('/academy/courses/:id/state', { schema: { tags, params: Id, body: CourseStateSchema, response: { 200: Out, ...errors } } }, async (req) => {
    await courses.setState(req.params.id, req.body.state, me(req), req.id);
    return courses.detail(req.params.id, me(req));
  });
  r.post('/academy/courses/:id/enrollment', { schema: { tags, params: Id, response: { 200: Ok, ...errors } } }, async (req) => {
    await courses.enroll(req.params.id, me(req), req.id);
    return ok;
  });
  r.delete('/academy/courses/:id/enrollment', { schema: { tags, params: Id, response: { 200: Ok, ...errors } } }, async (req) => {
    await courses.withdraw(req.params.id, me(req), req.id);
    return ok;
  });

  r.post('/academy/courses/:id/sessions', { schema: { tags, params: Id, body: SessionCreateSchema, response: { 200: z.object({ id: z.string() }), ...errors } } }, async (req) => ({ id: (await courses.addSession(req.params.id, req.body, me(req), req.id))._id }));
  r.patch('/academy/sessions/:id', { schema: { tags, params: Id, body: SessionPatchSchema, response: { 200: Ok, ...errors } } }, async (req) => {
    await courses.updateSession(req.params.id, req.body, me(req));
    return ok;
  });
  r.delete('/academy/sessions/:id', { schema: { tags, params: Id, response: { 200: Ok, ...errors } } }, async (req) => {
    await courses.removeSession(req.params.id, me(req), req.id);
    return ok;
  });

  r.get('/academy/sessions/:id', { config: perViewer, schema: { tags, params: Id, response: { 200: Out, ...errors } } }, async (req, reply) => {
    void reply.header('Cache-Control', 'no-store'); // carries the player address
    return videos.watch(req.params.id, me(req), req.ip);
  });
  r.post('/academy/sessions/:id/video', { schema: { tags, params: Id, body: VideoUploadStartSchema, response: { 200: z.object({ offset: z.number(), chunkBytes: z.number() }), ...errors } } }, async (req) => videos.start(req.params.id, req.body, me(req)));
  r.post('/academy/sessions/:id/video/complete', { schema: { tags, params: Id, response: { 200: Ok, ...errors } } }, async (req) => {
    await videos.complete(req.params.id, me(req));
    return ok;
  });
  r.delete('/academy/sessions/:id/video', { schema: { tags, params: Id, response: { 200: Ok, ...errors } } }, async (req) => {
    await videos.remove(req.params.id, me(req), req.id);
    return ok;
  });

  for (const step of ['prepare', 'cancel', 'start', 'finish'] as const) {
    r.post(`/academy/sessions/:id/live/${step}`, { schema: { tags, params: Id, response: { 200: Ok, ...errors } } }, async (req) => {
      await classes[step](req.params.id, me(req), req.id);
      return ok;
    });
  }
  r.get('/academy/sessions/:id/live/ingest', { schema: { tags, params: Id, response: { 200: z.object({ ingestUrl: z.string().nullable(), status: z.enum(['live', 'offline', 'unknown']) }), ...errors } } }, async (req, reply) => {
    void reply.header('Cache-Control', 'no-store'); // carries the stream key
    return classes.ingest(req.params.id, me(req));
  });
  r.post('/academy/sessions/:id/mute', { schema: { tags, params: Id, body: MuteSchema, response: { 200: Ok, ...errors } } }, async (req) => {
    await classes.mute(req.params.id, req.body.principalId, req.body.muted, me(req), req.id);
    return ok;
  });
  r.post('/academy/sessions/:id/messages/:messageId/hide', { schema: { tags, params: Id.extend({ messageId: z.string().min(1).max(64) }), response: { 200: Ok, ...errors } } }, async (req) => {
    await classes.hideMessage(req.params.id, req.params.messageId, me(req), req.id);
    return ok;
  });
}

/** Register encapsulated: the raw parser and the larger body limit must not reach the other routes. */
export function academyUploadRoutes(app: FastifyInstance, ct: Container): void {
  const videos = new VideoService(ct);
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: VIDEO_CHUNK_BYTES }, (_req, body, done) => done(null, body));
  app.withTypeProvider<ZodTypeProvider>().patch(
    '/academy/sessions/:id/video',
    // the session is checked before the body is read, so a visitor cannot make the server buffer 8 MB
    { bodyLimit: VIDEO_CHUNK_BYTES, onRequest: async (req) => void me(req), schema: { tags, params: Id, querystring: ChunkQuerySchema, response: { 200: z.object({ offset: z.number() }), ...errors } } },
    async (req) => {
      if (!Buffer.isBuffer(req.body)) throw new DomainError('UNSUPPORTED_MEDIA_TYPE', 'send the chunk as application/octet-stream');
      return videos.chunk(req.params.id, req.query.offset, req.body, me(req));
    },
  );
}
