// Writing-system resolution (spec L1). Steps 1 (front matter), 3 (likely script) and 4 (script defaults).
// This module (and yaml.ts) must never import markdown-it: it is the './ws' entry point of the package.
import { Meta, splitFrontMatter, stripBom, stripComment } from './yaml.js';
import { LIKELY_SCRIPT_DATA } from './likely-script.js';

export interface FontFiles {
  path?: string;
  regular: string;
  bold?: string;
  italic?: string;
  'bold-italic'?: string;
}
export interface WsProps { name?: string; font?: string; fontFiles?: FontFiles; direction?: string; keyboard?: string }
export interface KeyboardRef { kind: 'keyman' | 'system'; id: string }
export interface ResolvedWs {
  tag: string;
  name?: string;
  font?: string;
  fontFiles?: FontFiles;
  direction?: 'ltr' | 'rtl';
  /** The front matter value as written. */
  keyboard?: string;
  /** keyboard parsed (spec R-L1-16): `keyman:<id>` or `system:<layout>`; absent when keyboard is absent or not in that format. */
  keyboardRef?: KeyboardRef;
}

const KEYMAN = /^keyman:([a-z0-9_]+)$/;
const SYSTEM = /^system:(.*\S.*)$/;

/** Parses a keyboard value: `keyman:<id>` (id is [a-z0-9_]+) or `system:<layout>` (opaque, non-empty). */
export function parseKeyboard(value: string): KeyboardRef | undefined {
  const k = KEYMAN.exec(value);
  if (k) return { kind: 'keyman', id: k[1] };
  const s = SYSTEM.exec(value);
  if (s) return { kind: 'system', id: s[1] };
  return undefined;
}

// Step 4 of the resolution order: script defaults from a built-in table (spec L1, "Script defaults").
const RTL_SCRIPTS = new Set(['Arab', 'Hebr', 'Syrc', 'Thaa', 'Nkoo', 'Adlm', 'Rohg', 'Mand', 'Samr']);
// An SIL font where one exists for the script; otherwise the Noto family (Noto Sans where there is no Noto Serif).
const SCRIPT_FONT: { [script: string]: string } = {
  Latn: 'Charis SIL', Cyrl: 'Charis SIL', Grek: 'Gentium Plus',
  Arab: 'Scheherazade New', Hebr: 'Ezra SIL', Ethi: 'Abyssinica SIL', Deva: 'Annapurna SIL',
  Mymr: 'Padauk', Khmr: 'Mondulkiri',
  Taml: 'Noto Serif Tamil', Telu: 'Noto Serif Telugu', Knda: 'Noto Serif Kannada', Mlym: 'Noto Serif Malayalam',
  Beng: 'Noto Serif Bengali', Gujr: 'Noto Serif Gujarati', Guru: 'Noto Serif Gurmukhi', Orya: 'Noto Sans Oriya',
  Sinh: 'Noto Serif Sinhala', Thai: 'Noto Serif Thai', Laoo: 'Noto Serif Lao', Tibt: 'Noto Serif Tibetan',
  Hans: 'Noto Serif CJK SC', Hant: 'Noto Serif CJK TC', Jpan: 'Noto Serif CJK JP', Kore: 'Noto Serif CJK KR',
  Armn: 'Noto Serif Armenian', Geor: 'Noto Serif Georgian',
};
const IPA_FONT = 'Doulos SIL';

// Step 3: the likely script of the language (in its region) from SIL langtags (generated: likely-script.ts), built on first use.
let likely: Map<string, string> | undefined;
function likelyScript(lang: string, region = ''): string | undefined {
  if (!likely) {
    likely = new Map();
    for (const [script, langs] of Object.entries(LIKELY_SCRIPT_DATA)) for (const l of langs.split(' ')) likely.set(l, script);
  }
  const l = lang.toLowerCase();
  // The region is the two letters or three digits directly after the language.
  return (/^([a-z]{2}|\d{3})$/i.test(region) ? likely.get(`${l}-${region.toUpperCase()}`) : undefined) ?? likely.get(l);
}

