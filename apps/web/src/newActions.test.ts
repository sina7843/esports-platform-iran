import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory } from 'vue-router';
import IntegrityReport from './components/IntegrityReport.vue';
import MySanctions from './components/MySanctions.vue';
import { createAppRouter } from './router';
import { setMe } from './session';
import { setLocale } from './settings';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const writes = (f: ReturnType<typeof vi.fn>) => f.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST');
async function show(component: unknown, get: unknown) {
  const fetchMock = vi.fn(() => Promise.resolve(json(get)));
  vi.stubGlobal('fetch', fetchMock);
  setMe(null);
  const router = createAppRouter(createMemoryHistory());
  const w = mount(component as never, { attachTo: document.body, global: { plugins: [router] } });
  await flushPromises();
  return { w, fetchMock };
}
beforeEach(() => setLocale('fa'));
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

const sanction = { id: 's1', type: 'warning', points: null, state: 'active', subject: { kind: 'principal', ref: 'u1', displayName: 'علی' }, scope: { kind: 'platform', id: 'platform' }, reason: 'abuse', citation: '4.1', createdAt: '2026-12-01T10:00:00.000Z', until: null, appeal: null };

describe('MySanctions', () => {
  it('a short appeal is refused; a valid one goes out once, trimmed', async () => {
    const { w, fetchMock } = await show(MySanctions, { items: [sanction] });
    await w.get('#ap-s1').setValue('no');
    await w.get('form').trigger('submit'); await flushPromises();
    expect(writes(fetchMock)).toHaveLength(0);
    expect(w.get('#ap-s1').attributes('aria-invalid')).toBe('true');
    await w.get('#ap-s1').setValue('  I was not in that match  ');
    await w.get('form').trigger('submit'); await w.get('form').trigger('submit'); await flushPromises();
    expect(writes(fetchMock)).toHaveLength(1);
    expect(String(writes(fetchMock)[0]![1]!.body)).toContain('"I was not in that match"');
  });
  it('an appealed sanction offers no second appeal', async () => {
    const { w } = await show(MySanctions, { items: [{ ...sanction, appeal: { text: 'please look again', decision: null } }] });
    expect(w.find('form').exists()).toBe(false);
  });
});

describe('IntegrityReport', () => {
  it('needs a person and a description before anything is sent', async () => {
    const { w, fetchMock } = await show(IntegrityReport, { items: [] });
    await w.get('form').trigger('submit'); await flushPromises();
    expect(writes(fetchMock)).toHaveLength(0);
    expect(w.get('#ir-d').attributes('aria-invalid')).toBe('true');
  });
});
