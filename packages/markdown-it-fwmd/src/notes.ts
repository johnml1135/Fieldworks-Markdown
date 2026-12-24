// Footnotes as Pandoc's commonmark_x reads them (spec R-L0-5 to R-L0-9): `[^label]` and `[^label]: ...`.
// There are no inline notes `^[...]`. The block and inline rules leave the definitions where they are written, for
// check() and the text reader; `takeNotes` and `inlineNotes` then put them where the renderer and Pandoc do.
import type MarkdownIt from 'markdown-it';

// not MarkdownIt.State* / MarkdownIt.Token: those namespaces do not exist in the ESM types a consumer compiles against
type StateBlock = Parameters<Parameters<MarkdownIt['block']['ruler']['push']>[1]>[0];
type StateCore = Parameters<Parameters<MarkdownIt['core']['ruler']['push']>[1]>[0];
type StateInline = Parameters<Parameters<MarkdownIt['inline']['ruler']['push']>[1]>[0];
type Token = ReturnType<MarkdownIt['parse']>[number];
type TokenType = StateCore['Token'];

/** `env.fwmdNotes`: the labels of the definitions, as markdown-it normalizes them, `^` included. */
export interface NoteEnv { fwmdNotes?: { [label: string]: true } }

/** `token.meta` of a `fwmd_note_ref`. */
export interface NoteRef {
  label: string;
  /** As written: `[^a]`. */
  raw: string;
  /** In a footnote, a reference to another one, which shows nothing. */
  dropped?: boolean;
  /** The number shown; `body` is the note's own copy, absent when the reference shares an earlier one. */
  n?: number;
  body?: Token[];
}

/**
 * The index of the `]` of a `[^label]` at `src[at]`, or -1. A label holds no line break and no unescaped bracket,
 * and not only spaces. The scan stops at the next `[`, so many of them cost linear time.
 */
export function noteLabelEnd(src: string, at: number, max: number): number {
  if (src.charCodeAt(at) !== 0x5b || src.charCodeAt(at + 1) !== 0x5e) return -1;
  let visible = false;
  for (let i = at + 2; i < max; i++) {
    const c = src[i];
    if (c === ']') return visible ? i : -1;
    if (c === '[' || c === '\n') return -1;
    if (c === '\\') i++;
    if (c !== ' ' && c !== '\t') visible = true;
  }
  return -1;
}

/**
 * The key a definition and a reference share. `label` starts with `^`; spaces beside it do not count, and composed
 * and decomposed letters are the same, as in Pandoc, which composes its input.
 */
export const noteKey = (md: MarkdownIt, label: string): string =>
  '^' + md.utils.normalizeReference(label.slice(1).normalize('NFC')).normalize('NFC');

// The first line of a note starts after its colon, `indent` columns short of the lines below. Until the returned
// function is called, getLines() cuts that line as if those columns stood before it: none of them is a character of
// the source, where the label or a tab would be counted wrongly. A block inside that moves the line's start (a
// quote) is cut as usual.
function indentFirstLine(state: StateBlock, line: number, from: number, indent: number): () => void {
  const read = state.getLines;
  state.getLines = (begin, end, strip, keepLastLF) => {
    if (begin !== line || end <= begin || state.bMarks[line] !== from) {
      return read.call(state, begin, end, strip, keepLastLF);
    }
    const last = state.eMarks[line] + (line + 1 < end || keepLastLF ? 1 : 0);
    let pos = from;
    let column = indent;
    for (; pos < last && column < strip; pos++) {
      const c = state.src.charCodeAt(pos);
      if (c === 0x09) column += 4 - ((column + state.bsCount[line]) % 4);
      else if (c === 0x20 || pos - from < state.tShift[line]) column++; // a list marker counts as a space
      else break;
    }
    const first = ' '.repeat(Math.max(0, column - strip)) + state.src.slice(pos, last);
    return first + read.call(state, begin + 1, end, strip, keepLastLF);
  };
  return () => { state.getLines = read; };
}

