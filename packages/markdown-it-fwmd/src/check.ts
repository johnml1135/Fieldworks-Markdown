// check(): the FWMD checker for editors. Same codes, severities and lines as filters/fwmd.lua
// in check mode (spec "Check mode"); the spec is the single source of the rules.
import MarkdownIt from 'markdown-it';
import { Ctx, fwmdSyntax } from './plugin.js';
import { Where, parseGloss, validTag } from './gloss.js';
import { parseKeyboard, scanKeyboards } from './ws.js';
import { stripBom } from './yaml.js';
import { Block, Region, blockAt, scanInline } from './locate.js';

type Token = MarkdownIt.Token;

export interface Diagnostic {
  code: string;
  severity: 'error' | 'warning' | 'info';
  message: string;
  /** 1-based line of the file, front matter included. */
  line: number;
  /** 1-based last line, only where the problem spans lines and the end is exact. */
  endLine?: number;
  /**
   * 1-based column in UTF-16 code units, and the column just after the last unit of the offending text, on `line`.
   * Given for the token-level rules (fwmd.lang.*, fwmd.ws.undeclared, fwmd.gloss.*, fwmd.ref.unknown,
   * fwmd.link.bad-guid) when the token can be found; never for front matter and version rules.
   * Map to a VS Code range as (line - 1, column - 1) to (line - 1, endColumn - 1).
   */
  column?: number;
  endColumn?: number;
}

export interface CheckOptions {
  /** Diagnostic codes to leave out of the result. */
  ignore?: string[];
}

let parser: MarkdownIt | undefined;

const hasClass = (t: Token, c: string) => (t.attrGet('class') || '').split(/\s+/).includes(c);
const isGloss = (t: Token) => t.type === 'fence' && hasClass(t, 'gloss');
const GUID = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;

function letter(i: number): string {
  let s = '';
  while (i > 0) {
    const r = (i - 1) % 26;
    s = String.fromCharCode(97 + r) + s;
    i = (i - r - 1) / 26;
  }
  return s;
}

export function check(src: string, options: CheckOptions = {}): Diagnostic[] {
  parser = parser || new MarkdownIt({ html: true }).use(fwmdSyntax);
  src = stripBom(src);
  const env: { fwmd?: Ctx } = {};
  const tokens = parser.parse(src, env);
  const ctx: Ctx = env.fwmd || { ws: {}, offset: 0 };
  const srcLines = src.split(/\r?\n/);
  const out = [...checkFrontMatter(ctx.version, srcLines.slice(0, ctx.offset)), ...checkTokens(tokens, ctx, srcLines, true)];
  const ignore = new Set(options.ignore || []);
  return sortByLine(out).filter((d) => !ignore.has(d.code));
}

/** By line, and in the order found within a line. */
export function sortByLine(diagnostics: Diagnostic[]): Diagnostic[] {
  return diagnostics.sort((a, b) => a.line - b.line); // Array sort is stable
}

/** The rules of the front matter: `lines` is the front matter, from the first line of the file. */
export function checkFrontMatter(version: string | undefined, lines: string[]): Diagnostic[] {
  const out: Diagnostic[] = [];
  if (version !== undefined && version !== '1') {
    out.push({ code: 'fwmd.version.unsupported', severity: 'error', message: `fwmd: ${version} is not supported (expected 1)`, line: 1 });
  }
  for (const k of scanKeyboards(lines)) {
    if (!parseKeyboard(k.value)) {
      out.push({
        code: 'fwmd.ws.bad-keyboard', severity: 'warning', line: k.line,
        message: `keyboard of ${k.tag} is not keyman:<id> or system:<layout>: ${k.value}`,
      });
    }
  }
  return out;
}

/**
 * The rules of the body, on tokens already parsed with fwmdSyntax. `srcLines` are the lines the token maps index
 * after `ctx.offset`. With `whole` false the tokens are a piece of a document, and the rules that need all of it
 * (duplicate ids, references, empty example groups) are left out.
 */