/**
 * Formats a BCP 47 language tag in RFC 5646 canonical case: lowercase language, variants and private-use/extension
 * subtags; titlecase 4-letter script subtag; uppercase 2-letter region subtag (UN M.49 digits stay as written).
 */
export function canonicalizeBcp47(tag: string): string {
  const parts = tag.split('-');
  let inSingleton = false;
  let seenScript = false;
  let seenRegion = false;
  let seenVariant = false;
  return parts.map((raw, i) => {
    const low = raw.toLowerCase();
    if (i === 0) {
      if (low === 'x') inSingleton = true;
      return low;
    }
    if (inSingleton) return low;
    if (low.length === 1) {
      inSingleton = true;
      return low;
    }
    if (!seenScript && !seenRegion && !seenVariant && /^[a-z]{4}$/.test(low)) {
      seenScript = true;
      return low[0].toUpperCase() + low.slice(1);
    }
    if (!seenRegion && !seenVariant && /^[a-z]{2}$/.test(low)) {
      seenRegion = true;
      return low.toUpperCase();
    }
    if (!seenRegion && !seenVariant && /^\d{3}$/.test(low)) {
      seenRegion = true;
      return low;
    }
    seenVariant = true;
    return low;
  }).join('-');
}

/**
 * The script of a BCP 47 tag: the one written in it, else the likely script of its language and region, else of its
 * language. Undefined when neither says (an unknown language, or a private-use tag).
 */
export function scriptOfTag(tag: string): string | undefined {
  const parts = tag.split('-');
  if (parts[0].toLowerCase() === 'x') return undefined; // private use: nothing is known
  for (const p of parts.slice(1)) {
    if (p.toLowerCase() === 'x') break;
    if (/^[A-Za-z]{4}$/.test(p)) return p[0].toUpperCase() + p.slice(1).toLowerCase();
  }
  return likelyScript(parts[0], parts[1]);
}

// The script of a tag, for its font and direction, and whether the tag has the fonipa variant.
function scriptOf(tag: string): { script?: string; ipa: boolean } {
  const parts = tag.toLowerCase().split('-');
  if (parts[0] === 'x') return { ipa: false };
  const end = parts.indexOf('x');
  const ipa = parts.slice(1, end < 0 ? undefined : end).includes('fonipa');
  // a private-use script (Qaaa to Qabx) is no known script, and the language's usual one is not the tag's
  const script = scriptOfTag(tag);
  return { script: script && /^Qa[ab][a-x]$/i.test(script) ? undefined : script, ipa };
}

export type WsMatchReason = 'exact' | 'implied-script' | 'region-ignored';
export interface WsMatch {
  /** The matched id, as given; absent when nothing matches. */
  id?: string;
  reason?: WsMatchReason;
  /** When nothing matches, the ids of the same language, sorted. */
  nearMisses: string[];
}

// The parts of a tag that matching compares, lower-cased; script is the written one, else the likely one, else ''.
// undefined for a private-use tag, which matches only as a whole.
function tagParts(tag: string): { lang: string; script: string; region: string; rest: string } | undefined {
  const p = tag.toLowerCase().split('-');
  if (p[0] === 'x') return undefined;
  let i = 1;
  const written = /^[a-z]{4}$/.test(p[i] ?? '') ? p[i++] : undefined;
  const region = /^([a-z]{2}|\d{3})$/.test(p[i] ?? '') ? p[i++] : '';
  const script = written ?? likelyScript(p[0], region)?.toLowerCase() ?? '';
  // qaa to qtz, mis, mul and und name no language: the first subtag after x does (qaa-x-kal).
  const x = /^(q[a-t][a-z]|mis|mul|und)$/.test(p[0]) ? p.indexOf('x', i) : -1;
  const lang = x < 0 ? p[0] : `${p[0]}-x-${p[x + 1]}`;
  return { lang, script, region, rest: p.slice(i).join('-') };
}

/**
 * Which of `ids` (writing-system tags) a BCP 47 tag uses (spec R-L1-29 to R-L1-31): the same tag ignoring case
 * ('exact'); else one that differs only by the implied script ('implied-script'); else one of the same language,
 * script and remaining subtags with another region, the one without a region when several fit ('region-ignored':
 * borrow its font, direction and keyboard, not its name). The text keeps its own tag in every case.
 */
