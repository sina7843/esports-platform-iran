import { afterEach, expect, it, vi } from 'vitest';
import type { RealtimeEvent } from '@esp/contracts';
import type { Collections } from '../db/collections.js';
import type { Acl } from '../acl/acl.js';
import type { Sessions } from '../identity/sessions.js';
import { Realtime } from './realtime.js';

afterEach(() => vi.restoreAllMocks());

it('a reveal timer that fires before visibleAt re-arms instead of losing the event', async () => {
  const c = {
    counters: { findOneAndUpdate: async () => ({ value: 1 }), findOne: async () => null },
    realtime: { insertOne: async () => undefined, find: () => ({ sort: () => ({ limit: () => ({ toArray: async () => [] }) }) }) },
  } as unknown as Collections;
  const rt = new Realtime(c, {} as Acl, {} as Sessions);
  const got: RealtimeEvent[] = [];
  rt.subscribe({ principalId: null, sessionId: null }, { after: 0, channels: null, onEvent: (e) => got.push(e), onClose: () => undefined });
  await new Promise((r) => setTimeout(r, 20));

  // the wall clock runs 60 ms behind the timers, so the first timer is guaranteed to be early
  const real = Date.now.bind(Date);
  const start = real();
  const visibleAt = new Date(start + 50).toISOString();
  await rt.publish({ channel: 'x', type: 'result', audience: { kind: 'public' }, payload: {}, visibleAt });
  vi.spyOn(Date, 'now').mockImplementation(() => real() - 60);
  await new Promise((r) => setTimeout(r, 80));
  expect(got).toHaveLength(0);
  await new Promise((r) => setTimeout(r, 150));
  expect(got).toHaveLength(1);
  rt.close();
});
