import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { headersFor as served, parseHeaders } from '../scripts/headers.mjs';

const rules = parseHeaders(readFileSync(join(import.meta.dirname, '..', 'public', '_headers'), 'utf8'));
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
    expect(allowed).toContain('wss:');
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

  it('keeps search engines and AI crawlers out in robots.txt', () => {
    const robots = readFileSync(join(import.meta.dirname, '..', 'public', 'robots.txt'), 'utf8');
    expect(robots).toMatch(/User-agent: \*\nDisallow: \//);
    for (const agent of ['GPTBot', 'ClaudeBot', 'PerplexityBot', 'Google-Extended', 'CCBot']) expect(robots).toContain(`User-agent: ${agent}`);
  });
});
