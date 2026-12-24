import { decodeHTMLStrict } from 'entities';
import MarkdownIt from 'markdown-it';
import type { Mark, Node as PmNode } from 'prosemirror-model';
import { type LineChar, LineIndex, upperBound } from './lines.js';

export interface OffsetRun {
  pmRelFrom: number;
  pmRelTo: number;
  mdRelFrom: number;
  mdRelTo: number;
  /** The source is one unit: no position inside it stands for a position in the text. */
  atom?: boolean;
}

export interface SourceMapBlock {
  node: PmNode;
  pmFrom: number;
  pmTo: number;
  mdNormFrom: number;
  mdNormTo: number;
  raw: string;
}

const runsCache = new WeakMap<PmNode, { raw: string; runs: OffsetRun[] }>();

const { fromCodePoint, isValidEntityCode } = new MarkdownIt().utils;
/** The character references markdown-it reads: a name from the HTML table, or a number. */
const ENTITY_RE = /&(?:#([xX][0-9a-fA-F]{1,6}|[0-9]{1,7})|[a-zA-Z][a-zA-Z0-9]{1,31});/y;

function decodeEntityAt(raw: string, pos: number): { decoded: string; length: number } | null {
  ENTITY_RE.lastIndex = pos;
  const m = ENTITY_RE.exec(raw);
  if (!m) return null;
  const [entity, number] = m;
  if (number === undefined) {
    const decoded = decodeHTMLStrict(entity);
    return decoded === entity ? null : { decoded, length: entity.length };
  }
  const code = /^x/i.test(number) ? parseInt(number.slice(1), 16) : parseInt(number, 10);
  return { decoded: isValidEntityCode(code) ? fromCodePoint(code) : '\uFFFD', length: entity.length };
}

/** A line ending inside a block, with the quote markers and indentation that start the next line. */
const LINE_END_RE = /\n(?:[ \t]*>)*[ \t]*/y;

function lineEndAt(raw: string, pos: number): string | null {
  LINE_END_RE.lastIndex = pos;
  return LINE_END_RE.exec(raw)?.[0] ?? null;
}

const ESCAPABLE = /^[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;

function columnWidth(prefix: string): number {
  let col = 0;
  for (const ch of prefix) col += ch === '\t' ? 4 - (col % 4) : 1;
  return col;
}

class BlockAligner {
  private mdPos = 0;
  readonly runs: OffsetRun[] = [];
  private activeMarks: readonly Mark[] = [];
  private textAhead = '';

  constructor(private readonly raw: string) {}

  alignBlock(node: PmNode, pmBase: number): void {
    const type = node.type.name;

    if (type === 'front_matter' || type === 'gloss_block' || type === 'horizontal_rule' || type === 'raw_html_block' || type === 'attr_line') {
      if (pmBase === 0) {
        this.runs.push({
          pmRelFrom: 0,
          pmRelTo: node.nodeSize,
          mdRelFrom: 0,
          mdRelTo: this.raw.length,
          atom: true,
        });
        return;
      }
      const startMd = this.mdPos;
      if (type === 'gloss_block') {
        const fence = String(node.attrs.fence || '```');
        const fenceCh = fence[0] || '`';
        const openNl = this.raw.indexOf('\n', this.mdPos);
        if (openNl >= 0) {
          this.mdPos = openNl + 1;
          while (this.mdPos < this.raw.length) {
            const lineStart = this.mdPos;
            const nl = this.raw.indexOf('\n', lineStart);
            const lineEnd = nl >= 0 ? nl : this.raw.length;
            const lineText = this.raw.slice(lineStart, lineEnd).replace(/^[ \t>]+/, '');
            this.mdPos = nl >= 0 ? nl + 1 : this.raw.length;
            if (lineText.startsWith(fence) && new RegExp(`^\\${fenceCh}{${fence.length},}\\s*$`).test(lineText)) {
              break;
            }
          }
        } else {
          this.mdPos = this.raw.length;
        }
      } else {
        const nl = this.raw.indexOf('\n', this.mdPos);
        this.mdPos = nl >= 0 ? nl + 1 : this.raw.length;
      }
      this.runs.push({
        pmRelFrom: pmBase,
        pmRelTo: pmBase + node.nodeSize,
        mdRelFrom: startMd,
        mdRelTo: Math.max(startMd, this.mdPos),
        atom: true,
      });
      return;
    }

    if (type === 'code_block') {
      this.alignCodeBlock(node, pmBase);
      return;
    }

    // A footnote definition is its source, line for line, behind the prefixes of its containers.
    if (type === 'note_def') {
      this.alignLines(node.textContent, pmBase + 1, true);
      return;
    }

    if (type === 'paragraph') {
      this.skipLineContinuationWs();
      this.alignInlineChildren(node, pmBase + 1);
      this.flushMarks(this.raw.length);
      // The block's own attributes, before whatever follows it.
      this.skipAttrBlock();
      return;
    }

    if (type === 'heading') {
      this.skipHorizontalWs();
      while (this.mdPos < this.raw.length && this.raw[this.mdPos] === '#') this.mdPos++;
      this.skipHorizontalWs();
      this.alignInlineChildren(node, pmBase + 1);
      this.flushMarks(this.raw.length);
      return;
    }

    if (type === 'fenced_div') {
      const nl = this.raw.indexOf('\n', this.mdPos);
      if (nl >= 0) this.mdPos = nl + 1;
      let pmChild = pmBase + 1;
      for (let i = 0; i < node.childCount; i++) {
        this.skipBlankAndQuoteLines();
        const child = node.child(i);
        this.alignBlock(child, pmChild);
        pmChild += child.nodeSize;
      }
      return;
    }

    if (type === 'blockquote') {
      let pmChild = pmBase + 1;
      for (let i = 0; i < node.childCount; i++) {
        this.skipBlankAndQuoteLines();
        const child = node.child(i);
        this.alignBlock(child, pmChild);
        pmChild += child.nodeSize;
      }
      return;
    }

    if (type === 'bullet_list' || type === 'ordered_list') {
      let pmChild = pmBase + 1;
      for (let i = 0; i < node.childCount; i++) {
        this.skipBlankAndQuoteLines();
        const child = node.child(i);
        this.alignBlock(child, pmChild);
        pmChild += child.nodeSize;
      }
      return;
    }

    if (type === 'list_item') {
      this.skipHorizontalWs();
      const m = /^(?:[-*+]|\d+[.)])[ \t]+/.exec(this.raw.slice(this.mdPos));
      if (m) this.mdPos += m[0].length;
      let pmChild = pmBase + 1;
      for (let i = 0; i < node.childCount; i++) {
        if (i > 0) this.skipBlankAndQuoteLines();
        const child = node.child(i);
        this.alignBlock(child, pmChild);
        pmChild += child.nodeSize;
      }
      return;
    }

    if (type === 'table') {
      let pmRow = pmBase + 1;
      for (let r = 0; r < node.childCount; r++) {
        const row = node.child(r);
        this.skipBlankAndQuoteLines();
        this.skipHorizontalWs();
        if (this.raw[this.mdPos] === '|') this.mdPos++;
        let pmCell = pmRow + 1;
        for (let c = 0; c < row.childCount; c++) {
          const cell = row.child(c);
          this.skipHorizontalWs();
          // cell has block+ (paragraph)
          const para = cell.firstChild;
          if (para) {
            this.alignInlineChildren(para, pmCell + 2);
            this.flushMarks(this.mdPos);
          }
          this.skipHorizontalWs();
          this.skipAttrBlock();
          this.skipHorizontalWs();
          if (this.raw[this.mdPos] === '|') this.mdPos++;
          pmCell += cell.nodeSize;
        }
        // After header row (row 0), skip delimiter row `|---|---|`
        const nl = this.raw.indexOf('\n', this.mdPos);
        if (nl >= 0) this.mdPos = nl + 1;
        if (r === 0) {
          const sepNl = this.raw.indexOf('\n', this.mdPos);
          if (sepNl >= 0) this.mdPos = sepNl + 1;
        }
        pmRow += row.nodeSize;
      }
    }
  }

  private alignCodeBlock(node: PmNode, pmBase: number): void {
    const fence = String(node.attrs.fence);
    let quoteDepth = 0;
    let minIndent = 0;
    // The body starts below the opening fence, which only container prefixes and blank lines come before.
    if (fence) {
      const fencePos = Math.max(this.mdPos, this.raw.indexOf(fence, this.mdPos));
      const openStart = fencePos > 0 ? this.raw.lastIndexOf('\n', fencePos - 1) + 1 : 0;
      const openPrefix = this.raw.slice(openStart, fencePos);
      quoteDepth = (openPrefix.match(/>/g) ?? []).length;
      if (quoteDepth === 0) {
        const list = /^((?:[ \t]*(?:[-*+]|\d+[.)])[ \t]+)+)/.exec(openPrefix);
        if (list) minIndent = columnWidth(list[1]);
      }
      this.skipLine(fencePos);
    }
    if (node.textContent) this.alignLines(node.textContent, pmBase + 1, false);
    if (!fence) return;
    // The closing fence, if there is one: it must stay at the opening quote depth (and list indent),
    // and may follow one blank line only when ProseMirror stripped the lone newline of an empty block.
    const prefix = quoteDepth > 0 ? `(?:[ \\t]*>){${quoteDepth}}([ \\t]*)` : '([ \\t]*)';
    const blank = node.textContent ? '' : quoteDepth > 0 ? `(?:(?:[ \\t]*>){${quoteDepth}}[ \\t]*\\n)?` : '(?:[ \\t]*\\n)?';
    const closer = new RegExp(`${blank}${prefix}${fence[0]}{${fence.length},}[ \\t]*(?=\\n|$)`, 'y');
    closer.lastIndex = this.mdPos;
    const m = closer.exec(this.raw);
    if (m && (quoteDepth > 0 || columnWidth(m[1]) >= minIndent)) this.skipLine(closer.lastIndex);
  }

  private skipLine(from: number): void {
    const nl = this.raw.indexOf('\n', from);
    this.mdPos = nl >= 0 ? nl + 1 : this.raw.length;
  }

  /**
   * Text that keeps the lines of its source from the line at `mdPos` on, each without the prefixes of its containers: the
   * end of the source line, except that what is left of a tab used in part by a prefix reads as spaces, which all stand
   * for that tab. `trimmed`: the text's last line has no trailing white space.
   */
  private alignLines(text: string, pmBase: number, trimmed: boolean): void {
    let lineStart = this.raw.lastIndexOf('\n', this.mdPos - 1) + 1;
    let pm = pmBase;
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const last = i === lines.length - 1;
      this.skipLine(lineStart);
      const nl = this.raw.indexOf('\n', lineStart);
      let source = this.raw.slice(lineStart, nl >= 0 ? nl : this.raw.length).replace(/\0/g, '\uFFFD');
      if (trimmed && last) source = source.trimEnd();
      // The fewest leading spaces that the source does not hold itself.
      let spaces = 0;
      while (!source.endsWith(line.slice(spaces)) && line[spaces] === ' ') spaces++;
      const rest = line.length - spaces;
      const from = lineStart + source.length - rest;
      // A line that is not found gets no run.
      if (source.endsWith(line.slice(spaces)) && (spaces === 0 || this.raw[from - 1] === '\t')) {
        if (spaces > 0) {
          this.runs.push({ pmRelFrom: pm, pmRelTo: pm + spaces, mdRelFrom: from - 1, mdRelTo: from, atom: true });
        }
        const ending = !last && nl >= 0 ? 1 : 0;
        if (rest + ending > 0) {
          this.runs.push({ pmRelFrom: pm + spaces, pmRelTo: pm + line.length + ending, mdRelFrom: from, mdRelTo: from + rest + ending });
        }
      }
      pm += line.length + 1;
      lineStart = this.mdPos;
    }
  }

  private alignInlineChildren(container: PmNode, pmStart: number): void {
    let pmPos = pmStart;
    for (let i = 0; i < container.childCount; i++) {
      const child = container.child(i);
      this.textAhead = child.text ?? '';
      this.transitionMarks(child.marks);

      if (child.isText && child.text) {
        const inCode = child.marks.some((m) => m.type.name === 'code');
        this.alignText(child.text, pmPos, inCode);
      } else if (child.type.name === 'hard_break') {
        const startMd = this.mdPos;
        const m = /^(?:\\|[ \t]{2,})\n(?:[ \t]*>[ \t]?)*[ \t]*/.exec(this.raw.slice(this.mdPos));
        if (m) this.mdPos += m[0].length;
        this.runs.push({
          pmRelFrom: pmPos,
          pmRelTo: pmPos + 1,
          mdRelFrom: startMd,
          mdRelTo: this.mdPos,
        });
      } else if (child.type.name === 'attr_space') {
        const startMd = this.mdPos;
        const braces = String(child.attrs.raw).trimStart();
        const found = this.raw.indexOf(braces, this.mdPos);
        if (found >= 0) this.mdPos = found + braces.length;
        this.runs.push({ pmRelFrom: pmPos, pmRelTo: pmPos + 1, mdRelFrom: startMd, mdRelTo: this.mdPos });
      } else if (child.type.name === 'image') {
        const startMd = this.mdPos;
        // Braces after the picture's attributes may be text that the parser kept.
        this.textAhead = container.maybeChild(i + 1)?.text ?? '';
        if (this.raw.startsWith('![', this.mdPos)) {
          this.mdPos += 2;
          let depth = 1;
          while (this.mdPos < this.raw.length && depth > 0) {
            if (this.raw[this.mdPos] === '\\') this.mdPos += 2;
            else if (this.raw[this.mdPos] === '[') {
              depth++;
              this.mdPos++;
            } else if (this.raw[this.mdPos] === ']') {
              depth--;
              this.mdPos++;
            } else this.mdPos++;
          }
          this.skipLinkTail();
        }
        this.runs.push({
          pmRelFrom: pmPos,
          pmRelTo: pmPos + 1,
          mdRelFrom: startMd,
          mdRelTo: this.mdPos,
        });
      } else if (child.type.name === 'raw_html_inline' || child.type.name === 'note_ref') {
        const startMd = this.mdPos;
        const rawHtml = String(child.attrs.raw || '');
        // A tag over two lines has the next line's quote markers inside it in the source.
        const pattern = rawHtml.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\n/g, '\\n(?:[ \\t]*>)*[ \\t]*');
        const found = new RegExp(pattern, 'y');
        found.lastIndex = this.mdPos;
        this.mdPos += found.exec(this.raw)?.[0].length ?? 0;
        this.runs.push({
          pmRelFrom: pmPos,
          pmRelTo: pmPos + 1,
          mdRelFrom: startMd,
          mdRelTo: this.mdPos,
        });
      }

      pmPos += child.nodeSize;
    }
    this.textAhead = '';
  }

  private flushMarks(limit: number): void {
    this.transitionMarks([], limit);
  }

  private transitionMarks(nextMarks: readonly Mark[], _limit?: number): void {
    const prev = this.activeMarks;
    let common = 0;
    while (common < prev.length && common < nextMarks.length && prev[common].eq(nextMarks[common])) common++;
    // Past the common start, a mark both have stays open unless the source closes it here. The set's order is not the order of
    // nesting: a span inside a link sorts before the link.
    const kept = prev.filter((m, i) => i < common || (m.isInSet(nextMarks) && !this.closesHere(m)));

    // Close the marks that end here, innermost first: take whichever one's syntax comes next.
    const closing = prev.filter((m) => !kept.includes(m));
    while (closing.length > 0) {
      let i = closing.length - 1;
      while (i >= 0 && !this.closesHere(closing[i])) i--;
      const [mark] = closing.splice(i < 0 ? closing.length - 1 : i, 1);
      this.skipClosingMark(mark);
    }

    const opening = nextMarks.filter((m) => !kept.some((k) => k.eq(m)));
    if (opening.length > 0) {
      this.skipOpeningMarks(opening);
    }

    this.activeMarks = [...kept, ...opening];
  }

  private closesHere(mark: Mark): boolean {
    const at = (s: string) => this.raw.startsWith(s, this.mdPos);
    switch (mark.type.name) {
      // A span ends in `]{`, and a link's text in `]` followed by anything else, so that a span inside a
      // link is closed before the link.
      case 'link':
        return (at(']') && !at(']{')) || at('>');
      case 'ws':
        return at(']{') || at('>');
      case 'strong':
        return at('**') || at('__');
      case 'em':
        return at('*') || at('_');
      case 'strike':
        return at('~~');
      default:
        return this.codeClosing() !== null;
    }
  }

  /** The end of a code span here: the backticks, after the padding space or line ending if any. */
  private codeClosing(): string | null {
    const re = /(?: |\n(?:[ \t]*>)*[ \t]*)?`+/y;
    re.lastIndex = this.mdPos;
    return re.exec(this.raw)?.[0] ?? null;
  }

  /** The backticks, and the padding markdown-it strips when the code has it at both ends. */
  private skipCodeOpening(): void {
    const ticks = /`*/y;
    ticks.lastIndex = this.mdPos;
    const fence = ticks.exec(this.raw)![0];
    this.mdPos += fence.length;
    const padding = this.raw[this.mdPos] === ' ' ? ' ' : lineEndAt(this.raw, this.mdPos);
    if (padding === null) return;
    const closer = new RegExp(`(?<!\`)${fence}(?!\`)`, 'g');
    closer.lastIndex = this.mdPos + padding.length;
    const close = closer.exec(this.raw);
    if (!close) return;
    const body = this.raw.slice(this.mdPos + padding.length, close.index);
    // Padded at the end too, and not all spaces.
    if (!/(?: |\n(?:[ \t]*>)*[ \t]*)$/.test(body) || !/[^ \n>]/.test(body)) return;
    // After a line ending, indentation the text keeps is not padding.
    const indent = padding === ' ' ? 0 : /[ \t]*$/.exec(padding)![0].length;
    this.mdPos += padding.length - Math.min(indent, /^ */.exec(this.textAhead)![0].length);
  }

  private skipClosingMark(mark: Mark): void {
    const name = mark.type.name;
    if (name === 'link') {
      if (this.raw[this.mdPos] === '>') {
        this.mdPos++;
        this.skipAttrBlock();
      } else if (this.raw[this.mdPos] === ']') {
        this.mdPos++;
        this.skipLinkTail();
      }
      return;
    }
    if (name === 'ws') {
      if (this.raw[this.mdPos] === ']') {
        this.mdPos++;
        this.skipAttrBlock();
      } else if (this.raw[this.mdPos] === '{') {
        this.skipAttrBlock();
      }
      return;
    }
    if (name === 'code') {
      this.mdPos += this.codeClosing()?.length ?? 0;
      this.skipAttrBlock();
      return;
    }
    if (name === 'strike') {
      if (this.raw.startsWith('~~', this.mdPos)) this.mdPos += 2;
      this.skipAttrBlock();
      return;
    }
    if (name === 'strong') {
      if (this.raw.startsWith('**', this.mdPos) || this.raw.startsWith('__', this.mdPos)) {
        this.mdPos += 2;
      }
      this.skipAttrBlock();
      return;
    }
    if (name === 'em') {
      if (this.raw[this.mdPos] === '*' || this.raw[this.mdPos] === '_') {
        this.mdPos++;
      }
      this.skipAttrBlock();
    }
  }

  private skipOpeningMarks(marks: readonly Mark[]): void {
    const remaining = marks.map((m) => m.type.name);
    let progressed = true;
    while (remaining.length > 0 && progressed) {
      progressed = false;
      const ch = this.raw[this.mdPos];
      if (!ch) break;

      if ((ch === '*' || ch === '_') && this.raw[this.mdPos + 1] === ch) {
        const idx = remaining.indexOf('strong');
        if (idx >= 0) {
          this.mdPos += 2;
          remaining.splice(idx, 1);
          progressed = true;
          continue;
        }
      }
      if (ch === '*' || ch === '_') {
        const idx = remaining.indexOf('em');
        if (idx >= 0) {
          this.mdPos += 1;
          remaining.splice(idx, 1);
          progressed = true;
          continue;
        }
      }
      if (ch === '~' && this.raw[this.mdPos + 1] === '~') {
        const idx = remaining.indexOf('strike');
        if (idx >= 0) {
          this.mdPos += 2;
          remaining.splice(idx, 1);
          progressed = true;
          continue;
        }
      }
      if (ch === '[') {
        const wsIdx = remaining.indexOf('ws');
        const linkIdx = remaining.indexOf('link');
        const pick = wsIdx >= 0 && (linkIdx < 0 || wsIdx <= linkIdx) ? wsIdx : linkIdx;
        if (pick >= 0) {
          this.mdPos += 1;
          remaining.splice(pick, 1);
          progressed = true;
          continue;
        }
      }
      if (ch === '<') {
        const idx = remaining.indexOf('link');
        if (idx >= 0) {
          this.mdPos += 1;
          remaining.splice(idx, 1);
          progressed = true;
          continue;
        }
      }
      if (ch === '`') {
        const idx = remaining.indexOf('code');
        if (idx >= 0) {
          this.skipCodeOpening();
          remaining.splice(idx, 1);
          progressed = true;
        }
      }
    }
  }

  private skipLinkTail(): void {
    const ch = this.raw[this.mdPos];
    if (ch === '(') {
      let depth = 0;
      while (this.mdPos < this.raw.length) {
        const c = this.raw[this.mdPos++];
        if (c === '\\') {
          if (this.mdPos < this.raw.length) this.mdPos++;
        } else if (c === '(') depth++;
        else if (c === ')' && --depth === 0) break;
      }
    } else if (ch === '[') {
      this.mdPos++;
      while (this.mdPos < this.raw.length) {
        const c = this.raw[this.mdPos++];
        if (c === '\\') {
          if (this.mdPos < this.raw.length) this.mdPos++;
        } else if (c === ']') break;
      }
    }
    this.skipAttrBlock();
  }

  private skipAttrBlock(): void {
    // A quoted value may hold a `}`. A line can carry a second block, for its paragraph.
    const block = /\{(?:"(?:\\.|[^"\\\n])*"|[^}"\n])*\}/y;
    for (;;) {
      block.lastIndex = this.mdPos;
      const m = block.exec(this.raw);
      // Braces the parser left as text are not an attribute block.
      if (!m || this.textAhead.startsWith(m[0])) return;
      this.mdPos += m[0].length;
    }
  }

  private alignText(text: string, pmBase: number, inCode = false): void {
    let runPmStart = -1;
    let runMdStart = -1;
    let i = 0;

    const flush = () => {
      if (runPmStart >= 0) {
        this.runs.push({
          pmRelFrom: pmBase + runPmStart,
          pmRelTo: pmBase + i,
          mdRelFrom: runMdStart,
          mdRelTo: this.mdPos,
        });
        runPmStart = -1;
        runMdStart = -1;
      }
    };

    while (i < text.length && this.mdPos < this.raw.length) {
      const tc = text[i];
      const mc = this.raw[this.mdPos];

      if (!inCode && mc === '&') {
        const ent = decodeEntityAt(this.raw, this.mdPos);
        if (ent && text.startsWith(ent.decoded, i)) {
          flush();
          this.runs.push({
            pmRelFrom: pmBase + i,
            pmRelTo: pmBase + i + ent.decoded.length,
            mdRelFrom: this.mdPos,
            mdRelTo: this.mdPos + ent.length,
            atom: true,
          });
          this.mdPos += ent.length;
          i += ent.decoded.length;
          continue;
        }
      }

      // Before the plain match: `\\` writes one backslash with two.
      if (
        !inCode &&
        mc === '\\' &&
        this.mdPos + 1 < this.raw.length &&
        this.raw[this.mdPos + 1] === tc &&
        ESCAPABLE.test(tc)
      ) {
        flush();
        this.runs.push({
          pmRelFrom: pmBase + i,
          pmRelTo: pmBase + i + 1,
          mdRelFrom: this.mdPos,
          mdRelTo: this.mdPos + 2,
        });
        this.mdPos += 2;
        i++;
        continue;
      }

      if (tc === mc) {
        if (runPmStart < 0) {
          runPmStart = i;
          runMdStart = this.mdPos;
        }
        i++;
        this.mdPos++;
        continue;
      }

      // In code a line ending reads as a space; what indents the next line beyond its container stays.
      if (inCode && tc === ' ' && mc === '\n') {
        flush();
        const end = lineEndAt(this.raw, this.mdPos)!;
        const indent = /[ \t]*$/.exec(end)![0].length;
        let spaces = 0;
        while (text[i + 1 + spaces] === ' ') spaces++;
        const length = end.length - Math.min(indent, spaces);
        this.runs.push({ pmRelFrom: pmBase + i, pmRelTo: pmBase + i + 1, mdRelFrom: this.mdPos, mdRelTo: this.mdPos + length });
        this.mdPos += length;
        i++;
        continue;
      }

      // A table cell writes a `|` in code as `\|`.
      if (inCode && tc === '|' && this.raw.startsWith('\\|', this.mdPos)) {
        flush();
        this.runs.push({ pmRelFrom: pmBase + i, pmRelTo: pmBase + i + 1, mdRelFrom: this.mdPos, mdRelTo: this.mdPos + 2, atom: true });
        this.mdPos += 2;
        i++;
        continue;
      }

      if (!inCode && tc === ' ' && mc !== ' ') {
        flush();
        // The line's own attribute block, if it has one, comes before the line ending.
        this.mdPos += /^(?:\{[^}\n]*\}(?=[ \t]*\n))?/.exec(this.raw.slice(this.mdPos))![0].length;
        const sb = /^[ \t]*\n(?:[ \t]*>[ \t]?)*[ \t]*/.exec(this.raw.slice(this.mdPos));
        if (sb) {
          flush();
          const startMd = this.mdPos;
          this.mdPos += sb[0].length;
          this.runs.push({
            pmRelFrom: pmBase + i,
            pmRelTo: pmBase + i + 1,
            mdRelFrom: startMd,
            mdRelTo: this.mdPos,
          });
          i++;
          continue;
        }
      }

      // Fallback bounded lookahead to resync if minor syntax shifted
      flush();
      const look = this.raw.indexOf(tc, this.mdPos + 1);
      if (look > this.mdPos && look - this.mdPos <= 64) {
        this.mdPos = look;
      } else {
        i++;
      }
    }

    flush();
  }

  private skipHorizontalWs(): void {
    while (this.mdPos < this.raw.length && (this.raw[this.mdPos] === ' ' || this.raw[this.mdPos] === '\t')) {
      this.mdPos++;
    }
  }

  private skipLineContinuationWs(): void {
    while (this.mdPos < this.raw.length) {
      const c = this.raw[this.mdPos];
      if (c === ' ' || c === '\t' || c === '>') {
        this.mdPos++;
      } else {
        break;
      }
    }
  }

  private skipBlankAndQuoteLines(): void {
    while (this.mdPos < this.raw.length) {
      const c = this.raw[this.mdPos];
      if (c === ' ' || c === '\t' || c === '\n' || c === '>') {
        this.mdPos++;
      } else {
        break;
      }
    }
  }
}

