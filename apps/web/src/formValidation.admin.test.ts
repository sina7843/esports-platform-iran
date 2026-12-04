import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory } from 'vue-router';
import AdminUsersView from './views/AdminUsersView.vue';
import AdminSettingsView from './views/AdminSettingsView.vue';
import { createAppRouter } from './router';
import { resetSession, setMe } from './session';
import { setLocale } from './settings';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const calls: Array<{ method: string; url: string; body: Record<string, unknown> | undefined }> = [];
const asAdmin = () => setMe({ principal: { id: 'usr_a', displayName: 'admin', locale: 'fa', timeZone: 'Asia/Tehran', kind: 'user' }, session: { id: 's1', principalId: 'usr_a', createdAt: '', expiresAt: '', lastSeenAt: '', revokedAt: null, userAgent: null, current: true }, grants: [{ id: 'g1', principalId: 'usr_a', role: 'platform_admin', scope: { type: 'site', id: 'site' }, grantedBy: 'x', grantedAt: '', expiresAt: null, revokedAt: null, reason: null }] } as never);
function stub(get: (url: string) => unknown) {
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ method, url: String(url), body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined });
    return Promise.resolve(json(200, method === 'GET' ? get(String(url)) : { ok: true }));
  }));
}
async function at(path: string, component: unknown) {
  asAdmin();
  const router = createAppRouter(createMemoryHistory());
  await router.push(path);
  await router.isReady();
  const w = mount(component as never, { global: { plugins: [router] }, attachTo: document.body });
  await flushPromises();
  return w;
}
beforeEach(() => {
  setLocale('fa');
  resetSession();
  vi.unstubAllGlobals();
  calls.length = 0;
  document.body.innerHTML = '';
});

describe('admin forms', () => {
  it('users search: a one-character query is blocked with an error; a valid query is sent once', async () => {
    stub(() => ({ items: [] }));
    const w = await at('/admin/users', AdminUsersView);
    const input = w.get('#u-q');
    await input.setValue('a');
    (input.element as HTMLInputElement).form!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flushPromises();
    expect(calls.filter((c) => c.url.includes('/admin/users'))).toHaveLength(0);
    expect(w.find('#u-q-error').exists()).toBe(true);
    await input.setValue('رضا');
    (input.element as HTMLInputElement).form!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flushPromises();
    const sent = calls.filter((c) => c.url.includes('/admin/users'));
    expect(sent).toHaveLength(1);
    expect(decodeURIComponent(sent[0]!.url)).toContain('q=رضا');
    expect(w.find('#u-q-error').exists()).toBe(false);
  });

  it('settings save stays disabled without a 5+ character reason and sends nothing', async () => {
    stub((url) => (url.includes('/admin/health') ? { at: '2026-12-04T00:00:00Z', alerts: [], providers: [], outbox: {}, outboxLagSeconds: 0, realtime: { lastSeq: 0, lastAt: null, floor: 0 }, notifications: { pending: 0, failed: 0 }, webhooks: { pending: 0, dead: 0 }, lastBackup: null, disk: null } : { keys: ['maintenance.banner'], items: [] }));
    const w = await at('/admin/settings', AdminSettingsView);
    const fields = w.findAll('input');
    const saveBtn = () => w.findAll('button').find((b) => b.text() === 'ذخیره')!;
    await fields[0]!.setValue('"hello"');
    await fields[1]!.setValue('کم');
    expect(saveBtn().attributes('disabled')).toBeDefined();
    await saveBtn().trigger('click');
    await flushPromises();
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
    await fields[1]!.setValue('اعلام تعمیرات شبانه');
    expect(saveBtn().attributes('disabled')).toBeUndefined();
    await saveBtn().trigger('click');
    await flushPromises();
    const put = calls.filter((c) => c.method === 'PUT');
    expect(put).toHaveLength(1);
    expect(put[0]!.body).toMatchObject({ reason: 'اعلام تعمیرات شبانه' });
  });
});
