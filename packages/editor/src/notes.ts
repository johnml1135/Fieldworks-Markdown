// Footnotes, which the editor keeps as written and does not edit: a `[^label]` reference and a `[^label]: ...`
// definition each come out as one token that holds its source. The label rule is that of markdown-it-fwmd's
// footnote reader (spec R-L0-5): a label holds no line break and no unescaped bracket, and not only spaces.
import type MarkdownIt from 'markdown-it';

// not MarkdownIt.StateBlock: that namespace does not exist in the ESM types
type StateBlock = Parameters<Parameters<MarkdownIt['block']['ruler']['push']>[1]>[0];
type StateInline = Parameters<Parameters<MarkdownIt['inline']['ruler']['push']>[1]>[0];

/** The index of the `]` of a `[^label]` at `src[at]`, or -1. */
function labelEnd(src: string, at: number, max: number): number {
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

// Defined labels are kept with the link reference definitions, so that a piece of a document can be read with
// them. A link label cannot hold a line break, so these never answer to a link. `label` is without its `^`. Labels
// are matched as markdown-it-fwmd matches them (normalizeLabel of its runs), composed and decomposed letters alike.
export const keyOf = (md: MarkdownIt, label: string): string =>
  '\n^' + md.utils.normalizeReference(label.normalize('NFC')).normalize('NFC');

function definitionRule(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  if (state.sCount[startLine] - state.blkIndent >= 4) return false;
  const start = state.bMarks[startLine] + state.tShift[startLine];
  const max = state.eMarks[startLine];
  const close = labelEnd(state.src, start, max);
  if (close < 0 || state.src[close + 1] !== ':') return false;
  if (state.level >= (state.md.options as { maxNesting: number }).maxNesting * 0.8) return false;
  if (silent) return true;
  const env = state.env as { references?: Record<string, unknown> };
  (env.references ||= {})[keyOf(state.md, state.src.slice(start + 2, close))] = true;

  // Where the note ends: its content is read with the first line, and the ones below, indented four columns, and
  // what it reads is thrown away.
  let pos = close + 2;
  const column = state.sCount[startLine] + pos - start;
  let offset = column;
  for (; pos < max; pos++) {
    const c = state.src.charCodeAt(pos);
    if (c === 0x09) offset += 4 - ((offset + state.bsCount[startLine]) % 4);
    else if (c === 0x20) offset++;
    else break;
  }
  const { blkIndent, parentType, tight } = state;
  const bMark = state.bMarks[startLine];
  const tShift = state.tShift[startLine];
  const sCount = state.sCount[startLine];
  const count = state.tokens.length;
  const indent = blkIndent + 4;
  const from = Math.max(bMark, close + 2 - indent);
  state.bMarks[startLine] = from;
  state.tShift[startLine] = pos - from;
  state.sCount[startLine] = indent + offset - column;
  state.blkIndent = indent;
  (state as { parentType: string }).parentType = 'fwmd_note';
  state.md.block.tokenize(state, startLine, endLine);
  state.bMarks[startLine] = bMark;
  state.tShift[startLine] = tShift;
  state.sCount[startLine] = sCount;
  state.blkIndent = blkIndent;
  state.parentType = parentType;
  state.tight = tight;
  state.tokens.length = count;

  let end = state.line;
  while (end > startLine + 1 && state.isEmpty(end - 1)) end--;
  const token = state.push('fwmd_note_def', '', 0);
  token.block = true;
  token.map = [startLine, end];
  token.content = state.getLines(startLine, end, blkIndent, false).trimEnd();
  return true;
}

function referenceRule(state: StateInline, silent: boolean): boolean {
  const bang = state.src.charCodeAt(state.pos) === 0x21; // `![^a]` is `!` and a note, not a picture
  const at = bang ? state.pos + 1 : state.pos;
  const close = labelEnd(state.src, at, state.posMax);
  if (close < 0) return false;
  // With no definition it is text (R-L0-7), or the link or span that follows, and stays text to be edited.
  const references = (state.env as { references?: Record<string, unknown> }).references;
  if (!references?.[keyOf(state.md, state.src.slice(at + 2, close))]) return false;
  if (silent || bang) {
    if (!silent) state.pending += '!';
    state.pos++;
    return true;
  }
  // Attributes on a reference are part of it (R-L1-26).
  const attrs = /^\{(?:"(?:\\.|[^"\\\n])*"|[^{}"\n])*\}/.exec(state.src.slice(close + 1, state.posMax))?.[0] ?? '';
  state.push('fwmd_note_ref', '', 0).content = state.src.slice(at, close + 1) + attrs;
  state.pos = close + 1 + attrs.length;
  return true;
}

export function keepNotes(md: MarkdownIt): void {
  md.block.ruler.before('table', 'fwmd_note_def', definitionRule, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
  md.inline.ruler.before('link', 'fwmd_note_ref', referenceRule);
}
