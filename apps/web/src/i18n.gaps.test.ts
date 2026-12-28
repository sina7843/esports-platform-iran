import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { ErrorCodes } from '@esp/contracts';
import { approvalLabel, digitLocale, honorLabel, num, stateLabel, t, type MessageKey } from './i18n';
import { fa } from './locales/fa';
import { en } from './locales/en';
import { setDigits, setLocale } from './settings';
import { ApiClientError, request } from './api/client';
import { errorText, isForbidden, toClientError } from './errors';
import { useLoad } from './useLoad';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => { setLocale('fa'); setDigits('fa'); });
afterEach(() => { vi.unstubAllGlobals(); setLocale('fa'); setDigits('fa'); });

describe('i18n', () => {
  it('no two redesign modules define the same key: the later one would silently replace the copy of the other page', () => {
    const owner = new Map<string, string>();
    const shared: string[] = [];
    for (const [file, m] of Object.entries(import.meta.glob<{ fa: Record<string, string> }>('./locales/redesign/*.ts', { eager: true }))) {
      for (const k of Object.keys(m.fa)) {
        if (owner.has(k)) shared.push(`${k}: ${owner.get(k)} and ${file}`);
        owner.set(k, file);
      }
    }
    expect(shared).toEqual([]);
  });

  it('interpolates params and blanks missing ones; unknown keys fall back to the key', () => {
    expect(t('lg.phoneHint' as MessageKey, { sample: '۰۹۱۲' })).toContain('۰۹۱۲');
    expect(t('lg.phoneHint' as MessageKey)).not.toContain('۰۹۱۲');
    expect(t('no.such.key' as MessageKey)).toBe('no.such.key');
  });

  it('every API error code has a Persian and an English message', () => {
    for (const code of [...Object.values(ErrorCodes), 'NETWORK', 'UNKNOWN']) {
      const key = `err.${code}` as MessageKey;
      expect(fa[key], `fa ${key}`).toBeTruthy();
      expect(en[key], `en ${key}`).toBeTruthy();
      expect(fa[key], `fa ${key} is Persian`).toMatch(/[؀-ۿ]/);
    }
  });

  it('every fa key exists in en and vice versa', () => {
    const missingEn = Object.keys(fa).filter((k) => !(k in en));
    const missingFa = Object.keys(en).filter((k) => !(k in fa));
    expect(missingEn).toEqual([]);
    expect(missingFa).toEqual([]);
  });

  it('num(): Persian digits only when locale fa AND digits fa', () => {
    expect(num(1405)).toBe('۱۴۰۵');
    expect(digitLocale()).toBe('fa');
    setDigits('latn');
    expect(num(1405)).toBe('1405');
    setDigits('fa');
    setLocale('en');
    expect(digitLocale()).toBe('en');
    expect(num('Round 12')).toBe('Round 12');
  });

  it('stateLabel/approvalLabel: Persian labels in fa, title-cased in en, raw fallback for unknown states', () => {
    expect(stateLabel('in_progress')).toBe('در حال انجام');
    expect(stateLabel('mystery_state')).toBe('mystery_state');
    expect(approvalLabel('approved')).toBe('تأییدشده');
    setLocale('en');
    expect(stateLabel('waiting_referee')).toBe('Waiting referee');
    expect(approvalLabel('pending')).toBe('Pending');
  });

  it('honorLabel keeps a special award title untranslated', () => {
    expect(honorLabel('MVP')).toBe('MVP');
  });
});

