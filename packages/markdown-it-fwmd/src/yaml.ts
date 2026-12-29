// Minimal YAML for FWMD front matter: nested maps, plain/quoted scalars, one-level flow maps.
export type Meta = { [key: string]: string | Meta };

/** The source without a byte order mark. Lines and columns are counted without it, as an editor counts them. */
export const stripBom = (src: string) => (src.charCodeAt(0) === 0xfeff ? src.slice(1) : src);

/**
 * A front matter line without its YAML comment: `#` at the start or after whitespace, outside a quoted scalar.
 * A quote opens a scalar only where one can start, so `it's` stays plain text. Twin of strip_comment in fwmd.lua.
 */
export function stripComment(line: string): string {
  let quote = '';
  let prev = ''; // the last character that is not a space
  let flow = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    const spaced = i > 0 && /[ \t]/.test(line[i - 1]);
    if (quote) {
      if (quote === '"' && c === '\\') i++;
      else if (c === quote) {
        if (quote === "'" && line[i + 1] === "'") i++;
        else quote = '';
      }
    } else if (c === '#' && (i === 0 || spaced)) {
      return line.slice(0, i).trimEnd();
    } else if ((c === '!' || c === '&') && (prev === '' || prev === ':' || (flow && /[{,[]/.test(prev)))) {
      while (i + 1 < line.length && !/[ \t]/.test(line[i + 1])) i++; // a tag or anchor: the scalar is still to come
      continue;
    } else if ((c === '"' || c === "'") && (prev === '' || (prev === ':' && (flow || spaced)) || (flow && /[{,[]/.test(prev)))) {
      quote = c;
    } else if ((c === '{' || c === '[') && (prev === '' || prev === ':')) {
      flow = true;
    }
    if (!/\s/.test(c)) prev = c;
  }
  return line;
}

function unquote(v: string): string {
  v = v.trim().replace(/^(?:[!&]\S*(?:\s+|$))+/, ''); // tags and anchors say nothing here
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1);
  }
  return v;
}

function splitFlowParts(inner: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (quote) {
      if (quote === '"' && c === '\\') i++;
      else if (c === quote) {
        if (quote === "'" && inner[i + 1] === "'") i++;
        else quote = '';
      }
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '{') {
      depth++;
    } else if (c === '}') {
      if (depth > 0) depth--;
    } else if (c === ',' && depth === 0) {
      parts.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(inner.slice(start));
  return parts;
}

function flowMap(v: string): Meta {
  const out: Meta = {};
  const trimmed = v.trim();
  const inner = trimmed.startsWith('{') && trimmed.endsWith('}') ? trimmed.slice(1, -1) : trimmed;
  for (const part of splitFlowParts(inner)) {
    let quote = '';
    let colon = -1;
    for (let i = 0; i < part.length; i++) {
      const c = part[i];
      if (quote) {
        if (quote === '"' && c === '\\') i++;
        else if (c === quote) {
          if (quote === "'" && part[i + 1] === "'") i++;
          else quote = '';
        }
      } else if (c === '"' || c === "'") {
        quote = c;
      } else if (c === ':') {
        colon = i;
        break;
      }
    }
    if (colon < 0) continue;
    const key = unquote(part.slice(0, colon));
    const rawVal = part.slice(colon + 1).trim();
    out[key] = rawVal.startsWith('{') && rawVal.endsWith('}') ? flowMap(rawVal) : unquote(rawVal);
  }
  return out;
}

export function parseYaml(text: string): Meta {
  const root: Meta = {};
  const stack: { indent: number; map: Meta }[] = [{ indent: -1, map: root }];
  for (const source of text.split(/\r?\n/)) {
    const raw = stripComment(source);
    if (!raw.trim()) continue;
    const indent = raw.length - raw.trimStart().length;
    const m = /^([^:]+?):(?:\s+(.*))?$/.exec(raw.trim());
    if (!m) continue;
    while (stack.length > 1 && stack[stack.length - 1].indent >= indent) stack.pop();
    const parent = stack[stack.length - 1].map;
    const key = unquote(m[1]);
    const val = m[2] === undefined ? '' : m[2];
    if (val === '') {
      const child: Meta = {};
      parent[key] = child;
      stack.push({ indent, map: child });
    } else if (val.trim().startsWith('{')) {
      parent[key] = flowMap(val);
    } else {
      parent[key] = unquote(val);
    }
  }
  return root;
}

// Returns the metadata and the source without the front matter, or null meta when there is none.
export function splitFrontMatter(src: string): { meta: Meta | null; body: string; lines: number } {
  src = stripBom(src);
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(src);
  if (!m) return { meta: null, body: src, lines: 0 };
  return { meta: parseYaml(m[1]), body: src.slice(m[0].length), lines: m[0].split('\n').length - 1 };
}
