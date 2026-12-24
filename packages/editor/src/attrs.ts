export type AttrPair = [string, string];

export interface FwmdAttrs {
  id: string | null;
  classes: string[];
  lang: string | null;
  via: 'v' | 'a' | null;
  dir: string | null;
  guid: string | null;
  extraAttrs: AttrPair[];
}

const RESERVED_BASE = new Set(['id', 'class', 'lang', 'dir']);
const RESERVED_WITH_GUID = new Set(['id', 'class', 'lang', 'dir', 'guid']);

/** Extracts structured FWMD attributes from markdown-it `[key, value][]` tuples. */
export function extractFwmdAttrs(
  pairs: AttrPair[] | null | undefined,
  options: { withVia?: boolean; withGuid?: boolean; omit?: readonly string[] } = {},
): FwmdAttrs {
  const { withVia = true, withGuid = false, omit = [] } = options;
  const reserved = withGuid ? RESERVED_WITH_GUID : RESERVED_BASE;
  const omitSet = omit.length > 0 ? new Set(omit) : null;
  let id: string | null = null;
  let classes: string[] = [];
  let lang: string | null = null;
  let dir: string | null = null;
  let guid: string | null = null;
  const extraAttrs: AttrPair[] = [];

  if (pairs) {
    for (const [k, v] of pairs) {
      if (omitSet && omitSet.has(k)) continue;
      if (k === 'id') id = v;
      else if (k === 'class') classes = v.split(/\s+/).filter(Boolean);
      else if (k === 'lang' && !withGuid) lang = v;
      else if (k === 'dir' && !withGuid) dir = v;
      else if (k === 'guid' && withGuid) guid = v;
      else if (!reserved.has(k)) extraAttrs.push([k, v]);
    }
  }

  let via: 'v' | 'a' | null = null;
  if (withVia) {
    const hasV = classes.includes('v');
    const hasA = classes.includes('a');
    if (hasV && !hasA && !lang) {
      via = 'v';
      classes = classes.filter((c) => c !== 'v');
    } else if (hasA && !hasV && !lang) {
      via = 'a';
      classes = classes.filter((c) => c !== 'a');
    }
  }

  return { id, classes, lang, via, dir, guid, extraAttrs };
}