describe('api client error mapping', () => {
  it('maps the error envelope, keeps requestId/details and status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json(409, { error: { code: 'VERSION_CONFLICT', message: 'stale', requestId: 'req_7', details: { current: 3 } } })));
    const e = await request('PATCH', '/x', { body: { a: 1 } }).catch((x: unknown) => x as ApiClientError);
    expect(e).toBeInstanceOf(ApiClientError);
    expect(e).toMatchObject({ code: 'VERSION_CONFLICT', requestId: 'req_7', status: 409, details: { current: 3 } });
  });

  it('a non-JSON error body becomes UNKNOWN with the HTTP status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>bad gateway</html>', { status: 502, statusText: 'Bad Gateway' })));
    const e = (await request('GET', '/x').catch((x: unknown) => x)) as ApiClientError;
    expect(e).toMatchObject({ code: 'UNKNOWN', status: 502, requestId: null });
  });

  it('fetch rejection becomes NETWORK; 204 resolves undefined', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    expect(await request('GET', '/x').catch((x: ApiClientError) => x.code)).toBe('NETWORK');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    expect(await request('DELETE', '/x')).toBeUndefined();
  });

  it('non-GET sends the CSRF header and JSON body; GET drops empty query values and sends no body', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(200, {}));
    vi.stubGlobal('fetch', fetchMock);
    await request('GET', '/events', { query: { q: 'سیمرغ', page: 2, empty: '', skip: undefined } });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`/api/v1/events?q=${encodeURIComponent('سیمرغ').replace(/%20/g, '+')}&page=2`);
    expect(init.body).toBeUndefined();
    expect((init.headers as Record<string, string>)['X-Requested-With']).toBeUndefined();
    await request('POST', '/x', { body: { n: 1 } });
    const init2 = fetchMock.mock.calls[1]?.[1] as RequestInit;
    expect((init2.headers as Record<string, string>)['X-Requested-With']).toBe('fetch');
    expect((init2.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    expect(init2.body).toBe('{"n":1}');
    expect(init2.credentials).toBe('include');
  });
});

describe('errors helpers', () => {
  it('toClientError wraps foreign errors as UNKNOWN and passes ApiClientError through', () => {
    const own = new ApiClientError({ code: 'FORBIDDEN', message: 'x', status: 403 });
    expect(toClientError(own)).toBe(own);
    expect(toClientError(new Error('boom'))).toMatchObject({ code: 'UNKNOWN', message: 'boom', status: 0 });
    expect(toClientError('str')).toMatchObject({ code: 'UNKNOWN', message: 'Unknown' });
  });

  it('isForbidden covers FORBIDDEN and UNAUTHENTICATED only; errorText is localised', () => {
    expect(isForbidden(new ApiClientError({ code: 'UNAUTHENTICATED', message: '', status: 401 }))).toBe(true);
    expect(isForbidden(new ApiClientError({ code: 'NOT_FOUND', message: '', status: 404 }))).toBe(false);
    expect(isForbidden(null)).toBe(false);
    expect(errorText('NETWORK')).toBe(fa['err.NETWORK' as MessageKey]);
    setLocale('en');
    expect(errorText('NETWORK')).toBe(en['err.NETWORK' as MessageKey]);
  });
});

describe('useLoad', () => {
  it('loads on mount, exposes the error, and load() retries clearing the old error', async () => {
    const fn = vi.fn().mockRejectedValueOnce(new ApiClientError({ code: 'INTERNAL', message: 'x', status: 500, requestId: 'r1' })).mockResolvedValueOnce([1, 2]);
    let api!: ReturnType<typeof useLoad<number[]>>;
    mount(defineComponent({ setup() { api = useLoad(fn); return () => h('i'); } }));
    expect(api.loading.value).toBe(true);
    await flushPromises();
    expect(api.loading.value).toBe(false);
    expect(api.error.value?.code).toBe('INTERNAL');
    expect(api.data.value).toBeNull();
    const p = api.load();
    expect(api.error.value).toBeNull();
    await p;
    expect(api.data.value).toEqual([1, 2]);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('immediate=false does not call on mount', async () => {
    const fn = vi.fn().mockResolvedValue(1);
    mount(defineComponent({ setup() { useLoad(fn, false); return () => h('i'); } }));
    await flushPromises();
    expect(fn).not.toHaveBeenCalled();
  });
});
