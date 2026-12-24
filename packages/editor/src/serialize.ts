import type { Node as PmNode } from 'prosemirror-model';
import { LineIndex } from './lines.js';
import { type BlockOrigin, FM_RE, getParser, type InitialBlockEntry, type ParsedDoc, parseFwmd, type References } from './parse.js';
import { SourceMap } from './source-map.js';
import { splices } from './splice.js';
import { computeMinimalChanges } from './text-change.js';
import { isBlank, prepare, serializeBlock, serializeCaption, type Spell } from './write.js';

export interface TextChange {
  from: number;
  to: number;
  insert: string;
}

export interface SerializedDoc {
  doc: PmNode;
  markdown: string;
  norm: string;
  origins: WeakMap<PmNode, BlockOrigin>;
  blockEntries: InitialBlockEntry[];
  trailingSep: string;
  lineIndex: LineIndex;
  hasBom: boolean;
  eol: '\n' | '\r\n';
  references: References;
  /** Set while the text is still as loaded. */
  text?: string;
  blockChanges: TextChange[];
  readonly sourceMap: SourceMap;
}

/** A block whose new text does not read back as what the editor shows. */
export interface RewrittenBlock {
  /** The node type, such as `table`. */
  type: string;
  /** The 1-based line it starts on. */
  line: number;
  /** Where the block now is, as offsets into the text. */
  from: number;
  to: number;
  /** The lines that differ, as the author had them and as they were written. */
  before: string;
  after: string;
}

/** A rewrite in plain words, for a host to show. */
export function describeRewrite({ type, line, before, after }: RewrittenBlock): string {
  const quote = (text: string) => {
    const flat = text.replace(/\s+/g, ' ').trim();
    return `"${flat.length > 120 ? `${flat.slice(0, 117)}...` : flat}"`;
  };
  return `The ${type.replace(/_/g, ' ')} at line ${line} could not be written exactly as shown: ${quote(before)} became ${quote(after)}. Undo brings the earlier text back.`;
}

/** `a` and `b` without the whole lines they start and end with alike. */
function differingLines(a: string, b: string): [string, string] {
  const x = a.split('\n');
  const y = b.split('\n');
  let start = 0;
  while (start < x.length - 1 && start < y.length - 1 && x[start] === y[start]) start++;
  let end = 0;
  while (end < x.length - 1 - start && end < y.length - 1 - start && x[x.length - 1 - end] === y[y.length - 1 - end]) end++;
  return [x.slice(start, x.length - end).join('\n'), y.slice(start, y.length - end).join('\n')];
}

export type SerializePrev = ParsedDoc | SerializedDoc;

/** What the text says about one top-level block, apart from the block's node. */
export interface TextState {
  blocks: readonly BlockOrigin[];
  trailingSep: string;
  hasBom: boolean;
  eol: '\n' | '\r\n';
  references: References;
  /** The exact text of a state that was loaded rather than written here, such as one with mixed line ends. */
  text?: string;
}

export function textStateOf(prev: SerializePrev): TextState {
  return states.get(prev) ?? readState(prev);
}

/** The state each assembled document was built from, so a keystroke does not collect it again. */
const states = new WeakMap<SerializePrev, TextState>();

function readState(prev: SerializePrev): TextState {
  const blocks: BlockOrigin[] = [];
  prev.doc.forEach((node) => blocks.push(prev.origins.get(node) ?? { raw: serializeBlock(node, prev.references), sepBefore: '\n\n' }));
  return {
    blocks,
    trailingSep: prev.trailingSep,
    hasBom: prev.hasBom,
    eol: prev.eol,
    references: prev.references,
    text: prev.text,
  };
}

