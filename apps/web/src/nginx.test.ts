import { describe, expect, it } from 'vitest';
import conf from '../nginx.conf?raw';
import shell from './components/AppShell.vue?raw';

/** nginx drops every inherited header in a location that has its own `add_header`, so one stray line undoes the policy. */
describe('nginx.conf security headers', () => {
  const csp = Object.fromEntries((/Content-Security-Policy "([^"]+)"/.exec(conf)?.[1] ?? '').split(';').map((d) => d.trim().split(' ')).map(([k, ...v]) => [k, v]));

  it('sets CSP and HSTS for the whole site and no location overrides them', () => {
    const server = conf.slice(conf.indexOf('server {'));
    const [top, ...locations] = server.split(/^ {4}location /m);
    for (const h of ['Content-Security-Policy', 'Strict-Transport-Security', 'X-Content-Type-Options', 'X-Frame-Options', 'Referrer-Policy']) expect(top, h).toContain(`add_header ${h} `);
    for (const l of locations) expect(l).not.toContain('add_header');
  });

  it('lets the uploads the API accepts reach it', () => {
    const api = conf.slice(conf.indexOf('location /api/'), conf.indexOf('location /assets/'));
    expect(Number(/client_max_body_size (\d+)m;/.exec(api)?.[1])).toBeGreaterThan(25);
  });

  it('runs only our own scripts and allows the one foreign image the footer shows', () => {
    expect(csp['script-src']).toEqual(["'self'"]);
    expect(csp['default-src']).toEqual(["'self'"]);
    expect(csp['frame-ancestors']).toEqual(["'none'"]);
    const foreign = [...new Set([...shell.matchAll(/src: `(https:\/\/[^/`]+)/g)].map((m) => m[1]!))];
    expect(foreign).toHaveLength(1);
    expect(csp['img-src']).toEqual(["'self'", 'data:', ...foreign]);
  });
});
