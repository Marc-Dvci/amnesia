import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { cellOf, summarizeProbes } from '../src/lib/probes';
import type { Probe, Wallet } from '../src/lib/wallet';
import { Probes } from '../src/views/Probes';

const probe = (api: Probe['api'], from: Probe['from'], by: Probe['by'], target = 'https://gw.example/rpc'): Probe => ({
  api,
  from,
  target,
  by,
  refused: by !== 'none',
  detail: '',
});

const allRefused: Probe[] = [
  probe('fetch', 'page', 'guard'),
  probe('xhr', 'page', 'guard'),
  probe('websocket', 'page', 'guard'),
  probe('beacon', 'page', 'guard'),
  probe('image', 'page', 'csp'),
  probe('fetch', 'tunnel worker', 'guard'),
  probe('xhr', 'tunnel worker', 'guard'),
  probe('websocket', 'tunnel worker', 'guard'),
];

describe('summarizeProbes', () => {
  it('counts every refusal and what made it', () => {
    expect(summarizeProbes(allRefused)).toEqual({ total: 8, refused: 8, byGuard: 7, byPolicy: 1, leaked: [] });
  });

  it('lists the attempts that left the browser', () => {
    const leak = probe('beacon', 'page', 'none');
    const summary = summarizeProbes([...allRefused, leak]);
    expect(summary.refused).toBe(8);
    expect(summary.leaked).toEqual([leak]);
  });

  it('counts nothing when nothing was tried', () => {
    expect(summarizeProbes([])).toEqual({ total: 0, refused: 0, byGuard: 0, byPolicy: 0, leaked: [] });
  });
});

describe('cellOf', () => {
  it.each([
    ['guard', [probe('fetch', 'page', 'guard'), probe('fetch', 'page', 'guard', 'https://gw.example/asp')]],
    ['policy', [probe('fetch', 'page', 'csp')]],
    ['both', [probe('fetch', 'page', 'guard'), probe('fetch', 'page', 'csp', 'https://gw.example/asp')]],
    ['left', [probe('fetch', 'page', 'guard'), probe('fetch', 'page', 'none', 'https://gw.example/asp')]],
  ] as const)('reads %s for one API in one place', (expected, probes) => {
    expect(cellOf(probes, 'fetch', 'page')).toBe(expected);
  });

  it('is empty for an API that place does not have', () => {
    expect(cellOf(allRefused, 'image', 'tunnel worker')).toBeUndefined();
  });
});

describe('Probes', () => {
  const wallet = (probes?: Probe[], busy?: string): Wallet => ({ probes, busy, probe: () => Promise.resolve() }) as unknown as Wallet;

  it('offers the check before it runs', () => {
    const html = renderToStaticMarkup(<Probes wallet={wallet()} />);
    expect(html).toContain('Try to go around the tunnel');
    expect(html).not.toContain('<table');
  });

  it('disables the check while the wallet is busy', () => {
    expect(renderToStaticMarkup(<Probes wallet={wallet(undefined, 'Paying')} />)).toMatch(/<button disabled="">/);
  });

  it('reports every attempt refused, with one row per API', () => {
    const html = renderToStaticMarkup(<Probes wallet={wallet(allRefused)} />);
    expect(html).toContain('8 of 8 refused');
    expect(html).toContain('7 by the wallet&#x27;s guard, 1 by the page&#x27;s security policy');
    expect(html.match(/<tr>/g)).toHaveLength(1 + 5);
    expect(html).toContain('not available here');
  });

  it('names a leak in red', () => {
    const html = renderToStaticMarkup(<Probes wallet={wallet([...allRefused, probe('beacon', 'page', 'none')])} />);
    expect(html).toContain('1 left the browser');
    expect(html).toContain('<td class="left">left the browser</td>');
  });
});