export function checkTokens(tokens: Token[], ctx: Ctx, srcLines: string[], whole: boolean): Diagnostic[] {
  const out: Diagnostic[] = [];
  /** A found token: file line, 0-based start and end column (UTF-16 units). */
  type At = { line: number; col: number; end: number };
  const report = (severity: Diagnostic['severity'], code: string, line: number, message: string, endLine?: number, at?: At) => {
    const d: Diagnostic = { code, severity, message, line: at ? at.line : line };
    if (at) {
      d.column = at.col + 1;
      d.endColumn = at.end + 1;
    }
    if (endLine !== undefined && endLine > d.line) d.endLine = endLine;
    out.push(d);
  };
  // A token of a gloss tier line or of the opening fence line, as a position in the source line.
  const glossAt = (line: number, where?: Where): At | undefined => {
    const text = srcLines[line - 1];
    if (!where || text === undefined) return undefined;
    if ('fence' in where) {
      const m = /[`~]{3,}.*?\s*$/.exec(text);
      return m ? { line, col: m.index, end: m.index + m[0].trimEnd().length } : undefined;
    }
    const base = text.endsWith(where.raw) ? text.length - where.raw.length : -1;
    return base < 0 ? undefined : { line, col: base + where.start, end: base + where.end };
  };
  const lineOf = (t: Token) => ctx.offset + (t.map ? t.map[0] : 0) + 1;
  const endOf = (t: Token) => ctx.offset + (t.map ? t.map[1] : 1);
  const eq = (a?: string, b?: string) => a !== undefined && b !== undefined && a.toLowerCase() === b.toLowerCase();
  const wsDeclared = Object.keys(ctx.ws).length > 0;
  const declared = (tag: string, line: number, at?: At) => {
    if (wsDeclared && !ctx.ws[tag.toLowerCase()] && !eq(tag, ctx.vernacular) && !eq(tag, ctx.analysis)) {
      report('warning', 'fwmd.ws.undeclared', line, `writing system ${tag} is not in writing-systems`, undefined, at);
    }
  };
  const diag = {
    report: (s: 'error' | 'warning', c: string, l: number, m: string, w?: Where) => report(s, c, l, m, undefined, glossAt(l, w)),
    declared: (tag: string, line: number, w?: Where) => declared(tag, line, glossAt(line, w)),
  };

  // The `#id` of an attribute block on the opening line of a div or gloss fence.
  const idAt = (line: number, id: string): At | undefined => {
    const text = srcLines[line - 1];
    if (text === undefined) return undefined;
    for (let i = text.indexOf('{'); i >= 0; i = text.indexOf('{', i + 1)) {
      const b = blockAt(text, i);
      const tok = b && b.toks.find((x) => x.kind === 'id' && x.name === id);
      if (tok) return { line, col: tok.start, end: tok.end };
    }
    return undefined;
  };

  // pass 1: parse every gloss once, number examples, collect ids
  const seenIds = new Set<string>();
  const numbers: { [id: string]: string } = {};
  const registered = new Set<Token>();
  const register = (id: string | null, label: string | undefined, line: number) => {
    if (!id || !whole) return;
    if (seenIds.has(id)) report('error', 'fwmd.gloss.duplicate-id', line, `duplicate id ${id}`, undefined, idAt(line, id));
    seenIds.add(id);
    if (label) numbers[id] = label;
  };
  const parse = (t: Token) => parseGloss(t.content.replace(/\n$/, ''), ctx, lineOf(t), diag);
  let n = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'div_open' && hasClass(t, 'example')) {
      let j = i + 1;
      while (j < tokens.length && !(tokens[j].type === 'div_close' && tokens[j].level === t.level)) j++;
      const members = tokens.slice(i + 1, j).filter((x) => isGloss(x) && x.level === t.level + 1);
      if (members.length === 0) {
        if (whole) report('error', 'fwmd.example.empty', lineOf(t), 'an .example group has no gloss block', endOf(t));
        continue;
      }
      const parsed = members.map((m) => ({ m, g: parse(m) }));
      const num = parsed.some((p) => p.g) ? String(++n) : undefined;
      register(t.attrGet('id'), num, lineOf(t));
      let k = 0;
      for (const { m, g } of parsed) {
        registered.add(m);
        register(m.attrGet('id'), g ? num! + letter(++k) : undefined, lineOf(m));
      }
    } else if (isGloss(t) && !registered.has(t)) {
      const g = parse(t);
      register(t.attrGet('id'), g ? String(++n) : undefined, lineOf(t));
    }
  }

  // pass 2: spans, divs and links in document order

  // The attribute block of an element, as a source position finder (spans, divs). `block` is undefined when
  // the block cannot be found; every finder then returns undefined and the diagnostic has no column.
  interface Located { block?: Block; region?: Region }
  const mk = (loc: Located) => ({
    at: (a: number, b: number): At | undefined => {
      if (!loc.region) return undefined;
      const p = loc.region.at(a);
      return { line: p.line, col: p.col, end: p.col + (b - a) };
    },
    cls: (name: string) => loc.block?.toks.find((x) => x.kind === 'class' && x.name === name),
    lang: (tag: string) => loc.block?.toks.find((x) => x.kind === 'kv' && x.name === 'lang' && x.value === tag),
  });

  const resolve = (t: Token, line: number, loc: Located) => {
    const f = mk(loc);
    const tok = (a?: { start: number; end: number }) => (a ? f.at(a.start, a.end) : undefined);
    const hasV = hasClass(t, 'v');
    const hasA = hasClass(t, 'a');
    let tag = t.attrGet('lang');
    let tagAt: At | undefined;
    if ((hasV || hasA) && tag !== null) {
      report('error', 'fwmd.lang.duplicate', line, '.v/.a and lang= on the same element', undefined,
        loc.block && f.at(loc.block.open, loc.block.close));
      return;
    } else if (hasV && hasA) {
      report('error', 'fwmd.lang.duplicate', line, '.v and .a on the same element', undefined,
        loc.block && f.at(loc.block.open, loc.block.close));
      return;
    } else if (hasV) {
      if (!ctx.vernacular) {
        report('error', 'fwmd.lang.no-vernacular', line, '.v used but front matter has no vernacular:', undefined, tok(f.cls('v')));
        return;
      }
      tag = ctx.vernacular;
      tagAt = tok(f.cls('v'));
    } else if (hasA) {
      if (!ctx.analysis) {
        report('error', 'fwmd.lang.no-analysis', line, '.a used but front matter has no analysis:', undefined, tok(f.cls('a')));
        return;
      }
      tag = ctx.analysis;
      tagAt = tok(f.cls('a'));
    } else if (tag !== null) {
      const k = f.lang(tag);
      tagAt = k && k.vStart !== undefined ? f.at(k.vStart, k.vEnd!) : undefined;
    }
    if (tag === null) return;
    if (!validTag(tag)) report('error', 'fwmd.lang.invalid-tag', line, `not a BCP 47 tag: ${tag}`, undefined, tagAt);
    else declared(tag, line, tagAt);
  };

  // A div's block is on its opening line: `::: {attrs}` or `::: word` (a class).
  const divLoc = (t: Token): Located => {
    const line = lineOf(t);
    const text = srcLines[line - 1];
    if (text === undefined) return {};
    const region = new Region(srcLines, line - 1, line);
    const m = /:{3,}\s*(?=\{)/.exec(text);
    if (m) return { region, block: blockAt(text, m.index + m[0].length) };
    const w = /:{3,}\s*([^\s{}]+)\s*$/.exec(text);
    if (!w) return { region };
    const start = w.index + w[0].indexOf(w[1], 3);
    return { region, block: { open: start, close: start + w[1].length, toks: [{ kind: 'class', start, end: start + w[1].length, name: w[1] }] } };
  };

  // Spans and links of a paragraph are matched to its source text by order. A table row is one region for
  // all its cells, so the counters live with the region.
  const scans = new Map<string, { region: Region; spans: ReturnType<typeof scanInline>['spans']; links: ReturnType<typeof scanInline>['links']; images: ReturnType<typeof scanInline>['images']; s: number; l: number; im: number }>();
  const scanOf = (first: number, end: number) => {
    const key = first + ':' + end;
    let sc = scans.get(key);
    if (!sc) {
      const region = new Region(srcLines, first, end);
      sc = { region, ...scanInline(region.text), s: 0, l: 0, im: 0 };
      scans.set(key, sc);
    }
    return sc;
  };

  let blockMap: [number, number] = [ctx.offset, ctx.offset + 1]; // table cells have no map of their own: use the row's
  let blockStart = 1;
  for (const t of tokens) {
    if (t.map && t.type !== 'inline') {
      blockStart = lineOf(t);
      blockMap = [ctx.offset + t.map[0], ctx.offset + t.map[1]];
    }
    if (t.type === 'div_open') resolve(t, lineOf(t), divLoc(t));
    if (t.type !== 'inline' || !t.children) continue;
    const ch = t.children;
    let line = t.map ? lineOf(t) : blockStart;
    const [first, end] = t.map ? [ctx.offset + t.map[0], ctx.offset + t.map[1]] : blockMap;
    const sc = scanOf(first, end);
    for (let i = 0; i < ch.length; i++) {
      const c = ch[i];
      if (c.type === 'softbreak' || c.type === 'hardbreak') line++;
      else if (c.type === 'span_open') {
        // spans are matched in order of their `[`, which is the order of their span_open tokens
        const e = sc.spans[sc.s++];
        const loc: Located = e ? { block: e.block, region: sc.region } : {};
        resolve(c, line, loc);
      } else if (c.type === 'image') {
        const e = sc.images[sc.im++];
        const f = mk({ region: sc.region });
        const guid = c.attrGet('guid');
        if (guid !== null && !GUID.test(guid)) {
          const k = e?.block?.toks.find((x) => x.kind === 'kv' && x.name === 'guid' && x.value === guid);
          report('error', 'fwmd.link.bad-guid', line, `guid= is not a GUID: ${guid}`, undefined,
            k && k.vStart !== undefined ? f.at(k.vStart, k.vEnd!) : undefined);
        }
      } else if (c.type === 'link_open') {
        const e = sc.links[sc.l++];
        const f = mk({ region: sc.region });
        const dest = e ? sc.region.text.slice(e.destStart, e.destEnd) : '';
        const guid = c.attrGet('guid');
        if (guid !== null && !GUID.test(guid)) {
          const k = e?.block?.toks.find((x) => x.kind === 'kv' && x.name === 'guid' && x.value === guid);
          report('error', 'fwmd.link.bad-guid', line, `guid= is not a GUID: ${guid}`, undefined,
            k && k.vStart !== undefined ? f.at(k.vStart, k.vEnd!) : undefined);
        }
        const href = c.attrGet('href') || '';
        const oid = /^\/objects\/(.*)$/.exec(href);
        if (oid && !GUID.test(oid[1])) {
          const j = dest.indexOf('/objects/');
          report('error', 'fwmd.link.bad-guid', line, `/objects/ path is not a GUID: ${oid[1]}`, undefined,
            e && j >= 0 ? f.at(e.destStart + j + 9, e.destEnd) : undefined);
        }
        if (whole && href.length > 1 && href.startsWith('#') && numbers[href.slice(1)] === undefined) {
          let text = '';
          for (let j = i + 1; j < ch.length && ch[j].type !== 'link_close'; j++) text += ch[j].content;
          if (/^\(\d+[a-z]*\)$/.test(text)) {
            report('error', 'fwmd.ref.unknown', line, `no gloss example has id ${href.slice(1)}`, undefined,
              e && dest.startsWith('#') ? f.at(e.destStart, e.destEnd) : undefined);
          }
        }
      }
    }
  }
  return out;
}
