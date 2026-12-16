// Reads a Cloudflare Pages _headers file and applies it the way Pages does: rules in order, `! Name` detaches.

/** Parses a _headers file into rules, in order. */
export function parseHeaders(text) {
  const rules = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith('#')) continue;
    if (!/^\s/.test(line)) rules.push({ path: line.trim(), remove: [], set: [] });
    else if (line.trim().startsWith('!')) rules.at(-1).remove.push(line.trim().slice(1).trim().toLowerCase());
    else {
      const at = line.indexOf(':');
      rules.at(-1).set.push([line.slice(0, at).trim(), line.slice(at + 1).trim()]);
    }
  }
  return rules;
}

/** The headers `path` is served with, names in lower case. */
export function headersFor(rules, path) {
  const headers = new Map();
  for (const rule of rules) {
    if (rule.path.endsWith('*') ? !path.startsWith(rule.path.slice(0, -1)) : rule.path !== path) continue;
    for (const name of rule.remove) headers.delete(name);
    for (const [name, value] of rule.set) headers.set(name.toLowerCase(), value);
  }
  return headers;
}
