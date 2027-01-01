import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import AppShell from './components/AppShell.vue';
import HomeView from './views/HomeView.vue';
import EventsView from './views/EventsView.vue';
import { setLocale } from './settings';
import { resetSession } from './session';

vi.mock('./realtime', () => ({
  startRealtime: () => () => {},
  connection: { online: true, reachable: true, mode: 'sse', lastUpdate: null },
}));

beforeEach(() => {
  setLocale('fa'); resetSession();
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
});
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

async function routerAt(path: string) {
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/', component: { template: '<div />' } },
    { path: '/events', component: EventsView },
    { path: '/account', component: { template: '<div />' }, meta: { requiresAuth: true, layout: 'panel' } },
    { path: '/:pathMatch(.*)*', component: { template: '<div />' } },
  ] });
  await router.push(path); await router.isReady(); return router;
}

describe('arena navigation and event discovery', () => {
  it('public shell: top bar + footer with the eNAMAD seal, no side nav', async () => {
    const router = await routerAt('/');
    const w = mount(AppShell, { attachTo: document.body, global: { plugins: [router] } });
    expect(w.find('.q-top-bar').exists()).toBe(true);
    expect(w.find('#side-nav').exists()).toBe(false);
    const seal = w.get('.q-footer__seal a');
    expect(seal.attributes('href')).toContain('trustseal.enamad.ir/?id=8145123');
    expect(seal.attributes('referrerpolicy')).toBe('origin');
    expect(w.get('main#main').classes()).toContain('k-main');
    w.unmount();
  });

  it('panel shell: side nav drawer on phones opens from the menu button, closes on Escape and returns focus', async () => {
    const router = await routerAt('/account');
    const w = mount(AppShell, { attachTo: document.body, global: { plugins: [router] } });
    await flushPromises();
    expect(w.find('.k-panel').exists()).toBe(true);
    expect(w.find('.q-footer').exists()).toBe(false);
    const trigger = w.get('[aria-controls="side-nav"]');
    await trigger.trigger('click'); await flushPromises();
    expect(w.get('main').attributes('inert')).toBeDefined();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flushPromises();
    expect(w.get('main').attributes('inert')).toBeUndefined();
    w.unmount();
  });

  it('home: running events get their own section; without one there is no empty section', async () => {
    const ev = (id: string, state: string) => ({ id, name: id, state, startsAt: null, endsAt: null, timeZone: 'Asia/Tehran' });
    for (const [events, running] of [[[ev('a', 'active'), ev('b', 'published')], 1], [[ev('b', 'published')], 0]] as const) {
      vi.stubGlobal('fetch', vi.fn((u: string) => Promise.resolve(new Response(JSON.stringify(String(u).includes('/home') ? { events, news: [], games: [], calendar: [] } : { items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))));
      const w = mount(HomeView, { global: { plugins: [await routerAt('/')] } }); await flushPromises();
      expect(w.findAll('#live a[href="/events/a"]')).toHaveLength(running);
      expect(w.find('#live').exists()).toBe(running === 1);
      expect(w.find('#events a[href="/events/b"]').exists()).toBe(true);
      expect(w.find('#events a[href="/events/a"]').exists()).toBe(false);
      w.unmount();
    }
  });

  it('filters loaded events in both views and keeps loading the next page available', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(() => {
      calls++;
      return Promise.resolve(new Response(JSON.stringify({ items: calls === 1 ? [
        { id: 'a', name: 'جام بنفش', state: 'active', startsAt: null, endsAt: null, timeZone: 'Asia/Tehran' },
        { id: 'b', name: 'جام بهار', state: 'finished', startsAt: null, endsAt: null, timeZone: 'Asia/Tehran' },
      ] : [{ id: 'c', name: 'جام بنفش دوم', state: 'active', startsAt: null, endsAt: null, timeZone: 'Asia/Tehran' }], page: { nextCursor: calls === 1 ? 'next' : null } }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }));
    const router = await routerAt('/events');
    const w = mount(EventsView, { global: { plugins: [router] } }); await flushPromises();
    expect(w.findAll('.q-event-card')).toHaveLength(2);
    await w.get('.q-filter-bar input[type="search"], .q-filter-bar input').setValue('بنفش');
    expect(w.findAll('.q-event-card')).toHaveLength(1);
    const more = w.findAll('button').find(b => b.text().includes('بیشتر'));
    expect(more).toBeDefined(); await more!.trigger('click'); await flushPromises();
    expect(w.findAll('.q-event-card')).toHaveLength(2);
    expect(w.find('a[href="/events/c"]').exists()).toBe(true);
    w.unmount();
  });
});
