import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ErrorResponse, Permissions } from '@esp/contracts';
import { DirectoryService, type Container } from '@esp/core';

const errs = { 400: ErrorResponse, 401: ErrorResponse };
const MAX_IDS = 50;
const Ids = z
  .string()
  .max(MAX_IDS * 65)
  .transform((s) => [...new Set(s.split(',').filter(Boolean))])
  .pipe(z.array(z.string().max(64)).min(1).max(MAX_IDS));

/** Names for internal ids, and the scopes a person works in: pages show and pick names, never ids. */
export function directoryRoutes(app: FastifyInstance, container: Container): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const svc = new DirectoryService(container);

  r.get('/directory/names', {
    schema: {
      tags: ['directory'], summary: 'Display names for comma-separated ids (ids the viewer may not see are left out)', querystring: z.object({ ids: Ids }),
      response: { 200: z.object({ items: z.array(z.object({ id: z.string(), label: z.string(), href: z.string().nullable() })) }), ...errs },
    },
  }, async (req) => ({ items: await svc.names(req.requireAuth().principal._id, req.query.ids) }));

  r.get('/me/scopes', {
    schema: {
      tags: ['directory'], summary: 'Organizations, teams and events I hold a role in, optionally only where a permission applies', querystring: z.object({ permission: z.enum(Permissions).optional() }),
      response: { 200: z.object({ items: z.array(z.object({ type: z.enum(['organization', 'team', 'event']), id: z.string(), label: z.string(), state: z.string().nullable(), roles: z.array(z.string()) })) }), ...errs },
    },
  }, async (req) => ({ items: await svc.scopes(req.requireAuth().principal._id, req.query.permission) }));
}
