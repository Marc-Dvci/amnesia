import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { headersFor as served, parseHeaders } from '../scripts/headers.mjs';
import { NYM_GATEWAY_PORT } from '../src/lib/worker-allow';

/** A file of the web app, as text. */
const read = (...path: string[]): string => readFileSync(join(import.meta.dirname, '..', ...path), 'utf8');

const rules = parseHeaders(read('public', '_headers'));
const headersFor = (path: string): Map<string, string> => served(rules, path);

const directive = (csp: string | undefined, name: string): string[] =>
  (csp ?? '')
    .split(';')
    .map((d) => d.trim().split(/\s+/))
    .find(([n]) => n === name)
    ?.slice(1) ?? [];

describe('Content-Security-Policy', () => {
  it('lets the page reach its own origin and nothing else', () => {
    const csp = headersFor('/').get('content-security-policy');
    expect(directive(csp, 'connect-src')).toEqual(["'self'"]);
    expect(directive(csp, 'default-src')).toEqual(["'none'"]);
    expect(directive(csp, 'frame-ancestors')).toEqual(["'none'"]);
  });

  it('lets a wallet worker reach only Nym: its directory over HTTPS and gateways over WebSocket', () => {
    const csp = headersFor('/workers/end.worker-abc.js').get('content-security-policy');
    const allowed = directive(csp, 'connect-src');
    expect(allowed.filter((s) => s.startsWith('wss'))).toEqual([`wss://*:${NYM_GATEWAY_PORT}`]);
    for (const source of allowed.filter((s) => s.startsWith('https://'))) expect(source).toMatch(/nym/);
    expect(allowed.some((s) => s.includes('run.app') || s.includes('bnbchain') || s.includes('publicnode'))).toBe(false);
  });

  it('serves the worker one policy, replacing the page policy rather than adding to it', () => {
    const rule = rules.find((r) => r.path === '/workers/*');
    expect(rule?.remove).toContain('content-security-policy');
    expect(rule?.set.filter(([name]) => name.toLowerCase() === 'content-security-policy')).toHaveLength(1);
  });
});

describe('privacy headers', () => {
  it.each(['/', '/workers/end.worker-abc.js', '/circuits/Qm123'])('%s sends no referrer and asks not to be indexed', (path) => {
    const headers = headersFor(path);
    expect(headers.get('referrer-policy')).toBe('no-referrer');
    expect(headers.get('x-robots-tag')).toContain('noindex');
  });

  it('lets every reader in, AI assistants included', () => {
    const robots = read('public', 'robots.txt');
    expect(robots).toMatch(/User-agent: \*\nAllow: \//);
    expect(robots).not.toMatch(/Disallow/);
    expect(headersFor('/').get('x-robots-tag')).toBe('noindex');
  });
});

describe('the page without JavaScript', () => {
  const text = (html: string): string =>
    html
      .replace(/<[^>]+>/g, ' ')
      .replace(/\{[^}]*\}/g, ' ')
      .replace(/\s+/g, ' ');

  it('opens with the same words as the wallet', () => {
    const [page, app] = [read('index.html'), read('src', 'App.tsx')].map((source) =>
      text(source.slice(source.indexOf('<h1>'), source.indexOf('</p>', source.indexOf('<h1>')))),
    );
    expect(page).toContain('The chain forgets who paid.');
    expect(page).toBe(app);
  });

  it('gives the results of the experiment as they were saved', () => {
    interface Setup {
      setup: string;
      pooled: { withdrawals: number; linkedUniquely: number };
    }
    const { setups } = JSON.parse(read('..', '..', 'results', 'linkage', 'linkage.json')) as { setups: Setup[] };
    const total = (list: Setup[], key: keyof Setup['pooled']): number => list.reduce((sum, { pooled }) => sum + pooled[key], 0);
    const without = setups.filter(({ setup }) => setup !== 'amnesia');
    const through = setups.filter(({ setup }) => setup === 'amnesia');
    const page = text(read('index.html'));
    expect(page).toContain(`I sent ${total(setups, 'withdrawals')} payments`);
    expect(page).toContain(`tied ${total(without, 'linkedUniquely')} of ${total(without, 'withdrawals')} payments`);
    expect(page).toContain(`${total(through, 'linkedUniquely')} of ${total(through, 'withdrawals')} through it`);
  });
});
