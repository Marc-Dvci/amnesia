/**
 * Colour is the source address a service saw. One address, one colour, wherever it appears.
 *
 * Hues after Ellsworth Kelly's "Spectrum Colors Arranged by Chance", ordered so neighbours differ clearly,
 * also for people who do not tell red from green.
 */
export const SPECTRUM = ['#e4002b', '#0057b8', '#ffb81c', '#00855a', '#6d2077', '#00a3ad', '#ff6a13', '#c6007e', '#78be21', '#1d1d8f'] as const;

/** Gives each source the next colour the first time it is seen. */
export function colourOf(sources: readonly string[]): (source: string) => string {
  const order = [...new Set(sources)];
  return (source) => SPECTRUM[Math.max(0, order.indexOf(source)) % SPECTRUM.length]!;
}
