import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import recorded from '../src/data/recorded.json';
import { SPECTRUM } from '../src/lib/colours';
import { Recorded } from '../src/views/Recorded';
import { Trace } from '../src/views/Trace';

const squares = (html: string, colour: string): number => html.split(`background:${colour}`).length - 1;

describe('Trace', () => {
  it('draws one square per request, in the colour of the address each end came from', () => {
    const html = renderToStaticMarkup(
      <Trace deposit={{ source: 'src-aa', counts: { rpc: 3, faucet: 1 } }} payment={{ source: 'src-bb', counts: { rpc: 2, relayer: 2 } }} />,
    );
    // Each end: its squares plus the swatch in its heading.
    expect(squares(html, SPECTRUM[0])).toBe(4 + 1);
    expect(squares(html, SPECTRUM[1])).toBe(4 + 1);
    expect(html).toContain('came from aa');
    expect(html).toContain('came from bb');
  });

  it('draws both ends in one colour when the services saw one address', () => {
    const html = renderToStaticMarkup(<Trace deposit={{ source: 'src-aa', counts: { rpc: 2 } }} payment={{ source: 'src-aa', counts: { relayer: 1 } }} />);
    expect(squares(html, SPECTRUM[0])).toBe(3 + 2);
    expect(squares(html, SPECTRUM[1])).toBe(0);
  });

  it('marks paying-end reads that name the depositor with the deposit colour, and says so to screen readers', () => {
    const html = renderToStaticMarkup(
      <Trace deposit={{ source: 'src-aa', counts: { rpc: 1 } }} payment={{ source: 'src-bb', counts: { rpc: 3 }, namesDepositor: 2 }} />,
    );
    expect(html).toContain('3 requests, 2 naming the depositor');
    expect(html.match(/<b style="background:#e4002b"><\/b>/g)).toHaveLength(2);
  });

  it('counts one request in the singular for screen readers', () => {
    const html = renderToStaticMarkup(<Trace deposit={{ source: 'src-aa', counts: { asp: 1 } }} payment={{ source: 'src-bb', counts: { asp: 2 } }} />);
    expect(html).toContain('aria-label="1 request"');
    expect(html).toContain('aria-label="2 requests"');
  });

  it('says when an end has sent nothing yet', () => {
    const html = renderToStaticMarkup(<Trace deposit={{ counts: {} }} payment={{ counts: {} }} />);
    expect(html.match(/nothing sent yet/g)).toHaveLength(2);
  });
});

describe('Recorded', () => {
  it('shows all three payments and their verdicts at once', () => {
    const html = renderToStaticMarkup(<Recorded />);
    for (const verdict of ['Linked.', 'Still linked.', 'Nothing to join.']) expect(html).toContain(`<strong class="outcome">${verdict}</strong>`);
  });

  it('draws every recorded request, and marks the reads that name the depositor', () => {
    const html = renderToStaticMarkup(<Recorded />);
    const fields = html.split('class="field-of-colour"').slice(1);
    recorded.forEach((run, i) => {
      const drawn = fields[i]!.split('class="outcome"')[0]!;
      const sent = [...Object.values(run.deposit), ...Object.values(run.payment)].reduce((a, b) => a + b, 0);
      expect(drawn.match(/<i /g)).toHaveLength(sent);
      expect(drawn.match(/<b /g) ?? []).toHaveLength(run.namesDepositor);
    });
  });

  it('opens on the payment through Amnesia, with links to both of its transactions on BscScan', () => {
    const html = renderToStaticMarkup(<Recorded />);
    const amnesia = recorded.find((r) => r.setup === 'amnesia')!;
    expect(html).toMatch(/aria-pressed="true"><span class="way">Amnesia/);
    expect(html).toContain(`https://testnet.bscscan.com/tx/${amnesia.depositTx}`);
    expect(html).toContain(`https://testnet.bscscan.com/tx/${amnesia.paymentTx}`);
  });

  it('offers one button per recorded payment', () => {
    const html = renderToStaticMarkup(<Recorded />);
    expect(html.match(/aria-pressed=/g)).toHaveLength(recorded.length);
  });
});