// The ends of the lines that definitionRule shortened, to put back before the lines are parsed again. The change has
// to outlive the rule: a list around the note asks after it whether the note's last line was blank.
const shortened = new WeakMap<StateBlock, [line: number, end: number][]>();

/** Returns a function that puts back every line end that a parse started after this call has changed. */
export function keepLineEnds(state: StateBlock): () => void {
  let ends = shortened.get(state);
  if (!ends) shortened.set(state, (ends = []));
  const from = ends.length;
  return () => {
    for (const [line, end] of ends.splice(from).reverse()) state.eMarks[line] = end;
  };
}

/** The opening line match of a `[^label]: ...` footnote definition. */
export interface NoteDefMatch {
  /** Normalized key from `noteKey`, including its leading `^`. */
  label: string;
  /** Index of the closing `]` in `state.src`. */
  close: number;
  /** Index of the opening `[` in `state.src`. */
  start: number;
  /** End index of `startLine` (`state.eMarks[startLine]`). */
  max: number;
}

/**
 * Matches a footnote definition header `[^label]:` at `startLine`.
 * Returns the normalized label and line offsets, or `null` if the line does not start one.
 */
export function matchNoteDef(state: StateBlock, startLine: number): NoteDefMatch | null {
  if (state.sCount[startLine] - state.blkIndent >= 4) return null;
  const start = state.bMarks[startLine] + state.tShift[startLine];
  const max = state.eMarks[startLine];
  const close = noteLabelEnd(state.src, start, max);
  if (close < 0 || state.src[close + 1] !== ':') return null;
  // markdown-it drops whatever is nested past maxNesting, so a deeper definition stays text.
  if (state.level >= (state.md.options as { maxNesting: number }).maxNesting * 0.8) return null;
  const label = noteKey(state.md, state.src.slice(start + 1, close));
  return { label, close, start, max };
}

/**
 * Tokenizes a footnote definition body starting at `startLine` using Pandoc's 4-column continuation indent
 * and restores all block-state fields before returning.
 */
export function tokenizeNoteBody(state: StateBlock, startLine: number, endLine: number, def: NoteDefMatch): void {
  const { close, start, max } = def;
  const after = close + 2;
  const { blkIndent, listIndent, parentType, tight } = state;
  const bMark = state.bMarks[startLine];
  const tShift = state.tShift[startLine];
  const sCount = state.sCount[startLine];
  const bsCount = state.bsCount[startLine];
  // the column of the character after the colon, and of the content
  const tab = (at: number) => 4 - ((at + bsCount) % 4);
  let column = sCount;
  for (let i = start; i < after; i++) column += state.src.charCodeAt(i) === 0x09 ? tab(column) : 1;
  let pos = after;
  let offset = column;
  for (; pos < max; pos++) {
    const c = state.src.charCodeAt(pos);
    if (c === 0x09) offset += tab(offset);
    else if (c === 0x20) offset++;
    else break;
  }

  // The content starts after the colon, and the lines below belong to it when indented four columns. The first line
  // is moved to that indent, and bsCount with it, so that its tabs keep their width.
  const indent = blkIndent + 4;
  state.bMarks[startLine] = after;
  state.tShift[startLine] = pos - after;
  state.sCount[startLine] = indent + offset - column;
  state.bsCount[startLine] = (((column + bsCount - indent) % 4) + 4) % 4;
  state.blkIndent = indent;
  // a list around the note must not keep a list inside or after it from ending the note's paragraph
  state.listIndent = -1;
  (state as { parentType: string }).parentType = 'fwmd_note';
  const restoreLines = indentFirstLine(state, startLine, after, indent);

  state.md.block.tokenize(state, startLine, endLine);

  restoreLines();
  state.bsCount[startLine] = bsCount;
  state.bMarks[startLine] = bMark;
  state.tShift[startLine] = tShift;
  state.sCount[startLine] = sCount;
  state.blkIndent = blkIndent;
  state.listIndent = listIndent;
  state.parentType = parentType;
  state.tight = tight;
}

