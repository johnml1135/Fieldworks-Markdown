import type { Node as PmNode } from 'prosemirror-model';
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

let fallbackBuilder: ((node: PmNode, raw: string) => OffsetRun[]) | undefined;

/** Registers the parser-backed builder used when `getBlockRuns` sees an uncached block. */
export function setBlockRunFallback(builder: (node: PmNode, raw: string) => OffsetRun[]): void {
  fallbackBuilder = builder;
}

/** Caches parser-provided `OffsetRun[]` for `node` + `raw` (called by `parseFwmd`). */
export function recordBlockRuns(node: PmNode, raw: string, runs: OffsetRun[]): void {
  runsCache.set(node, { raw, runs });
}

export function getBlockRuns(node: PmNode, raw: string): OffsetRun[] {
  const cached = runsCache.get(node);
  if (cached && cached.raw === raw) return cached.runs;
  const runs = fallbackBuilder ? fallbackBuilder(node, raw) : [];
  runsCache.set(node, { raw, runs });
  return runs;
}

function findRunByMdRel(runs: readonly OffsetRun[], mdRel: number): OffsetRun {
  let lo = 0;
  let hi = runs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (runs[mid].mdRelFrom <= mdRel) lo = mid;
    else hi = mid - 1;
  }
  return runs[lo];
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

    const r = findRunByMdRel(runs, mdRel);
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
        if (runs.length > 0) {
          const mdRel = mdNormFrom - block.mdNormFrom;
          const r = findRunByMdRel(runs, mdRel);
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