/** The serialized form of `doc` when its text is `state`. `blockChanges` leads from `prev` to it. */
export function assembleDoc(doc: PmNode, state: TextState, prev: SerializePrev): SerializedDoc {
  const { hasBom, eol, trailingSep, references } = state;
  const origins = new WeakMap<PmNode, BlockOrigin>();
  const entries: InitialBlockEntry[] = [];
    const parts: string[] = [];
  let normCursor = 0;
  let pmCursor = 0;
  doc.forEach((node, _offset, i) => {
    const origin = state.blocks[i];
    const { raw, sepBefore } = origin;
    parts.push(sepBefore, raw);
    const mdNormFrom = normCursor + sepBefore.length;
    const mdNormTo = mdNormFrom + raw.length;
    normCursor = mdNormTo;
    origins.set(node, origin);
    entries.push({ node, pmFrom: pmCursor, pmTo: pmCursor + node.nodeSize, mdNormFrom, mdNormTo, raw });
    pmCursor += node.nodeSize;
  });
  parts.push(trailingSep);

  const norm = parts.join('');
  const body = eol === '\r\n' ? norm.replace(/\n/g, '\r\n') : norm;
  const markdown = state.text ?? (hasBom ? '\uFEFF' + body : body);
  const lineIndex = new LineIndex(markdown, norm, hasBom, eol);
  const blockChanges = computeMinimalChanges(prev.norm, norm).map(({ from, to, insert }) => ({
    from: prev.lineIndex.normToOrig(from),
    to: prev.lineIndex.normToOrig(to),
    insert: eol === '\r\n' ? insert.replace(/\n/g, '\r\n') : insert,
  }));

  let cachedSourceMap: SourceMap | undefined;
  const assembled: SerializedDoc = {
    doc,
    markdown,
    norm,
    origins,
    blockEntries: entries,
    trailingSep,
    references,
    text: state.text,
    lineIndex,
    hasBom,
    eol,
    blockChanges,
    get sourceMap(): SourceMap {
      if (!cachedSourceMap) cachedSourceMap = new SourceMap(entries, lineIndex);
      return cachedSourceMap;
    },
  };
  states.set(assembled, state);
  return assembled;
}

/** `raw` plus the closing lines its divs lack. A div with no closer would take in whatever is written after it. */
function closeDivs(raw: string): string {
  const fences = raw.match(/:{3,}/g);
  if (!fences) return raw;
  // as long as the longest fence, so that each line added closes the innermost div still open
  const closer = fences.reduce((a, b) => (b.length > a.length ? b : a));
  let closed = raw;
  for (let i = 0; i < fences.length; i++) {
    const lines = closed.split('\n').length;
    const tokens = getParser().parse(`${closed}\n\nx\n`, {});
    // the probe line comes out as a paragraph of its own once nothing before it is open
    if (tokens.some((t) => t.type === 'paragraph_open' && t.level === 0 && t.map![0] === lines + 1)) break;
    closed += `\n${closer}`;
  }
  return closed;
}

/** A piece of a textblock's content, as `toJSON` gives it. */
interface Inline {
  type: string;
  text?: string;
  marks?: { type: string }[];
}

/**
 * `inline` with emphasis taken off the spaces at its edges, where Markdown cannot say it, and spaces beside a line
 * break gone.
 */
