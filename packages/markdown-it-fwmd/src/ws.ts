// Writing-system resolution (spec L1). Steps 1 (front matter), 3 (likely script) and 4 (script defaults).
// This module (and yaml.ts) must never import markdown-it: it is the './ws' entry point of the package.
import { Meta, splitFrontMatter, stripBom, stripComment } from './yaml.js';
import { LIKELY_SCRIPT_DATA } from './likely-script.js';

export interface WsProps { name?: string; font?: string; direction?: string; keyboard?: string }
export interface KeyboardRef { kind: 'keyman' | 'system'; id: string }
export interface ResolvedWs {
  tag: string;
  name?: string;
  font?: string;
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

// The script (explicit subtag, else the likely script of language and region, else of language) and whether the tag has the fonipa variant.
function scriptOf(tag: string): { script?: string; ipa: boolean } {
  const parts = tag.split('-');
  if (parts[0].toLowerCase() === 'x') return { ipa: false }; // private use: nothing is known
  let script: string | undefined;
  let ipa = false;
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i];
    if (p.toLowerCase() === 'x') break;
    if (!script && /^[A-Za-z]{4}$/.test(p)) script = p[0].toUpperCase() + p.slice(1).toLowerCase();
    else if (p.toLowerCase() === 'fonipa') ipa = true;
  }
  // a private-use script (Qaaa to Qabx) is no known script, and the language's usual one is not the tag's
  if (script && /^Qa[ab][a-x]$/i.test(script)) return { ipa };
  if (!script) script = likelyScript(parts[0], parts[1]);
  return { script, ipa };
}

// Per property: front matter entry first, then the script defaults. direction is undefined when unknown.
export function resolveWs(entries: { [lowerTag: string]: WsProps }, tag: string): ResolvedWs {
  const fm = entries[tag.toLowerCase()] || {};
  const { script, ipa } = scriptOf(tag);
  let direction: 'ltr' | 'rtl' | undefined = fm.direction === 'ltr' || fm.direction === 'rtl' ? fm.direction : undefined;
  if (!direction) direction = script ? (RTL_SCRIPTS.has(script) ? 'rtl' : 'ltr') : ipa ? 'ltr' : undefined;
  let font = fm.font;
  if (!font) font = ipa ? IPA_FONT : script ? SCRIPT_FONT[script] : undefined;
  const out: ResolvedWs = { tag };
  if (fm.name) out.name = fm.name;
  if (font) out.font = font;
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

// The writing-systems entries of parsed front matter (any YAML object), keys lower-cased.
export function wsEntries(frontMatter: unknown): { [lowerTag: string]: WsProps } {
  const out: { [lowerTag: string]: WsProps } = {};
  const fm = frontMatter as { [k: string]: unknown } | null | undefined;
  const map = fm && typeof fm === 'object' ? fm['writing-systems'] : undefined;
  if (map && typeof map === 'object') {
    for (const [tag, p] of Object.entries(map as { [k: string]: unknown })) {
      if (p && typeof p === 'object') {
        const q = p as { [k: string]: unknown };
        out[tag.toLowerCase()] = {
          name: scalar(q['name']), font: scalar(q['font']), keyboard: scalar(q['keyboard']), direction: scalar(q['direction']),
        };
      }
    }
  }
  return out;
}

/**
 * The writing system an editor should use for a BCP 47 tag: name, font, direction and keyboard.
 * frontMatter is the parsed YAML front matter object (or null). Tags match case-insensitively.
 * Per property the front matter entry wins, then the built-in script defaults; a property with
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