export function matchWritingSystem(tag: string, ids: Iterable<string>): WsMatch {
  const list = [...ids];
  const lower = tag.toLowerCase();
  const exact = list.find((id) => id.toLowerCase() === lower);
  if (exact !== undefined) return { id: exact, reason: 'exact', nearMisses: [] };
  const t = tagParts(tag);
  if (!t) return { nearMisses: [] };
  const same = list.flatMap((id) => {
    const p = tagParts(id);
    return p && p.lang === t.lang ? [{ id, ...p }] : [];
  });
  const fits = same.filter((c) => c.script === t.script && c.rest === t.rest);
  const implied = fits.find((c) => c.region === t.region);
  if (implied) return { id: implied.id, reason: 'implied-script', nearMisses: [] };
  const plain = fits.length > 1 ? fits.filter((c) => !c.region) : fits;
  if (plain.length === 1) return { id: plain[0].id, reason: 'region-ignored', nearMisses: [] };
  return { nearMisses: same.map((c) => c.id).sort() };
}

// What the entries of each source give a tag, per property: an entry for the same writing system beats one matched
// across a region, and an earlier source beats a later one.
function entryFor(tag: string, sources: { [lowerTag: string]: WsProps }[]): WsProps {
  const own: WsProps[] = [];
  const borrowed: WsProps[] = [];
  for (const entries of sources) {
    const m = matchWritingSystem(tag, Object.keys(entries));
    if (m.id === undefined) continue;
    const e = entries[m.id];
    if (m.reason !== 'region-ignored') own.push(e);
    else borrowed.push({ font: e.font, fontFiles: e.fontFiles, direction: e.direction, keyboard: e.keyboard });
  }
  const out: WsProps = {};
  for (const e of [...own, ...borrowed]) {
    out.name ??= e.name;
    out.font ??= e.font;
    out.fontFiles ??= e.fontFiles;
    out.direction ??= e.direction;
    out.keyboard ??= e.keyboard;
  }
  return out;
}

// Per property: the matching entry first (front matter, then a host's), then the script defaults. direction is undefined when unknown.
export function resolveWs(
  entries: { [lowerTag: string]: WsProps }, tag: string, hostEntries: { [lowerTag: string]: WsProps } = {},
): ResolvedWs {
  const fm = entryFor(tag, [entries, hostEntries]);
  const { script, ipa } = scriptOf(tag);
  let direction: 'ltr' | 'rtl' | undefined = fm.direction === 'ltr' || fm.direction === 'rtl' ? fm.direction : undefined;
  if (!direction) direction = script ? (RTL_SCRIPTS.has(script) ? 'rtl' : 'ltr') : ipa ? 'ltr' : undefined;
  let font = fm.font;
  if (!font) font = ipa ? IPA_FONT : script ? SCRIPT_FONT[script] : undefined;
  const out: ResolvedWs = { tag };
  if (fm.name) out.name = fm.name;
  if (font) out.font = font;
  if (fm.fontFiles) out.fontFiles = fm.fontFiles;
  if (direction) out.direction = direction;
  if (fm.keyboard) {
    out.keyboard = fm.keyboard;
    const ref = parseKeyboard(fm.keyboard);
    if (ref) out.keyboardRef = ref;
  }
  return out;
}

const scalar = (v: unknown): string | undefined =>
  typeof v === 'string' ? (v === '' ? undefined : v) : typeof v === 'number' || typeof v === 'boolean' ? String(v) : undefined;

function fontFilesOf(v: unknown): FontFiles | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const f = v as { [k: string]: unknown };
  const regular = scalar(f['regular']);
  if (!regular) return undefined;
  const out: FontFiles = { regular };
  const path = scalar(f['path']);
  const bold = scalar(f['bold']);
  const italic = scalar(f['italic']);
  const boldItalic = scalar(f['bold-italic']);
  if (path) out.path = path;
  if (bold) out.bold = bold;
  if (italic) out.italic = italic;
  if (boldItalic) out['bold-italic'] = boldItalic;
  return out;
}