function saidInline(inline: Inline[]): Inline[] {
  const blank = (c: Inline | undefined) => c?.text !== undefined && !c.text.trim();
  const pieces = inline.flatMap((c, i) => {
    if (c.text === undefined) return [c];
    // How a `^` or `~` was spelled says nothing else: the writer also escapes some that were typed.
    const marks = c.marks?.filter((m) => m.type !== 'literal');
    const plain: Inline = { type: c.type, ...(marks?.length && { marks }) };
    let text = c.text;
    if (inline[i - 1]?.type === 'hard_break') text = text.replace(/^[ \t]+/, '');
    if (inline[i + 1]?.type === 'hard_break') text = text.replace(/[ \t]+$/, '');
    return text.split(/([ \t]+)/).filter(Boolean).map((part): Inline => ({ ...plain, text: part }));
  });
  const out: Inline[] = [];
  pieces.forEach((piece, i) => {
    let c = piece;
    if (blank(c) && c.marks) {
      let before = i - 1;
      let after = i + 1;
      while (blank(pieces[before])) before--;
      while (blank(pieces[after])) after++;
      const has = (other: Inline | undefined, mark: string) => !!other?.marks?.some((m) => JSON.stringify(m) === mark);
      const marks = c.marks.filter((m) => {
        const json = JSON.stringify(m);
        return !['em', 'strong', 'strike'].includes(m.type) || (has(pieces[before], json) && has(pieces[after], json));
      });
      c = { type: c.type, text: c.text, ...(marks.length && { marks }) };
    }
    const last = out[out.length - 1];
    if (c.text !== undefined && last?.text !== undefined && JSON.stringify(c.marks) === JSON.stringify(last.marks)) {
      out[out.length - 1] = { ...last, text: last.text + c.text };
    } else out.push(c);
  });
  return out;
}

/**
 * A block's meaning: what the writer takes from it, without the fence it has. An address is taken in the form the
 * parser gives it, percent-encoded, as the document holds one set in the editor as it was typed.
 */
function said(node: PmNode): string {
  return JSON.stringify(prepare(node).toJSON(), (key, value) => {
    if (key === 'fence') return undefined;
    // nor the bullet a list is written with, which changes to keep it apart from its neighbor
    if (key === 'bullet') return undefined;
    if (key === 'href' || key === 'src') return getParser().normalizeLink(value as string);
    return key === 'content' ? saidInline(value as Inline[]) : value;
  });
}

/**
 * `text`, written for `node`; or, should that not read back as shown, the same with letters beside emphasis as
 * character references, where that does.
 */
function asShown(node: PmNode, references: References, text: string, anew: (how: Spell) => string): string {
  const reads = (written: string) => {
    const read = parseFwmd(`\n${written}`, references);
    return read.ok && !!read.blockEntries[0] && said(read.blockEntries[0].node) === said(node);
  };
  // Only where it makes the text read as shown: elsewhere the references would be there for nothing.
  return reads(text) ? text : ([anew('needed'), anew('all')].find(reads) ?? text);
}

/** A picture's caption, a paragraph, as Markdown that reads back as shown. */
export function captionText(paragraph: PmNode): string {
  return asShown(paragraph, {}, serializeCaption(paragraph), (how) => serializeCaption(paragraph, how));
}

const isList = (node: PmNode): boolean => /_list$/.test(node.type.name);

/** The `.`, `)` or bullet that the text of a list was written with, below any line of its attributes. */
const markerIn = (raw: string): string => /^(?:\{.*\n)?[ \t]*(?:\d+([.)])|([-+*]))/.exec(raw)?.slice(1).join('') ?? '';

/** The link definitions written inside a quote or list item, which its node does not hold. */
function definitionsIn(raw: string): string[] {
  if (!raw.includes(']:')) return [];
  const lines = raw.split('\n');
  return getParser()
    .parse(raw, {})
    .filter((t) => t.type === 'fwmd_refdef' && t.level > 0 && !t.meta.footnote)
    .map((t) => lines.slice(t.map![0], t.map![1]).join('\n').replace(/^[ \t>]*(?:(?:[-+*]|\d+[.)])[ \t]+)?/gm, ''));
}

/**
 * The ways to write a changed run, tried until one reads back as what is shown: as the writer has it; with a blank
 * line around what changed; with the blocks that a neighbor can change made to stand
 * alone: an open div closed, a kept block that is indented written anew. Each with and without the letters beside an emphasis marker
 * spelled out (see {@link serializeBlock}). The last also gives a kept list another marker where it joins the one above.
 */
const WAYS = [0, 1, 2].flatMap((plain) => [false, true].map((spell) => ({ plain, spell })));