export function getBlockRuns(node: PmNode, raw: string): OffsetRun[] {
  const cached = runsCache.get(node);
  if (cached && cached.raw === raw) return cached.runs;
  const aligner = new BlockAligner(raw);
  aligner.alignBlock(node, 0);
  runsCache.set(node, { raw, runs: aligner.runs });
  return aligner.runs;
}

export class SourceMap {
  private readonly pmStarts: number[];
  private readonly mdNormStarts: number[];

  constructor(
    readonly blocks: readonly SourceMapBlock[],
    readonly lineIndex: LineIndex,
  ) {
    this.pmStarts = blocks.map((b) => b.pmFrom);
    this.mdNormStarts = blocks.map((b) => b.mdNormFrom);
  }

  pmToMd(pmPos: number, assoc: 1 | -1 = 1): number {
    if (this.blocks.length === 0) return this.lineIndex.normToOrig(0);
    const clampedPm = Math.max(0, pmPos);
    const idx = upperBound(this.pmStarts, clampedPm);
    const block = this.blocks[idx];
    const pmRel = clampedPm - block.pmFrom;

    if (pmRel <= 0) return this.lineIndex.normToOrig(block.mdNormFrom);
    if (pmRel >= block.node.nodeSize) return this.lineIndex.normToOrig(block.mdNormTo);

    const runs = getBlockRuns(block.node, block.raw);
    if (runs.length === 0) {
      return this.lineIndex.normToOrig(block.mdNormFrom);
    }

    // Binary search runs by pmRelFrom
    let lo = 0;
    let hi = runs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (runs[mid].pmRelFrom <= pmRel) lo = mid;
      else hi = mid - 1;
    }
    if (assoc < 0 && lo > 0 && runs[lo].pmRelFrom === pmRel && runs[lo - 1].pmRelTo === pmRel) {
      lo--;
    }
    const r = runs[lo];
    if (pmRel < r.pmRelFrom) {
      return this.lineIndex.normToOrig(block.mdNormFrom + r.mdRelFrom);
    }
    if (pmRel === r.pmRelTo) {
      return this.lineIndex.normToOrig(block.mdNormFrom + r.mdRelTo);
    }
    if (pmRel < r.pmRelTo) {
      // Half of a two-unit character written as one reference: the whole reference.
      if (r.atom && pmRel > r.pmRelFrom) {
        return this.lineIndex.normToOrig(block.mdNormFrom + (assoc < 0 ? r.mdRelTo : r.mdRelFrom));
      }
      const delta = pmRel - r.pmRelFrom;
      const mdRel = Math.min(r.mdRelTo, r.mdRelFrom + delta);
      return this.lineIndex.normToOrig(block.mdNormFrom + mdRel);
    }
    return this.lineIndex.normToOrig(block.mdNormFrom + r.mdRelTo);
  }

  mdToPm(mdOffset: number): number {
    if (this.blocks.length === 0) return 0;
    const mdNorm = this.lineIndex.origToNorm(mdOffset);
    const idx = upperBound(this.mdNormStarts, mdNorm);
    const block = this.blocks[idx];

    if (mdNorm <= block.mdNormFrom) return block.pmFrom;
    if (mdNorm > block.mdNormTo) return block.pmTo;

    if (block.node.isAtom && !block.node.isInline) {
      return mdNorm < block.mdNormTo ? block.pmFrom : block.pmTo;
    }

    const mdRel = mdNorm - block.mdNormFrom;
    const runs = getBlockRuns(block.node, block.raw);
    if (runs.length === 0) return block.pmFrom;

    let lo = 0;
    let hi = runs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (runs[mid].mdRelFrom <= mdRel) lo = mid;
      else hi = mid - 1;
    }
    const r = runs[lo];
    if (mdRel < r.mdRelFrom) {
      return block.pmFrom + r.pmRelFrom;
    }
    if (mdRel <= r.mdRelTo) {
      if (r.atom) {
        return mdRel < r.mdRelTo ? block.pmFrom + r.pmRelFrom : block.pmFrom + r.pmRelTo;
      }
      const delta = mdRel - r.mdRelFrom;
      return block.pmFrom + Math.min(r.pmRelTo, r.pmRelFrom + delta);
    }
    // mdRel lies inside syntax gap after r (e.g., `]{.v}` or `](url){guid=...}`)
    return block.pmFrom + r.pmRelTo;
  }

  pmRangeToMd(from: number, to: number): { from: number; to: number } {
    return {
      from: this.pmToMd(from, 1),
      to: to > from ? this.pmToMd(to, -1) : this.pmToMd(to, 1),
    };
  }

  mdRangeToPm(from: number, to: number): { from: number; to: number } {
    const pmFrom = this.mdToPm(from);
    const pmTo = this.mdToPm(to);
    if (to > from && pmTo === pmFrom) {
      const mdNormFrom = this.lineIndex.origToNorm(from);
      const idx = upperBound(this.mdNormStarts, mdNormFrom);
      const block = this.blocks[idx];
      if (block) {
        if (block.node.isAtom && !block.node.isInline && pmFrom === block.pmFrom) {
          return { from: block.pmFrom, to: block.pmTo };
        }
        const runs = getBlockRuns(block.node, block.raw);
        const mdRel = mdNormFrom - block.mdNormFrom;
        for (const r of runs) {
          if (
            r.atom &&
            mdRel >= r.mdRelFrom &&
            mdRel < r.mdRelTo &&
            pmFrom === block.pmFrom + r.pmRelFrom
          ) {
            return { from: block.pmFrom + r.pmRelFrom, to: block.pmFrom + r.pmRelTo };
          }
        }
      }
    }
    return { from: pmFrom, to: pmTo };
  }

  offsetToLineChar(offset: number): LineChar {
    return this.lineIndex.offsetToLineChar(offset);
  }

  lineCharToOffset(line: number, character: number): number {
    return this.lineIndex.lineCharToOffset(line, character);
  }
}