function definitionRule(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  const def = matchNoteDef(state, startLine);
  if (!def) return false;
  if (silent) return true;
  const env = state.env as NoteEnv;
  (env.fwmdNotes || (env.fwmdNotes = {}))[def.label] = true;

  const open = state.push('fwmd_note_open', 'div', 1);
  open.meta = { label: def.label };
  tokenizeNoteBody(state, startLine, endLine, def);
  open.map = [startLine, state.line];
  // Pandoc counts the blank lines that end a note as the note's own: they do not make a list around it loose.
  const last = state.line - 1;
  if (last > startLine && state.isEmpty(last)) {
    shortened.get(state)?.push([last, state.eMarks[last]]);
    state.eMarks[last] = state.bMarks[last] + state.tShift[last] + 1;
  }
  state.push('fwmd_note_close', 'div', -1);
  return true;
}

// The note that holds a paragraph, by the token list its text is parsed into. Within its own note a label is not
// defined, as in Pandoc: `[^a](u)` is then a link and `[^a]{.v}` a span.
const owners = new WeakMap<object, string>();

function noteOwners(state: StateCore): void {
  const inside: string[] = [];
  for (const t of state.tokens) {
    if (t.type === 'fwmd_note_open') inside.push((t.meta as { label: string }).label);
    else if (t.type === 'fwmd_note_close') inside.pop();
    else if (inside.length && t.type === 'inline' && t.children) owners.set(t.children, inside[inside.length - 1]);
  }
}

function referenceRule(state: StateInline, silent: boolean): boolean {
  const notes = (state.env as NoteEnv).fwmdNotes;
  if (!notes) return false;
  const bang = state.src.charCodeAt(state.pos) === 0x21; // `![^a]` is `!` and a note, not a picture
  const at = bang ? state.pos + 1 : state.pos;
  const close = noteLabelEnd(state.src, at, state.posMax);
  if (close < 0) return false;
  const label = noteKey(state.md, state.src.slice(at + 1, close));
  if (!Object.prototype.hasOwnProperty.call(notes, label) || owners.get(state.tokens) === label) return false;
  // markdown-it asks this way whether a link's text holds another link, which a note is not: one character, so
  // the `[` and the `]` are counted as a pair
  if (silent || bang) {
    if (!silent) state.pending += '!';
    state.pos++;
    return true;
  }
  state.push('fwmd_note_ref', '', 0).meta = { label, raw: state.src.slice(at, close + 1) } satisfies NoteRef;
  state.pos = close + 1;
  return true;
}

// In a note, a reference to another note shows nothing. One to the note itself is left only in a picture's text,
// which is parsed apart: it stays text.
function nestedReferences(state: StateCore): void {
  const inside: string[] = [];
  for (const t of state.tokens) {
    if (t.type === 'fwmd_note_open') inside.push((t.meta as { label: string }).label);
    else if (t.type === 'fwmd_note_close') inside.pop();
    else if (inside.length && t.type === 'inline' && t.children) resolve(t.children, inside[inside.length - 1]);
  }
}

function resolve(children: (Token & { at?: number; seg?: number[] })[], note: string): void {
  for (const c of children) {
    if (c.children) resolve(c.children, note); // a picture's text
    if (c.type !== 'fwmd_note_ref') continue;
    const meta = c.meta as NoteRef;
    if (meta.label !== note) meta.dropped = true;
    else {
      c.type = 'text';
      c.content = meta.raw;
      c.meta = null;
      if (c.at !== undefined) c.seg = [c.at, meta.raw.length, meta.raw.length]; // runs.ts: positions
    }
  }
}

// ---- where the renderer puts them ----------------------------------------------------------

