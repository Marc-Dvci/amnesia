import { describe, expect, it } from 'vitest';

import { SPECTRUM, colourOf } from '../src/lib/colours';

describe('colourOf', () => {
  it('gives one source one colour wherever it appears', () => {
    const colour = colourOf(['src-a', 'src-b', 'src-a']);
    expect(colour('src-a')).toBe(colour('src-a'));
    expect(colour('src-a')).toBe(SPECTRUM[0]);
  });

  it('gives two sources two colours, in the order they were first seen', () => {
    const colour = colourOf(['src-b', 'src-a']);
    expect(colour('src-b')).toBe(SPECTRUM[0]);
    expect(colour('src-a')).toBe(SPECTRUM[1]);
  });

  it('has ten distinct colours, then starts over', () => {
    expect(new Set(SPECTRUM).size).toBe(10);
    const sources = Array.from({ length: 11 }, (_, i) => `src-${i}`);
    expect(colourOf(sources)('src-10')).toBe(SPECTRUM[0]);
  });
});
