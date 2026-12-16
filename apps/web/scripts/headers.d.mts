/** One block of a _headers file. */
export interface HeaderRule {
  path: string;
  /** Headers detached with `! Name`, lower case. */
  remove: string[];
  set: [string, string][];
}

export function parseHeaders(text: string): HeaderRule[];
export function headersFor(rules: readonly HeaderRule[], path: string): Map<string, string>;