// The stream without the definitions, and the content of each label: the first definition wins.
function separate(tokens: Token[], Token: TokenType): { main: Token[]; bodies: Map<string, Token[]> } {
  const main: Token[] = [];
  const bodies = new Map<string, Token[]>();
  const open: { label: string; body: Token[] }[] = [];
  let into = main;
  for (const t of tokens) {
    if (t.type === 'fwmd_note_open') {
      open.push({ label: (t.meta as { label: string }).label, body: [] });
      into = open[open.length - 1].body;
    } else if (t.type === 'fwmd_note_close') {
      const done = open.pop()!;
      if (!bodies.has(done.label)) bodies.set(done.label, done.body);
      into = open.length ? open[open.length - 1].body : main;
    } else {
      // two paragraphs of a tight list item that a note stood between: markdown-it would join their words
      const before = into[into.length - 1];
      if (t.hidden && t.type === 'paragraph_open' && before?.hidden && before.type === 'paragraph_close') {
        const gap = new Token('html_block', '', 0);
        gap.content = '\n';
        into.push(gap);
      }
      into.push(t);
    }
  }
  return { main, bodies };
}

function copy(Token: TokenType, t: Token, use: number): Token {
  const out = Object.assign(new Token(t.type, t.tag, t.nesting), t) as Token;
  if (t.attrs) out.attrs = t.attrs.map((a) => [a[0], a[1]]);
  out.meta = t.meta || t.type === 'inline' ? { ...(t.meta as object), copy: use } : null;
  if (t.children) out.children = t.children.map((c) => copy(Token, c, use));
  return out;
}

// The characters in the strings of a value: an attribute list, or what a token keeps in `meta`.
function lengthOf(value: unknown): number {
  if (typeof value === 'string') return value.length;
  if (!value || typeof value !== 'object') return 0;
  return Object.values(value).reduce((n: number, v) => n + lengthOf(v), 0);
}

// What a copy of a note can write: its text, and what a token holds beside it (a link's address and title, the
// attributes of a div, the info of a code block).
const sizeOf = (tokens: Token[]): number =>
  tokens.reduce((n, t) => n + 1 + t.content.length + t.info.length + lengthOf(t.attrs) + lengthOf(t.meta) +
    (t.children ? sizeOf(t.children) : 0), 0);

// The tokens of a paragraph that may be references, in order; `pictures` also looks in a picture's text.
function referencesOf(inline: Token, pictures: boolean): Token[] {
  const children = inline.children || [];
  if (!pictures) return children;
  return children.flatMap((c) => (c.type === 'image' && c.children ? referencesOf(c, true) : [c]));
}

/**
 * Gives each reference its number and a copy of its note, in document order, and returns the stream without the
 * definitions. Pandoc writes a note once per reference, so the output grows with references times note length;
 * past `limit` (the size of a long source, at least 100,000) a further reference to a note shares its first copy.
 */
export function takeNotes(
  tokens: Token[], Token: TokenType, limit: number, pictures = false,
): { main: Token[]; uses: NoteRef[] } {
  const { main, bodies } = separate(tokens, Token);
  const uses: NoteRef[] = [];
  const first = new Map<string, { n: number; size: number }>();
  let left = Math.max(100000, limit);
  let n = 0;
  for (const t of main) {
    for (const c of t.type === 'inline' ? referencesOf(t, pictures) : []) {
      if (c.type !== 'fwmd_note_ref') continue;
      const meta = c.meta as NoteRef;
      const body = bodies.get(meta.label);
      if (meta.dropped || !body) continue;
      const seen = first.get(meta.label);
      if (seen && seen.size > left) {
        meta.n = seen.n;
        continue;
      }
      const size = seen ? seen.size : sizeOf(body);
      if (seen) left -= size;
      else first.set(meta.label, { n: n + 1, size });
      meta.n = ++n;
      meta.body = body.map((b) => copy(Token, b, n));
      uses.push(meta);
    }
  }
  return { main, uses };
}

