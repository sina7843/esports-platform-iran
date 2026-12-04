import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Container } from '@esp/core';

/**
 * Kavenegar delivery callback (configured in the Kavenegar panel as
 * `{PUBLIC_API_ORIGIN}/api/v1/sms/kavenegar/delivery/{KAVENEGAR_CALLBACK_TOKEN}`). Kavenegar sends `messageid` and
 * `status`, as POST form fields or GET query. The path token is the only authentication; it is compared in constant
 * time and the route answers 404 while no token is configured.
 *
 * Recording: notification SMS sends are tracked in `notifications.channels[]` by providerRef, so a final status moves
 * that channel to delivered/failed (same transition as NotificationService.pollDelivery). OTP sends are not stored
 * with a providerRef, so an unmatched report is written to the audit log instead.
 * Status codes mirror adapters/kavenegar.ts `kavenegarDelivery`: 10 delivered; 6/11/13/14/100 failed.
 */
const sha = (s: string) => createHash('sha256').update(s).digest();
const tokenOk = (expected: string, given: string) => timingSafeEqual(sha(expected), sha(given));

export function smsWebhookRoutes(app: FastifyInstance, container: Container): void {
  const { c, audit, config } = container;
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 4096 }, (_req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(body as string)));
  });

  const handler = async (req: FastifyRequest<{ Params: { token: string } }>, reply: FastifyReply) => {
    const expected = config.KAVENEGAR_CALLBACK_TOKEN;
    if (!expected || !tokenOk(expected, req.params.token)) {
      return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'not found', requestId: req.id } });
    }
    const src = { ...((req.query as Record<string, unknown>) ?? {}), ...((req.body as Record<string, unknown> | undefined) ?? {}) };
    const messageid = String(src['messageid'] ?? '').trim();
    const status = Number(src['status']);
    if (!/^\d{1,20}$/.test(messageid) || !Number.isInteger(status)) {
      return reply.status(400).send({ error: { code: 'VALIDATION_FAILED', message: 'messageid and status are required', requestId: req.id } });
    }
    const outcome = status === 10 ? 'delivered' : [6, 11, 13, 14, 100].includes(status) ? 'failed' : 'pending';
    if (outcome === 'pending') return { ok: true };
    const now = new Date().toISOString();
    const set = outcome === 'delivered' ? { 'channels.$.status': 'delivered', 'channels.$.deliveredAt': now } : { 'channels.$.status': 'failed', 'channels.$.lastError': `provider reported undelivered (status ${status})` };
    const r = await c.notifications.updateOne({ channels: { $elemMatch: { channel: 'sms', providerRef: messageid, status: 'sent' } } }, { $set: set });
    if (!r.matchedCount && !(await c.notifications.findOne({ channels: { $elemMatch: { channel: 'sms', providerRef: messageid } } }, { projection: { _id: 1 } }))) {
      await audit.append({ actorPrincipalId: 'system:sms', action: 'sms.delivery_report', target: { type: 'sms_message', id: messageid }, scope: { type: 'site', id: 'site' }, outcome: outcome === 'delivered' ? 'success' : 'failed', details: { provider: 'kavenegar', status }, requestId: req.id });
    }
    return { ok: true };
  };

  // The secret token is in the URL, and Fastify's info-level request logs print req.url: keep this route at warn
  // (or quieter, if the app already is) so the token never reaches the log pipeline.
  const logLevel = ['silent', 'fatal', 'error'].includes(config.LOG_LEVEL) ? config.LOG_LEVEL : 'warn';
  const opts = { logLevel, config: { rateLimit: { max: 600, timeWindow: '1 minute' } }, schema: { tags: ['integrations'], hide: true } };
  app.post<{ Params: { token: string } }>('/sms/kavenegar/delivery/:token', opts, handler);
  app.get<{ Params: { token: string } }>('/sms/kavenegar/delivery/:token', opts, handler);
}