/** Where the text of a run of blocks comes from. */
interface Source {
  node: PmNode;
  /** The old block it is, or takes the place of. */
  from?: number;
  /** It is the old block itself, whose text is kept. */
  kept: boolean;
  /** Definitions of blocks removed above it. */
  carried: string[];
}

/**
 * Serializes `doc`, an edited form of `prev.doc`. Blocks the edit left alone keep their text; the others are written
 * anew, and definitions above or inside a block that goes stay. Nothing is refused: `rewritten` names a block whose
 * text does not read back as shown.
 */
export function serializeFwmd(doc: PmNode, prev: SerializePrev): SerializedDoc & { rewritten: RewrittenBlock[] } {
  const state = textStateOf(prev);
  const old = prev.doc.content.content;
  const next = doc.content.content;
  let start = 0;
  while (start < old.length && old[start] === next[start]) start++;
  if (start === old.length && start === next.length) return Object.assign(assembleDoc(doc, state, prev), { rewritten: [] });
  let end = 0;
  while (end < Math.min(old.length, next.length) - start && old[old.length - 1 - end] === next[next.length - 1 - end]) end++;

  // One written block on each side shows whether the new text runs into its neighbors.
  const solid = (node: PmNode) => !isBlank(node) && node.type.name !== 'front_matter';
  const alone = (node: PmNode) => solid(node) && node.type.name !== 'attr_line';
  while (start > 0 && !alone(next[--start]));
  while (end > 0 && !alone(next[next.length - end--]));

  const front = next[0]?.type.name === 'front_matter' ? next[0] : null;
  const first = Math.max(start, front ? 1 : 0);
  const last = next.length - end;
  const oldSolid = old.map((_, i) => i).filter((i) => i >= start && i < old.length - end && solid(old[i]));
  const newSolid = next.map((_, j) => j).filter((j) => j >= first && j < last && solid(next[j]));
  const oldFirst = old.findIndex(solid);
  const newFirst = next.findIndex(solid);

  // Each old block gives its separator to one new block: itself, or else the changed blocks are paired in order.
  const free = new Set(oldSolid);
  const sources = new Map<number, Source>();
  for (const j of newSolid) {
    const i = oldSolid.find((i) => free.has(i) && old[i] === next[j]);
    if (i !== undefined) free.delete(i);
    sources.set(j, { node: next[j], from: i, kept: i !== undefined, carried: [] });
  }
  const replaced = [...free];
  for (const source of sources.values()) if (!source.kept) source.from = replaced.shift();

  const wanted = newSolid.map((j) => said(next[j]));
  /** The blocks of the run that do not read back as shown; null when all do. */
  const misread = ({ blocks, tail }: { blocks: BlockOrigin[]; tail: string }): number[] | null => {
    // The leading line keeps a rule at the start from being read as front matter.
    const text = blocks.slice(first, last).map((b) => b.sepBefore + b.raw).join('') + (end ? '' : tail);
    const read = parseFwmd(`\n${text}`, state.references);
    const got = read.ok ? read.blockEntries.filter((e) => !read.origins.get(e.node)?.syntheticEmpty) : [];
    if (got.length !== wanted.length) return newSolid.filter((j) => !sources.get(j)!.kept);
    const wrong = newSolid.filter((_, k) => said(got[k].node) !== wanted[k]);
    return wrong.length ? wrong : null;
  };

  // Text typed or deleted in one block goes straight into its source, where that reads back as shown. The source is
  // that of `prev`, the text as last saved, loaded or restored by undo, so the offsets are those of this edit.
  const changed = next.flatMap((node, i) => (node === old[i] ? [] : [i]));
  if (old.length === next.length && changed.length === 1 && solid(old[changed[0]]) && solid(next[changed[0]])) {
    const [i] = changed;
    const { raw } = state.blocks[i];
    for (const text of splices(old[i], next[i], raw)) {
      // Nothing may change a definition written inside the block: its node does not hold it.
      if (definitionsIn(text).join('\n') !== definitionsIn(raw).join('\n')) continue;
      const blocks = state.blocks.slice();
      blocks[i] = { ...state.blocks[i], raw: text };
      if (misread({ blocks, tail: state.trailingSep })) continue;
      return Object.assign(assembleDoc(doc, { ...state, blocks, text: undefined }, prev), { rewritten: [] });
    }
  }

  const texts = new Map<number, string>();
  for (const [j, { node, from, kept }] of sources) {
    texts.set(j, kept ? state.blocks[from!].raw : serializeBlock(node, state.references));
  }

  // What a block that goes, or is written anew, said besides what its node holds.
  const after: string[] = [];
  const carry = (i: number, lines: string[]) => {
    const to = [...sources.values()].find((s) => s.from !== undefined && s.from > i);
    (to ? to.carried : after).push(...lines);
  };
  for (const i of replaced) carry(i, [state.blocks[i].sepBefore.trim()].filter(Boolean));
  for (const i of oldSolid) {
    if ([...sources.values()].some((s) => s.kept && s.from === i)) continue;
    const taken = [...sources].find(([, s]) => s.from === i)?.[0];
    const lost = definitionsIn(state.blocks[i].raw).filter((d) => taken === undefined || !texts.get(taken)!.includes(d));
    carry(i, lost);
  }

  const lead = /^\s*/.exec(state.blocks[oldFirst]?.sepBefore ?? '')![0];
  const separator = (j: number, { from, carried }: Source): string => {
    const was = from === undefined ? '\n\n' : state.blocks[from].sepBefore;
    const defs = [...carried, was.trim()].filter(Boolean).join('\n\n');
    if (j === newFirst) {
      if (from === oldFirst && !carried.length) return was;
      const space = front && !lead.includes('\n') ? '\n\n' : lead;
      return defs ? `${space}${defs}\n\n` : space;
    }
    if (!carried.length && from !== oldFirst && was.includes('\n')) return was;
    return defs ? `\n\n${defs}\n\n` : '\n\n';
  };

  let trailing = state.trailingSep;
  if (after.length) {
    const rest = trailing.replace(/^\n+/, '');
    trailing = `${next.some(solid) ? '\n\n' : ''}${after.join('\n\n')}${rest ? `\n\n${rest}` : '\n'}`;
  }

  /** Whether block `j` or the written block above it is not as it was. */
  const moved = (j: number): boolean => {
    const source = sources.get(j);
    if (!source) return false;
    if (!source.kept) return true;
    let above = j - 1;
    while (above >= 0 && !solid(next[above])) above--;
    let was = source.from! - 1;
    while (was >= 0 && !solid(old[was])) was--;
    return next[above] !== old[was];
  };

  const write = ({ plain, spell }: (typeof WAYS)[number]) => {
    const done: BlockOrigin[] = [];
    /**
     * The markers a list at `j` must not take: of the written list of its kind above, and, for one written anew, of a
     * kept one below.
     */
    const takenAt = (j: number, above: number): string[] => {
      let below = j + 1;
      while (below < next.length && !solid(next[below])) below++;
      const source = sources.get(below);
      const texted = (k: number) => (k < start ? state.blocks[k] : state.blocks[k - next.length + old.length]).raw;
      const same = (k: number) => next[k]?.type === next[j].type;
      const out = same(above) ? [markerIn(done[above].raw)] : [];
      if (!sources.get(j)!.kept && same(below) && (!source || source.kept)) out.push(markerIn(source ? texts.get(below)! : texted(below)));
      return out;
    };
    const block = (node: PmNode, j: number): BlockOrigin => {
      if (node === front) return node === old[0] ? state.blocks[0] : { raw: String(node.attrs.raw), sepBefore: '' };
      if (!solid(node)) return { raw: '', sepBefore: '' };
      const source = sources.get(j);
      // outside the run: the block at the same distance from the start or the end
      if (!source) return state.blocks[j < start ? j : j - next.length + old.length];
      let sepBefore = separator(j, source);
      let raw = texts.get(j)!;
      let above = j - 1;
      while (above >= 0 && !solid(next[above])) above--;
      const taken = isList(node) ? takenAt(j, above) : [];
      const anew = (how?: Spell) => serializeBlock(node, state.references, how, taken);
      if (!source.kept && taken.includes(markerIn(raw))) raw = anew();
      // what parts a block from the one above is the blank line right after that one
      if (plain && j !== newFirst && (moved(j) || moved(above)) && !/^\n[ \t>]*\n/.test(sepBefore)) {
        sepBefore = `\n\n${sepBefore.replace(/^\s+/, '')}`;
      }
      if (spell && !source.kept) raw = asShown(node, state.references, raw, anew);
      if (plain === 2) {
        if (node.type.name === 'fenced_div') raw = closeDivs(raw);
        else if (source.kept && (/^[ \t]/.test(raw) || (isList(node) && taken.includes(markerIn(raw))))) raw = anew();
      }
      return { raw, sepBefore };
    };
    next.forEach((node, j) => done.push(block(node, j)));
    const blocks = done;
    let tail = trailing;
    // What follows the last block, such as a link definition, must not run into a changed one.
    if (plain && tail.trim() && moved(newSolid[newSolid.length - 1])) tail = `\n\n${tail.replace(/^\n+/, '')}`;
    // Nor may it join the line of the block above, as when every block below the front matter is gone.
    if (tail.trim() && !tail.startsWith('\n') && blocks.some((b) => b.raw)) tail = `\n\n${tail}`;
    // A `---` break that comes to open the file, with a line further down to close it, would be front matter.
    if (!front && newFirst >= 0 && next[newFirst].type.name === 'horizontal_rule' && !blocks[newFirst].sepBefore) {
      if (FM_RE.test(blocks.map((b) => b.sepBefore + b.raw).join('') + tail)) {
        blocks[newFirst] = { raw: blocks[newFirst].raw.replace(/^-{3,}/, '***'), sepBefore: '' };
      }
    }
    return { blocks, tail };
  };

  let chosen = write(WAYS[0]);
  let wrong = misread(chosen);
  for (let i = 1; wrong && i < WAYS.length; i++) {
    const other = write(WAYS[i]);
    if (misread(other)) continue;
    chosen = other;
    wrong = null;
  }
  // Nothing reads back as shown: the text is still written, as plainly as it can be, and named in the report.
  if (wrong) {
    chosen = write({ plain: 1, spell: true });
    wrong = misread(chosen) ?? [];
  }

  // A heading is written on one line, so the break of a setext heading is lost with the first edit, whether the editor
  // or the writer takes it out: the host is told.
  const broken = (node: PmNode) => node.type.name === 'heading' && node.content.content.some((c) => c.type.name === 'hard_break');
  const lost = newSolid.filter((j) => {
    const { from, kept } = sources.get(j)!;
    return !kept && from !== undefined && next[j].type.name === 'heading' && broken(old[from]);
  });

  const written = assembleDoc(doc, { ...state, blocks: chosen.blocks, trailingSep: chosen.tail, text: undefined }, prev);
  const rewritten = [...new Set([...(wrong ?? []), ...lost])].map((j): RewrittenBlock => {
    const entry = written.blockEntries[j];
    const { from } = sources.get(j)!;
    const [before, after] = differingLines(from === undefined ? '' : state.blocks[from].raw, entry.raw);
    return {
      type: entry.node.type.name,
      line: written.norm.slice(0, entry.mdNormFrom).split('\n').length,
      from: written.lineIndex.normToOrig(entry.mdNormFrom),
      to: written.lineIndex.normToOrig(entry.mdNormTo),
      before,
      after,
    };
  });
  return Object.assign(written, { rewritten });
}