const BARE_VALUE = /^[A-Za-z0-9\-_.:#/]+$/;

/**
 * Formats an attribute value as spec R-L0-1 writes it: bare when it may be, else double-quoted, where a backslash is
 * itself. A value with `"` cannot be written as the spec allows; it keeps its meaning as a character reference, and
 * check reports it.
 */
export function formatAttrValue(v: string): string {
  if (v.length > 0 && BARE_VALUE.test(v)) return v;
  return `"${v.replace(/&(?=#?\w+;)/g, '&amp;').replace(/"/g, '&quot;')}"`;
}

export interface AttrBlockInput {
  id?: string | null;
  classes?: readonly string[];
  via?: 'v' | 'a' | null;
  lang?: string | null;
  dir?: string | null;
  guid?: string | null;
  extraAttrs?: readonly AttrPair[];
}

/** Formats `{#id .class lang=...}` or returns `''` when empty. */
export function formatAttrBlock(attrs: AttrBlockInput): string {
  const parts: string[] = [];
  if (attrs.id) parts.push(`#${attrs.id}`);
  if (attrs.classes) {
    for (const c of attrs.classes) {
      if (c) parts.push(`.${c}`);
    }
  }
  if (attrs.via === 'v' || attrs.via === 'a') parts.push(`.${attrs.via}`);
  if (attrs.lang) parts.push(`lang=${formatAttrValue(attrs.lang)}`);
  if (attrs.dir) parts.push(`dir=${formatAttrValue(attrs.dir)}`);
  if (attrs.guid) parts.push(`guid=${formatAttrValue(attrs.guid)}`);
  if (attrs.extraAttrs) {
    for (const [k, v] of attrs.extraAttrs) {
      parts.push(`${k}=${formatAttrValue(v)}`);
    }
  }
  return parts.length > 0 ? `{${parts.join(' ')}}` : '';
}

/** Builds minimal HTML DOM attributes for ProseMirror `toDOM`. */
export function toDomFwmdAttrs(attrs: AttrBlockInput, baseClass?: string): Record<string, string> {
  const out: Record<string, string> = {};
  const cls: string[] = [];
  if (baseClass) cls.push(baseClass);
  if (attrs.classes) {
    for (const c of attrs.classes) {
      if (c) cls.push(c);
    }
  }
  if (attrs.via) {
    cls.push(`fwmd-${attrs.via}`);
    out['data-via'] = attrs.via;
  }
  if (cls.length > 0) out['class'] = cls.join(' ');
  if (attrs.id) out['id'] = attrs.id;
  if (attrs.lang) out['lang'] = attrs.lang;
  if (attrs.dir) out['dir'] = attrs.dir;
  if (attrs.lang || attrs.dir || attrs.via) {
    out['style'] = 'unicode-bidi: isolate';
  }
  if (attrs.guid) out['data-guid'] = attrs.guid;
  if (attrs.extraAttrs) {
    for (const [k, v] of attrs.extraAttrs) {
      const key = k.startsWith('data-') || k.startsWith('aria-') ? k : `data-${k}`;
      out[key] = v;
    }
  }
  return out;
}

/** The attributes a construct keeps: every key of its `{...}` block, `.v` and `.a` among the classes. */
export interface ElementAttrs {
  id: string | null;
  classes: string[];
  lang: string | null;
  dir: string | null;
  extraAttrs: AttrPair[];
}

/** Node or mark spec attributes for `ElementAttrs`. */
export function elementAttrSpec(): Record<string, { default: unknown }> {
  return {
    id: { default: null },
    classes: { default: [] },
    lang: { default: null },
    dir: { default: null },
    extraAttrs: { default: [] },
  };
}

/** Block node spec attributes: `ElementAttrs` plus `lineAbove` when read from a `{...}` line above the block. */
export function blockAttrSpec(): Record<string, { default: unknown }> {
  return {
    ...elementAttrSpec(),
    lineAbove: { default: false },
  };
}

/** What a `{...}` line says: all classes, the first id, and the later value of any other key. */
export function attrsFromLinePairs(pairs: readonly AttrPair[]): ElementAttrs {
  const out = new Map<string, string>();
  for (const [k, v] of pairs) {
    if (k === 'class') out.set(k, out.has(k) ? `${out.get(k)} ${v}` : v);
    else if (k !== 'id' || !out.has(k)) out.set(k, v);
  }
  return elementAttrs([...out]);
}

/** Merges a `{...}` line's attributes onto a block's own attributes (matching `markdown-it-fwmd` `addAttrs`). */
export function mergeLineAttrs(line: ElementAttrs, own: ElementAttrs): ElementAttrs {
  return { ...mergeElementAttrs(line, own), id: line.id ?? own.id };
}

export function elementAttrs(pairs: AttrPair[] | null | undefined): ElementAttrs {
  const { id, classes, lang, dir, extraAttrs } = extractFwmdAttrs(pairs, { withVia: false });
  return { id, classes, lang, dir, extraAttrs };
}

/** The `ElementAttrs` of a node or mark; a ws mark's or div's `via` becomes a class. */
export function pickElementAttrs(attrs: Record<string, unknown>): ElementAttrs {
  const classes = [...((attrs.classes as string[] | undefined) ?? [])];
  const via = attrs.via as string | null | undefined;
  if (via && !classes.includes(via)) classes.push(via);
  const extraAttrs = [...((attrs.extraAttrs as AttrPair[] | undefined) ?? [])];
  if (attrs.guid) extraAttrs.unshift(['guid', String(attrs.guid)]);
  return {
    id: (attrs.id as string | null) ?? null,
    classes,
    lang: (attrs.lang as string | null) ?? null,
    dir: (attrs.dir as string | null) ?? null,
    extraAttrs,
  };
}

export function hasElementAttrs(a: ElementAttrs): boolean {
  return !!(a.id || a.lang || a.dir || a.classes.length || a.extraAttrs.length);
}

/** Both sets of attributes; where they disagree the inner one wins. */
export function mergeElementAttrs(outer: ElementAttrs, inner: ElementAttrs): ElementAttrs {
  const extra = new Map(outer.extraAttrs);
  for (const [k, v] of inner.extraAttrs) extra.set(k, v);
  return {
    id: inner.id ?? outer.id,
    classes: [...new Set([...outer.classes, ...inner.classes])],
    lang: inner.lang ?? outer.lang,
    dir: inner.dir ?? outer.dir,
    extraAttrs: [...extra],
  };
}

/** The language marking among a construct's attributes, or null when it has none. */
export function languageOf(
  attrs: Record<string, unknown>,
): { lang: string | null; via: 'v' | 'a' | null; dir: string | null } | null {
  const classes = (attrs.classes as string[] | undefined) ?? [];
  const lang = (attrs.lang as string | null) || null;
  const dir = (attrs.dir as string | null) || null;
  const via =
    (attrs.via as 'v' | 'a' | null) ||
    (lang ? null : classes.includes('v') ? 'v' : classes.includes('a') ? 'a' : null);
  return lang || via || dir ? { lang, via, dir } : null;
}

const DOM_ATTR = 'data-fwmd-attrs';
export const OWN_ATTR = 'data-fwmd-own';
export const OWN = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
export const isOwn = (dom: unknown): boolean =>
  (dom as { getAttribute?: (n: string) => string | null }).getAttribute?.(OWN_ATTR) === OWN;

const SAFE_NAME = /^[^\s\u0000-\u001f\u007f{}="'<>\/]+$/;
const UNSAFE_EXTRA_ATTR_RE =
  /^(?:on\w+|style|href|src|srcdoc|srcset|formaction|action|poster|cite|data|codebase|ping|usemap|longdesc|background|xmlns|xlink:.+|raw|data-(?:fwmd-.*|info|fence|raw|via|guid))$/i;
export const isSafePastedExtraAttr = (name: string): boolean =>
  !UNSAFE_EXTRA_ATTR_RE.test(name) && !name.startsWith('=') && !/[\u0000-\u001f\u007f]/.test(name);

/** `toDOM` attributes that survive the clipboard: the visible ones plus the whole set as JSON. */
export function elementDomAttrs(attrs: Record<string, unknown>, baseClass?: string): Record<string, string> {
  const a = pickElementAttrs(attrs);
  // A ws mark or div keeps `.v`/`.a` as `via`: it renders as `fwmd-v`/`fwmd-a`, which styles and tools select on.
  const via = (attrs.via as 'v' | 'a' | null | undefined) ?? null;
  const out = toDomFwmdAttrs(via ? { ...a, classes: a.classes.filter((c) => c !== via), via } : a, baseClass);
  if (hasElementAttrs(a)) {
    out[DOM_ATTR] = JSON.stringify(a);
    out[OWN_ATTR] = OWN;
  }
  if (attrs.lineAbove) out['data-fwmd-line-above'] = 'true';
  return out;
}

/**
 * Reads what `elementDomAttrs` wrote; null when the element carries none or it is not well formed.
 * Clipboard HTML without this window's `data-fwmd-own` mark drops unsafe `extraAttrs` keys.
 */
export function readElementDomAttrs(dom: unknown): (ElementAttrs & { lineAbove?: boolean }) | null {
  const el = dom as { getAttribute?: (n: string) => string | null };
  const json = el.getAttribute?.(DOM_ATTR);
  if (!json) return null;
  let v: Partial<ElementAttrs>;
  try {
    v = JSON.parse(json) as Partial<ElementAttrs>;
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object') return null;
  const trusted = isOwn(dom);
  const name = (x: unknown): x is string => typeof x === 'string' && SAFE_NAME.test(x);
  const text = (x: unknown): string | null => (typeof x === 'string' && x !== '' ? x : null);
  const lineAbove = el.getAttribute?.('data-fwmd-line-above') === 'true';
  return {
    id: name(v.id) ? v.id : null,
    classes: Array.isArray(v.classes) ? v.classes.filter(name) : [],
    lang: text(v.lang),
    dir: text(v.dir),
    extraAttrs: Array.isArray(v.extraAttrs)
      ? v.extraAttrs.filter(
          (p): p is AttrPair =>
            Array.isArray(p) &&
            name(p[0]) &&
            typeof p[1] === 'string' &&
            (trusted || isSafePastedExtraAttr(p[0])),
        )
      : [],
    ...(lineAbove ? { lineAbove: true } : {}),
  };
}
