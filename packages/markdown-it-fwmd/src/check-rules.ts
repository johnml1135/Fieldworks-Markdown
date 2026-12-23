// The rules of check(), shared with runs.ts, which applies them to a piece of a document. Not in the package's exports.
import MarkdownIt from 'markdown-it';
import type { Diagnostic } from './check.js';
import { Ctx, resolvable } from './plugin.js';
import type { LineMarks } from './attrs.js';
import { Where, parseGloss, validTag } from './gloss.js';
import { matchWritingSystem, parseKeyboard, scanKeyboards } from './ws.js';
import { Block, Region, blockAt, scanInline } from './locate.js';
import { badValues } from './attr-values.js';

// not MarkdownIt.Token: that namespace does not exist in the ESM types a consumer compiles against
type Token = ReturnType<MarkdownIt['parse']>[number];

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
  const same = (tag: string, id?: string) => {
    const { reason } = matchWritingSystem(tag, id === undefined ? [] : [id]);
    return reason !== undefined && reason !== 'region-ignored';
  };
  const wsIds = Object.keys(ctx.ws);
  const declared = (tag: string, line: number, at?: At) => {
    const m = matchWritingSystem(tag, wsIds);
    if (m.reason === 'region-ignored') {
      report('info', 'fwmd.ws.region-ignored', line,
        `writing system ${tag} uses the font, direction and keyboard of ${m.id}`, undefined, at);
    } else if (m.id === undefined && wsIds.length > 0 && !same(tag, ctx.vernacular) && !same(tag, ctx.analysis)) {
      const near = m.nearMisses.length ? ` (not used for it: ${m.nearMisses.join(', ')})` : '';
      report('warning', 'fwmd.ws.undeclared', line, `writing system ${tag} is not in writing-systems${near}`, undefined, at);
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

  for (const b of badValues(tokens, ctx.offset, srcLines)) {
    report('error', 'fwmd.attr.bad-value', b.line, b.why, undefined,
      b.column === undefined ? undefined : { line: b.line, col: b.column - 1, end: b.endColumn! - 1 });
  }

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

  // The attribute block of an element, as a source position finder. `block` is undefined when the block cannot
  // be found; every finder then returns undefined and the diagnostic has no column. A finder takes offsets in
  // `region`, or, without one, a line and column as `line * LINE + column`.
  interface Located { block?: Block; region?: Region }
  const LINE = 2 ** 24;
  const mk = (loc: Located) => ({
    at: (a: number, b: number): At | undefined => {
      if (!loc.block && !loc.region) return undefined;
      const p = loc.region ? loc.region.at(a) : { line: Math.floor(a / LINE), col: a % LINE };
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

  // The blocks of an element that lines above mark: its own (`own`, on `line`), then those of the lines, the
  // nearest first. The first that names a role is the one a "duplicate" diagnostic points at.
  const marked = (t: Token, line: number, own: Located): Located => {
    const ranges = (t.meta as Partial<LineMarks> | null)?.fwmdLines;
    if (!ranges) return own;
    const found: Block[] = [];
    const add = (n: number, b: Block) => {
      const move = (i: number) => n * LINE + i;
      const toks = b.toks.map((k) => ({
        ...k, start: move(k.start), end: move(k.end),
        ...(k.vStart === undefined ? {} : { vStart: move(k.vStart), vEnd: move(k.vEnd!) }),
      }));
      found.push({ open: move(b.open), close: move(b.close), toks });
    };
    if (own.block && own.region) add(line, { ...own.block });
    for (let r = ranges.length - 1; r >= 0; r--) {
      for (let n = ctx.offset + ranges[r][1]; n > ctx.offset + ranges[r][0]; n--) {
        const text = srcLines[n - 1];
        for (let b = text === undefined ? undefined : blockAt(text, text.indexOf('{')); b; b = blockAt(text, b.close)) add(n, b);
      }
    }
    if (!found.length) return {};
    const main = found.find((b) => b.toks.some((k) => k.kind === 'class' && (k.name === 'v' || k.name === 'a'))) || found[0];
    return { block: { open: main.open, close: main.close, toks: found.flatMap((b) => b.toks) } };
  };

  const fenceLoc = (t: Token): Located => {
    const text = srcLines[lineOf(t) - 1];
    const open = text === undefined ? -1 : text.indexOf('{');
    return open < 0 ? {} : { region: new Region(srcLines, lineOf(t) - 1, lineOf(t)), block: blockAt(text, open) };
  };

  // Spans and links of a paragraph are matched to its source text by order. A table row is one region for
  // all its cells, so the counters live with the region.
  const scans = new Map<string, ReturnType<typeof scanInline> & { region: Region; s: number; l: number; im: number }>();
  // `[^a]` of a footnote reference is no span, link or picture
  // Within its own footnote a label is not one (notes.ts).
  const noteMarks = new Map<string, string>(); // as written -> label
  for (const t of tokens) for (const c of t.children || []) if (c.type === 'fwmd_note_ref') noteMarks.set(c.meta.raw, c.meta.label);
  let note: string | undefined; // the footnote being read
  const isMark = (raw: string): boolean => noteMarks.has(raw) && noteMarks.get(raw) !== note;
  const scanOf = (first: number, end: number, copy: number | undefined) => {
    const key = first + ':' + end + ':' + copy;
    let sc = scans.get(key);
    if (!sc) {
      const region = new Region(srcLines, first, end);
      sc = { region, ...scanInline(region.text, isMark), s: 0, l: 0, im: 0 };
      scans.set(key, sc);
    }
    return sc;
  };

  let blockMap: [number, number] = [ctx.offset, ctx.offset + 1]; // table cells have no map of their own: use the row's
  let blockStart = 1;
  let outside: [number, [number, number]] = [blockStart, blockMap];
  for (const t of tokens) {
    // a footnote read at its reference: the blocks after it are still those of the reference
    if (t.type === 'fwmd_note_use_open') {
      outside = [blockStart, blockMap];
      note = (t.meta as { label: string }).label;
    } else if (t.type === 'fwmd_note_use_close') {
      [blockStart, blockMap] = outside;
      note = undefined;
    }
    if (t.map && t.type !== 'inline') {
      blockStart = lineOf(t);
      blockMap = [ctx.offset + t.map[0], ctx.offset + t.map[1]];
    }
    if (resolvable(t)) resolve(t, lineOf(t), marked(t, lineOf(t), t.type === 'div_open' ? divLoc(t) : {}));
    else if (isGloss(t)) resolve(t, lineOf(t), marked(t, lineOf(t), fenceLoc(t)));
    if (t.type !== 'inline' || !t.children) continue;
    const ch = t.children;
    let line = t.map ? lineOf(t) : blockStart;
    const [first, end] = t.map ? [ctx.offset + t.map[0], ctx.offset + t.map[1]] : blockMap;
    const sc = scanOf(first, end, (t.meta as { copy?: number } | null)?.copy);
    for (let i = 0; i < ch.length; i++) {
      const c = ch[i];
      if (c.type === 'softbreak' || c.type === 'hardbreak') line++;
      else if (c.type === 'span_open') {
        // Bracketed spans are matched in order of their `[`, which is the order of their span_open tokens; a span
        // around a word, a space or emphasis by the text of its block.
        const raw: string | undefined = c.meta?.fwmdBlock;
        let e: { block: Block } | undefined;
        if (raw === undefined) e = sc.spans[sc.s++];
        else {
          const k = sc.loose.findIndex((b) => raw === sc.region.text.slice(b.open, b.open + raw.length));
          if (k >= 0) e = { block: sc.loose.splice(k, 1)[0] };
        }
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
