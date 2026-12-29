export interface LineChar {
  line: number;
  character: number;
}

/** Fast O(log lines) mapping between original UTF-16 offsets (with BOM/CRLF), LF-normalized offsets, and 0-based (line, character). */
export class LineIndex {
  readonly origLength: number;
  readonly normLength: number;
  readonly hasBom: boolean;
  readonly eol: '\n' | '\r\n';
  private readonly bomLen: number;
  private readonly trivial: boolean;
  private origLineStarts: number[] | null = null;
  private origContentStarts: number[] | null = null;
  private normLineStarts: number[] | null = null;
  private lineLengths: number[] | null = null;

  constructor(
    private readonly orig: string,
    readonly norm: string,
    hasBom: boolean,
    eol: '\n' | '\r\n',
  ) {
    this.origLength = orig.length;
    this.normLength = norm.length;
    this.hasBom = hasBom;
    this.bomLen = hasBom ? 1 : 0;
    this.eol = eol;
    this.trivial = !hasBom && eol === '\n' && orig.length === norm.length;
  }

  static fromOriginal(orig: string, defaultEol: '\n' | '\r\n' = '\n'): LineIndex {
    const hasBom = orig.startsWith('\uFEFF');
    const rawNoBom = hasBom ? orig.slice(1) : orig;
    const hasCrlf = rawNoBom.includes('\r\n');
    const eol: '\n' | '\r\n' = hasCrlf ? '\r\n' : rawNoBom.includes('\n') ? '\n' : defaultEol;
    const norm = hasCrlf ? rawNoBom.replace(/\r\n/g, '\n') : rawNoBom;
    return new LineIndex(orig, norm, hasBom, eol);
  }

  static fromNormalized(norm: string, hasBom: boolean, eol: '\n' | '\r\n'): LineIndex {
    const body = eol === '\r\n' ? norm.replace(/\n/g, '\r\n') : norm;
    const orig = hasBom ? '\uFEFF' + body : body;
    return new LineIndex(orig, norm, hasBom, eol);
  }

  private ensureTables(): void {
    if (this.origLineStarts) return;
    const orig = this.orig;
    const norm = this.norm;
    const bomLen = this.bomLen;
    const origLineStarts: number[] = [0];
    const origContentStarts: number[] = [bomLen];
    const normLineStarts: number[] = [0];
    const lineLengths: number[] = [];

    let oi = bomLen;
    let ni = 0;
    const nLen = norm.length;
    while (ni < nLen) {
      const nl = norm.indexOf('\n', ni);
      if (nl < 0) {
        lineLengths.push(nLen - ni);
        ni = nLen;
        break;
      }
      const lineLen = nl - ni;
      lineLengths.push(lineLen);
      ni = nl + 1;
      oi += lineLen;
      if (orig[oi] === '\r' && orig[oi + 1] === '\n') oi += 2;
      else oi += 1;
      origLineStarts.push(oi);
      origContentStarts.push(oi);
      normLineStarts.push(ni);
    }
    if (lineLengths.length < normLineStarts.length) {
      lineLengths.push(0);
    }

    this.origLineStarts = origLineStarts;
    this.origContentStarts = origContentStarts;
    this.normLineStarts = normLineStarts;
    this.lineLengths = lineLengths;
  }

  normToOrig(normOffset: number): number {
    const clamped = Math.max(0, Math.min(normOffset, this.normLength));
    if (this.trivial) return clamped;
    this.ensureTables();
    const normLineStarts = this.normLineStarts!;
    const origContentStarts = this.origContentStarts!;
    const lineIdx = upperBound(normLineStarts, clamped);
    return origContentStarts[lineIdx] + (clamped - normLineStarts[lineIdx]);
  }

  origToNorm(origOffset: number): number {
    const clamped = Math.max(0, Math.min(origOffset, this.origLength));
    if (this.trivial) return clamped;
    if (clamped <= this.bomLen) return 0;
    this.ensureTables();
    const origLineStarts = this.origLineStarts!;
    const origContentStarts = this.origContentStarts!;
    const normLineStarts = this.normLineStarts!;
    const lineLengths = this.lineLengths!;
    const lineIdx = upperBound(origLineStarts, clamped);
    const rawCol = clamped - origContentStarts[lineIdx];
    const col = Math.max(0, Math.min(rawCol, lineLengths[lineIdx]));
    return normLineStarts[lineIdx] + col;
  }

  offsetToLineChar(origOffset: number): LineChar {
    this.ensureTables();
    const clamped = Math.max(0, Math.min(origOffset, this.origLength));
    const origLineStarts = this.origLineStarts!;
    const lineIdx = upperBound(origLineStarts, clamped);
    return { line: lineIdx, character: clamped - origLineStarts[lineIdx] };
  }

  lineCharToOffset(line: number, character: number): number {
    this.ensureTables();
    const origLineStarts = this.origLineStarts!;
    const origContentStarts = this.origContentStarts!;
    const lineLengths = this.lineLengths!;
    const lineIdx = Math.max(0, Math.min(line, origLineStarts.length - 1));
    const lineEnd = origContentStarts[lineIdx] + lineLengths[lineIdx];
    const maxChar = lineEnd - origLineStarts[lineIdx];
    const col = Math.max(0, Math.min(character, maxChar));
    return origLineStarts[lineIdx] + col;
  }
}

/** Largest index `i` in sorted non-decreasing `arr` with `arr[i] <= target`. */
export function upperBound(arr: readonly number[], target: number): number {
  let lo = 0;
  let hi = arr.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (arr[mid] <= target) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Computes 0-based line start offsets for an LF-normalized string. */
export function computeLfLineStarts(s: string): number[] {
  const starts: number[] = [0];
  let idx = 0;
  while (true) {
    const nl = s.indexOf('\n', idx);
    if (nl < 0) break;
    starts.push(nl + 1);
    idx = nl + 1;
  }
  return starts;
}
