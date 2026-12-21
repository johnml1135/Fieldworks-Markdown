import type { Mark, Node as PmNode } from 'prosemirror-model';
import { type LineChar, LineIndex, upperBound } from './lines.js';

export interface OffsetRun {
  pmRelFrom: number;
  pmRelTo: number;
  mdRelFrom: number;
  mdRelTo: number;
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

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00A0',
  ndash: '\u2013',
  mdash: '\u2014',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201C',
  rdquo: '\u201D',
  hellip: '\u2026',
};

function decodeEntityAt(raw: string, pos: number): { decoded: string; length: number } | null {
  if (raw[pos] !== '&') return null;
  const semi = raw.indexOf(';', pos + 1);
  if (semi < 0 || semi - pos > 16) return null;
  const body = raw.slice(pos + 1, semi);
  if (body.startsWith('#x') || body.startsWith('#X')) {
    if (!/^#[xX][0-9a-fA-F]+$/.test(body)) return null;
    const cp = parseInt(body.slice(2), 16);
    if (cp <= 0 || cp > 0x10ffff) return null;
    return { decoded: String.fromCodePoint(cp), length: semi - pos + 1 };
  }
  if (body.startsWith('#')) {
    if (!/^#[0-9]+$/.test(body)) return null;
    const cp = parseInt(body.slice(1), 10);
    if (cp <= 0 || cp > 0x10ffff) return null;
    return { decoded: String.fromCodePoint(cp), length: semi - pos + 1 };
  }
  const named = NAMED_ENTITIES[body];
  return named !== undefined ? { decoded: named, length: semi - pos + 1 } : null;
}

const ESCAPABLE = /^[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;

class BlockAligner {
  private mdPos = 0;
  readonly runs: OffsetRun[] = [];
  private activeMarks: readonly Mark[] = [];

  constructor(private readonly raw: string) {}

  alignBlock(node: PmNode, pmBase: number): void {
    const type = node.type.name;

    if (type === 'front_matter' || type === 'gloss_block' || type === 'horizontal_rule' || type === 'raw_html_block') {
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

    if (type === 'paragraph') {
      this.skipLineContinuationWs();
      this.alignInlineChildren(node, pmBase + 1);
      this.flushMarks(this.raw.length);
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
    const text = node.textContent;
    if (text.length === 0) return;

    const lineStart = this.raw.lastIndexOf('\n', Math.max(0, this.mdPos - 1)) + 1;
    const prefixRegion = this.raw.slice(lineStart, this.mdPos);
    const fenceRe = /^((?: {0,3}> ?)*)( {0,3})(?:```|~~~)/;
    const fenceMatch =
      prefixRegion.length === 0 || /^(?: {0,3}> ?)* {0,3}$/.test(prefixRegion)
        ? fenceRe.exec(this.raw.slice(lineStart))
        : fenceRe.exec(this.raw.slice(this.mdPos));

    if (fenceMatch) {
      const quoteDepth = (fenceMatch[1].match(/>/g) ?? []).length;
      const fenceIndent = fenceMatch[2].length;
      const nl = this.raw.indexOf('\n', this.mdPos);
      const bodyStart = nl >= 0 ? nl + 1 : this.raw.length;

      if (quoteDepth === 0 && fenceIndent === 0) {
        const bodyEnd = Math.min(this.raw.length, bodyStart + text.length);
        this.runs.push({
          pmRelFrom: pmBase + 1,
          pmRelTo: pmBase + 1 + text.length,
          mdRelFrom: bodyStart,
          mdRelTo: bodyEnd,
        });
        const closeStart =
          bodyEnd < this.raw.length && this.raw[bodyEnd] === '\n' ? bodyEnd + 1 : bodyEnd;
        const closeNl = this.raw.indexOf('\n', closeStart);
        this.mdPos = closeNl >= 0 ? closeNl + 1 : this.raw.length;
        return;
      }

      let ti = 0;
      let mi = bodyStart;
      while (ti < text.length && mi < this.raw.length) {
        for (let q = 0; q < quoteDepth; q++) {
          const qm = /^ {0,3}> ?/.exec(this.raw.slice(mi));
          if (!qm) break;
          mi += qm[0].length;
        }
        let sp = 0;
        while (sp < fenceIndent && this.raw[mi] === ' ') {
          mi++;
          sp++;
        }
        const nextNl = text.indexOf('\n', ti);
        const lineLen = nextNl < 0 ? text.length - ti : nextNl - ti + 1;
        this.runs.push({
          pmRelFrom: pmBase + 1 + ti,
          pmRelTo: pmBase + 1 + ti + lineLen,
          mdRelFrom: mi,
          mdRelTo: Math.min(this.raw.length, mi + lineLen),
        });
        ti += lineLen;
        const rawNl = this.raw.indexOf('\n', mi);
        mi = rawNl >= 0 ? rawNl + 1 : this.raw.length;
      }
      const closeNl = this.raw.indexOf('\n', mi);
      this.mdPos = closeNl >= 0 ? closeNl + 1 : this.raw.length;
      return;
    }

    // Indented code block: line by line up to 4 spaces
    let ti = 0;
    let mi = this.mdPos;
    while (ti < text.length && mi < this.raw.length) {
      let sp = 0;
      while (sp < 4 && this.raw[mi] === ' ') {
        mi++;
        sp++;
      }
      const nextNl = text.indexOf('\n', ti);
      const lineLen = nextNl < 0 ? text.length - ti : nextNl - ti + 1;
      this.runs.push({
        pmRelFrom: pmBase + 1 + ti,
        pmRelTo: pmBase + 1 + ti + lineLen,
        mdRelFrom: mi,
        mdRelTo: Math.min(this.raw.length, mi + lineLen),
      });
      ti += lineLen;
      const rawNl = this.raw.indexOf('\n', mi);
      mi = rawNl >= 0 ? rawNl + 1 : this.raw.length;
    }
    this.mdPos = mi;
  }

  private alignInlineChildren(container: PmNode, pmStart: number): void {
    let pmPos = pmStart;
    for (let i = 0; i < container.childCount; i++) {
      const child = container.child(i);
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
      } else if (child.type.name === 'image') {
        const startMd = this.mdPos;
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
      } else if (child.type.name === 'raw_html_inline') {
        const startMd = this.mdPos;
        const rawHtml = String(child.attrs.raw || '');
        if (this.raw.startsWith(rawHtml, this.mdPos)) {
          this.mdPos += rawHtml.length;
        }
        this.runs.push({
          pmRelFrom: pmPos,
          pmRelTo: pmPos + 1,
          mdRelFrom: startMd,
          mdRelTo: this.mdPos,
        });
      }

      pmPos += child.nodeSize;
    }
  }

  private flushMarks(limit: number): void {
    this.transitionMarks([], limit);
  }

  private transitionMarks(nextMarks: readonly Mark[], _limit?: number): void {
    const prev = this.activeMarks;
    let common = 0;
    while (common < prev.length && common < nextMarks.length && prev[common].eq(nextMarks[common])) {
      common++;
    }

    // Close the marks that end here, innermost first: take whichever one's syntax comes next.
    const closing = prev.slice(common);
    while (closing.length > 0) {
      let i = closing.length - 1;
      while (i >= 0 && !this.closesHere(closing[i])) i--;
      const [mark] = closing.splice(i < 0 ? closing.length - 1 : i, 1);
      this.skipClosingMark(mark);
    }

    // Open new marks from `common` to end of `nextMarks`
    if (common < nextMarks.length) {
      this.skipOpeningMarks(nextMarks.slice(common));
    }

    this.activeMarks = nextMarks;
  }

  private closesHere(mark: Mark): boolean {
    const at = (s: string) => this.raw.startsWith(s, this.mdPos);
    switch (mark.type.name) {
      case 'link':
      case 'ws':
        return at(']') || at('>');
      case 'strong':
        return at('**') || at('__');
      case 'em':
        return at('*') || at('_');
      case 'strike':
        return at('~~');
      default:
        return at('`') || at(' `');
    }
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
      if (this.raw[this.mdPos] === ' ' && this.raw[this.mdPos + 1] === '`') {
        this.mdPos++;
      }
      while (this.mdPos < this.raw.length && this.raw[this.mdPos] === '`') this.mdPos++;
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
          while (this.mdPos < this.raw.length && this.raw[this.mdPos] === '`') this.mdPos++;
          if (this.raw[this.mdPos] === ' ' && this.raw[this.mdPos + 1] !== '`') {
            // Check if markdown-it stripped symmetric leading/trailing space inside code span
            const closeTicks = this.raw.indexOf('`', this.mdPos + 1);
            if (closeTicks > this.mdPos + 1 && this.raw[closeTicks - 1] === ' ') {
              this.mdPos++;
            }
          }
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
    if (this.raw[this.mdPos] !== '{') return;
    // A quoted value may hold a `}`.
    const m = /^\{(?:"(?:\\.|[^"\\\n])*"|[^}"\n])*\}/.exec(this.raw.slice(this.mdPos));
    if (m) this.mdPos += m[0].length;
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
          });
          this.mdPos += ent.length;
          i += ent.decoded.length;
          continue;
        }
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

      if (!inCode && tc === ' ') {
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