// The writing-systems entries of parsed front matter (any YAML object), keys lower-cased.
export function wsEntries(frontMatter: unknown): { [lowerTag: string]: WsProps } {
  const out: { [lowerTag: string]: WsProps } = {};
  const fm = frontMatter as { [k: string]: unknown } | null | undefined;
  const map = fm && typeof fm === 'object' ? fm['writing-systems'] : undefined;
  if (map && typeof map === 'object') {
    for (const [tag, p] of Object.entries(map as { [k: string]: unknown })) {
      if (p && typeof p === 'object') {
        const q = p as { [k: string]: unknown };
        const fontFiles = fontFilesOf(q['font-files']);
        out[tag.toLowerCase()] = {
          name: scalar(q['name']), font: scalar(q['font']), ...(fontFiles ? { fontFiles } : {}),
          keyboard: scalar(q['keyboard']), direction: scalar(q['direction']),
        };
      }
    }
  }
  return out;
}

/**
 * The writing system an editor should use for a BCP 47 tag: name, font, direction and keyboard.
 * frontMatter is the parsed YAML front matter object (or null). Tags match case-insensitively.
 * Per property the matching front matter entry wins (see matchWritingSystem), then the built-in script defaults; a property with
 * neither is left out (spec L1, "Writing-system resolution", steps 1, 3 and 4).
 */
export function resolveWritingSystem(tag: string, frontMatter?: unknown): ResolvedWs {
  return resolveWs(wsEntries(frontMatter), tag);
}

/**
 * The parsed YAML front matter of a document (null when there is none), for resolveWritingSystem().
 * check() does not return it. `lines` is how many lines the front matter takes.
 */
export function parseFrontMatter(src: string): { frontMatter: Meta | null; lines: number } {
  const { meta, lines } = splitFrontMatter(src);
  return { frontMatter: meta, lines };
}
export type { Meta } from './yaml.js';

/**
 * The keyboard values of the front matter `writing-systems:` block with the line each is on (1-based,
 * counting from the first line of the file), in document order. Found by reading the lines, so check()
 * and fwmd.lua give the same line. Block maps and one-line flow maps (`seh: {keyboard: keyman:x}`) are read.
 */
export function scanKeyboards(lines: string[]): { tag: string; value: string; line: number }[] {
  const out: { tag: string; value: string; line: number }[] = [];
  const unq = (v: string) => {
    v = v.trim();
    return (v.startsWith('"') && v.endsWith('"') && v.length > 1) || (v.startsWith("'") && v.endsWith("'") && v.length > 1)
      ? v.slice(1, -1)
      : v;
  };
  if (!lines.length || !/^---[ \t]*$/.test(stripBom(lines[0]))) return out;
  let inWs = false;
  let childIndent = -1;
  let tag = '';
  for (let i = 1; i < lines.length; i++) {
    if (/^(?:---|\.\.\.)[ \t]*$/.test(lines[i])) break;
    const raw = stripComment(lines[i]);
    if (!raw.trim()) continue;
    const indent = raw.length - raw.trimStart().length;
    if (indent === 0) { inWs = /^writing-systems\s*:\s*$/.test(raw); childIndent = -1; continue; }
    if (!inWs) continue;
    if (childIndent < 0) childIndent = indent;
    if (indent === childIndent) {
      const m = /^\s*(?:"([^"]*)"|'([^']*)'|([^:\s][^:]*?))\s*:\s*(.*)$/.exec(raw);
      if (!m) continue;
      tag = m[1] ?? m[2] ?? m[3];
      const flow = /^\{.*\}\s*$/.exec(m[4]);
      if (flow) {
        const k = /(?:^|[{,])\s*keyboard\s*:\s*("[^"]*"|'[^']*'|[^,}]*)/.exec(m[4]);
        if (k && unq(k[1])) out.push({ tag, value: unq(k[1]), line: i + 1 });
      }
    } else if (indent > childIndent) {
      const k = /^\s*keyboard\s*:\s*(.*)$/.exec(raw);
      if (k && unq(k[1])) out.push({ tag, value: unq(k[1]), line: i + 1 });
    }
  }
  return out;
}
