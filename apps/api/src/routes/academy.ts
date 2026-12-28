import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { CourseCreateSchema, CoursePatchSchema, CourseStateSchema, ErrorResponse, SessionCreateSchema, SessionPatchSchema } from '@esp/contracts';
import { CourseService, type Container } from '@esp/core';

const Id = z.object({ id: z.string().min(1).max(64) });
const Out = z.record(z.string(), z.unknown());
const Items = z.object({ items: z.array(Out) });
const Ok = z.object({ ok: z.literal(true) });
const ok = { ok: true as const };
const errors = { 400: ErrorResponse, 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, 409: ErrorResponse, 412: ErrorResponse, 429: ErrorResponse };
const tags = ['academy'];

/** Academy: free courses, their sessions and enrollment. Every write re-checks ownership or role in the service. */
export function academyRoutes(app: FastifyInstance, ct: Container): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const courses = new CourseService(ct);
  const me = (req: { requireAuth(): { principal: { _id: string } } }) => req.requireAuth().principal._id;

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
}