/** The footnote section for the end of the document, as Pandoc writes it. */
export function noteSection(uses: NoteRef[], Token: TokenType): Token[] {
  if (!uses.length) return [];
  const block = (type: string, n?: number): Token => {
    const t = new Token(type, '', 0);
    t.block = true;
    if (n) t.meta = { n };
    return t;
  };
  const out = [block('fwmd_notes_open')];
  for (const { n, body } of uses) {
    out.push(block('fwmd_note_item_open', n));
    for (const t of body!) out.push(t);
    // the way back goes at the end of the last paragraph, else after the last block; Pandoc wraps a paragraph
    // that has attributes, which then counts as another block
    const end = body![body!.length - 1];
    const paragraph = end?.type === 'paragraph_close' && !body![body!.length - 3].attrs?.length;
    if (paragraph) body![body!.length - 2].children!.push(block('fwmd_note_back', n));
    else if (end) out.push(block('fwmd_note_back', n));
    out.push(block('fwmd_note_item_close'));
  }
  out.push(block('fwmd_notes_close'));
  return out;
}

/**
 * The stream as Pandoc's filter walks it, for check(): each note where it is referenced, between
 * `fwmd_note_use_open` and `fwmd_note_use_close`, and none that no reference uses.
 */
export function inlineNotes(tokens: Token[], Token: TokenType, limit: number): Token[] {
  // Pandoc's filter also reads the notes referenced in a picture's text, which its writer does not show
  const { main } = takeNotes(tokens, Token, limit, true);
  const out: Token[] = [];
  for (const t of main) {
    out.push(t);
    for (const c of t.type === 'inline' ? referencesOf(t, true) : []) {
      const body = c.type === 'fwmd_note_ref' ? (c.meta as NoteRef).body : undefined;
      if (!body) continue;
      const open = new Token('fwmd_note_use_open', '', 0);
      open.meta = { label: (c.meta as NoteRef).label };
      out.push(open);
      // deeper than any block of the document, so no search for a div's end or members takes them
      for (const b of body) {
        b.level += 1000;
        out.push(b);
      }
      out.push(new Token('fwmd_note_use_close', '', 0));
    }
  }
  return out;
}

export function noteSyntax(md: MarkdownIt): void {
  md.block.ruler.before('table', 'fwmd_note_def', definitionRule, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
  md.inline.ruler.before('link', 'fwmd_note_ref', referenceRule);
  md.core.ruler.before('inline', 'fwmd_note_owners', noteOwners);
  try {
    md.core.ruler.after('fwmd_attrs', 'fwmd_nested_notes', nestedReferences);
  } catch {
    md.core.ruler.after('inline', 'fwmd_nested_notes', nestedReferences); // without fwmdSyntax: the text reader
  }
  const rules = md.renderer.rules;
  rules.fwmd_note_open = rules.fwmd_note_close = () => '';
  rules.fwmd_note_ref = (tokens, i) => {
    const { n, body, dropped } = tokens[i].meta as NoteRef;
    if (dropped || !n) return '';
    const id = body ? ` id="fnref${n}"` : '';
    return `<a href="#fn${n}" class="footnote-ref"${id} role="doc-noteref"><sup>${n}</sup></a>`;
  };
  rules.fwmd_notes_open = () =>
    '<section id="footnotes" class="footnotes footnotes-end-of-document" role="doc-endnotes">\n<hr>\n<ol>\n';
  rules.fwmd_notes_close = () => '</ol>\n</section>\n';
  rules.fwmd_note_item_open = (tokens, i) => `<li id="fn${tokens[i].meta.n}">\n`;
  rules.fwmd_note_item_close = () => '</li>\n';
  rules.fwmd_note_back = (tokens, i) =>
    `<a href="#fnref${tokens[i].meta.n}" class="footnote-back" role="doc-backlink">↩︎</a>`;
}
