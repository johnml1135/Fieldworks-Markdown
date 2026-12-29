// The rules of check(), shared with runs.ts, which applies them to a piece of a document. Not in the package's exports.
import MarkdownIt from 'markdown-it';
import type { Diagnostic } from './check.js';
import { Ctx, hasClass, isGloss, letter, resolvable } from './plugin.js';
import type { LineMarks } from './attrs.js';
import { Where, parseGloss, validTag } from './gloss.js';
import { validJudgement } from './gloss-tiers.js';
import { matchWritingSystem, parseKeyboard, scanKeyboards } from './ws.js';
import { Block, Region, blockAt, readValue } from './locate.js';
import { type LineEntry, type TableCellMeta, type Tracked, cellsOf, placeLines, same as sameChar } from './positions.js';
import { badValues } from './attr-values.js';

// not MarkdownIt.Token: that namespace does not exist in the ESM types a consumer compiles against
type Token = ReturnType<MarkdownIt['parse']>[number];

const GUID = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;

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
  const hostWsIds = ctx.hostWs ? Object.keys(ctx.hostWs) : [];
  const declared = (tag: string, line: number, at?: At) => {
    const m = matchWritingSystem(tag, wsIds);
    if (m.reason === 'region-ignored') {
      const hm = hostWsIds.length ? matchWritingSystem(tag, hostWsIds) : undefined;
      if (!hm || hm.reason === 'region-ignored' || hm.id === undefined) {
        report('info', 'fwmd.ws.region-ignored', line,
          `writing system ${tag} uses the font, direction and keyboard of ${m.id}`, undefined, at);
      }
    } else if (m.id === undefined && wsIds.length > 0 && !same(tag, ctx.vernacular) && !same(tag, ctx.analysis)) {
      const hm = hostWsIds.length ? matchWritingSystem(tag, hostWsIds) : undefined;
      if (hm?.reason === 'region-ignored') {
        report('info', 'fwmd.ws.region-ignored', line,
          `writing system ${tag} uses the font, direction and keyboard of ${hm.id}`, undefined, at);
      } else if (!hm || hm.id === undefined) {
        const misses = [...new Set([...m.nearMisses, ...(hm?.nearMisses || [])])].sort();
        const near = misses.length ? ` (not used for it: ${misses.join(', ')})` : '';
        report('warning', 'fwmd.ws.undeclared', line, `writing system ${tag} is not in writing-systems${near}`, undefined, at);
      }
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
  const parse = (t: Token) => parseGloss(t.content.replace(/\n$/, ''), ctx, lineOf(t), diag, t.attrGet('judgement'));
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

  // Locate inline attribute blocks and link/image destinations directly from trackPositions() offsets.
  const attrBlockOf = (c: Tracked, region: Region, where: Int32Array): Block | undefined => {
    const segs = (c.meta as { fwmdRawSegs?: number[][] } | null)?.fwmdRawSegs;
    if (!segs?.length) return undefined;
    const blocks: Block[] = [];
    for (const seg of segs) {
      const s = seg[0];
      if (s === undefined || s < 0 || s >= where.length || where[s] < 0) continue;
      const b = blockAt(region.text, where[s]);
      if (b) blocks.push(b);
    }
    if (!blocks.length) return undefined;
    return blocks.length === 1 ? blocks[0] : { open: blocks[0].open, close: blocks[0].close, toks: blocks.flatMap((b) => b.toks) };
  };

  const destOf = (c: Tracked, region: Region, where: Int32Array): { start: number; end: number; text: string } | undefined => {
    const d = c.dest;
    if (!d) return undefined;
    const [a, b] = d;
    if (a < 0 || a >= where.length || where[a] < 0) return undefined;
    const start = where[a];
    if (b <= a) return { start, end: start, text: '' };
    if (b - 1 >= where.length || where[b - 1] < 0) return undefined;
    const end = where[b - 1] + 1;
    return { start, end, text: region.text.slice(start, end) };
  };

  const regionCache = new Map<string, { region: Region; lines: LineEntry[] }>();
  const regionOf = (first: number, end: number) => {
    const key = first + ':' + end;
    let entry = regionCache.get(key);
    if (!entry) {
      const region = new Region(srcLines, first, end);
      const lines: LineEntry[] = [];
      let pos = 0;
      for (let i = first; i < end && i < srcLines.length; i++) {
        lines.push({ text: srcLines[i], start: pos });
        pos += srcLines[i].length + 1;
      }
      entry = { region, lines };
      regionCache.set(key, entry);
    }
    return entry;
  };

  const checkJudgement = (t: Token, line: number, loc: Located) => {
    const j = t.attrGet('judgement');
    if (j === null || validJudgement(j)) return;
    const f = mk(loc);
    const k = loc.block?.toks.find((x) => x.kind === 'kv' && x.name === 'judgement' && readValue(x.value ?? '') === j);
    const at = k && k.vStart !== undefined
      ? (j === '' ? f.at(k.vStart - 1, k.vEnd! + 1) : f.at(k.vStart, k.vEnd!))
      : undefined;
    report('error', 'fwmd.gloss.bad-judgement', line,
      j === '' ? 'judgement must not be empty' : `judgement must not contain whitespace: ${j}`, undefined, at);
  };

  let blockMap: [number, number] = [ctx.offset, ctx.offset + 1]; // table cells have no map of their own: use the row's
  let blockStart = 1;
  let atx = false;
  let outside: [number, [number, number]] = [blockStart, blockMap];
  let cachedRowKey = '';
  let cachedCells: { text: string; at: number[] }[] = [];
  for (const t of tokens) {
    // a footnote read at its reference: the blocks after it are still those of the reference
    if (t.type === 'fwmd_note_use_open') {
      outside = [blockStart, blockMap];
    } else if (t.type === 'fwmd_note_use_close') {
      [blockStart, blockMap] = outside;
    }
    if (t.type === 'heading_open') atx = t.markup[0] === '#';
    else if (t.type === 'heading_close') atx = false;
    if (t.map && t.type !== 'inline') {
      blockStart = lineOf(t);
      blockMap = [ctx.offset + t.map[0], ctx.offset + t.map[1]];
    }
    if (resolvable(t)) resolve(t, lineOf(t), marked(t, lineOf(t), t.type === 'div_open' ? divLoc(t) : {}));
    else if (isGloss(t)) {
      const loc = marked(t, lineOf(t), fenceLoc(t));
      resolve(t, lineOf(t), loc);
      checkJudgement(t, lineOf(t), loc);
    }
    if (t.type !== 'inline' || !t.children) continue;
    const ch = t.children as Tracked[];
    let line = t.map ? lineOf(t) : blockStart;
    const [first, end] = t.map ? [ctx.offset + t.map[0], ctx.offset + t.map[1]] : blockMap;
    const { region, lines } = regionOf(first, end);
    const meta = t.meta as (Partial<TableCellMeta> & { copy?: number }) | null;
    let where: Int32Array;
    if (meta && meta.row !== undefined && meta.from !== undefined && meta.cell !== undefined) {
      const rowIdx = ctx.offset + meta.row - first;
      const rowLine = lines[rowIdx];
      const rowKey = `${first}:${end}:${rowIdx}:${meta.from}`;
      if (rowKey !== cachedRowKey) {
        cachedRowKey = rowKey;
        cachedCells = rowLine ? cellsOf(rowLine.text, meta.from) : [];
      }
      const cell = cachedCells[meta.cell];
      where = new Int32Array(t.content.length).fill(-1);
      if (rowLine && cell) {
        for (let i = 0; i < t.content.length; i++) {
          if (sameChar(t.content[i], rowLine.text[cell.at[i]])) where[i] = rowLine.start + cell.at[i];
        }
      }
    } else {
      where = placeLines(t.content, lines, 0, atx);
    }
    for (let i = 0; i < ch.length; i++) {
      const c = ch[i];
      if (c.type === 'softbreak' || c.type === 'hardbreak') line++;
      else if (c.type === 'span_open') {
        const block = attrBlockOf(c, region, where);
        const loc: Located = block ? { block, region } : {};
        resolve(c, line, loc);
      } else if (c.type === 'image') {
        const block = attrBlockOf(c, region, where);
        const f = mk({ region });
        const guid = c.attrGet('guid');
        if (guid !== null && !GUID.test(guid)) {
          const k = block?.toks.find((x) => x.kind === 'kv' && x.name === 'guid' && x.value === guid);
          report('error', 'fwmd.link.bad-guid', line, `guid= is not a GUID: ${guid}`, undefined,
            k && k.vStart !== undefined ? f.at(k.vStart, k.vEnd!) : undefined);
        }
      } else if (c.type === 'link_open') {
        const block = attrBlockOf(c, region, where);
        const f = mk({ region });
        resolve(c, line, block ? { block, region } : {});
        const d = destOf(c, region, where);
        const dest = d ? d.text : '';
        const guid = c.attrGet('guid');
        if (guid !== null && !GUID.test(guid)) {
          const k = block?.toks.find((x) => x.kind === 'kv' && x.name === 'guid' && x.value === guid);
          report('error', 'fwmd.link.bad-guid', line, `guid= is not a GUID: ${guid}`, undefined,
            k && k.vStart !== undefined ? f.at(k.vStart, k.vEnd!) : undefined);
        }
        const href = c.attrGet('href') || '';
        const oid = /^\/objects\/(.*)$/.exec(href);
        if (oid && !GUID.test(oid[1])) {
          const j = dest.indexOf('/objects/');
          report('error', 'fwmd.link.bad-guid', line, `/objects/ path is not a GUID: ${oid[1]}`, undefined,
            d && j >= 0 ? f.at(d.start + j + 9, d.end) : undefined);
        }
        if (whole && href.length > 1 && href.startsWith('#') && numbers[href.slice(1)] === undefined) {
          let text = '';
          for (let j = i + 1; j < ch.length && ch[j].type !== 'link_close'; j++) text += ch[j].content;
          if (/^\(\d+[a-z]*\)$/.test(text)) {
            report('error', 'fwmd.ref.unknown', line, `no gloss example has id ${href.slice(1)}`, undefined,
              d && dest.startsWith('#') ? f.at(d.start, d.end) : undefined);
          }
        }
      }
    }
  }
  return out;
}
