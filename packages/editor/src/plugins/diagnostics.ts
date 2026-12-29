import { parseFrontMatter, scriptOfTag } from 'markdown-it-fwmd/ws';
import type { Mark, Node as PmNode } from 'prosemirror-model';
import { type EditorState, Plugin, PluginKey, type Transaction } from 'prosemirror-state';
import { ReplaceStep } from 'prosemirror-transform';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import type {
  EditorCodeAction,
  EditorDiagnostic,
  EditorHover,
  WritingSystemOverride,
} from '../host.js';
import { renderHoverContent } from '../hover-sanitize.js';
import { upperBound } from '../lines.js';
import { parseFwmd } from '../parse.js';
import type { TextChange } from '../serialize.js';
import type { SourceMap } from '../source-map.js';
import {
  type GlossBody,
  type GlossCellKey,
  type GlossMark,
  carryGlossMarks,
  cellSourceRange,
  findGlossCellElement,
  getGlossDivision,
  glossBody,
  glossCellFromElement,
  glossCellsOf,
  glossMarkAt,
  glossMarkRange,
  glossStarts,
  isCellMarked,
  markedSpans,
  spansForCell,
} from '../gloss-cells.js';
import { createWsResolver, type WsResolver } from '../ws-resolve.js';
import { createFloatingOverlay, type FloatingOverlayHandle } from './floating-overlay.js';
import { holdLinkPreview } from './link-popover.js';
import { setWritingSystemsMeta, wsDecorationsPluginKey } from './ws-decorations.js';

export interface DiagnosticsState {
  version: number;
  rawDecorations: DecorationSet;
  decorations: DecorationSet;
  ignoreSources: readonly string[];
}

export interface SetDiagnosticsPayload {
  diagnostics: readonly EditorDiagnostic[];
  version: number;
  sourceMap: SourceMap;
  /** The view draws interlinear examples as cells, so a finding can mark one instead of the whole block. */
  glossCells?: boolean;
}

export const diagnosticsPluginKey = new PluginKey<DiagnosticsState>('fwmd-diagnostics');
export const setDiagnosticsMeta = 'fwmd-set-diagnostics';
export const setIgnoreDiagnosticSourcesMeta = 'fwmd-set-ignore-diag-sources';
const quickFixHandlers = new WeakMap<EditorView, () => void>();
const clickHandlers = new WeakMap<EditorView, (pos: number, event: MouseEvent) => void>();

interface Range {
  from: number;
  to: number;
}

type Finding = ReturnType<typeof getDiagnosticsAtPos>[number] & {
  /** A gloss finding's own source range. */
  md?: Range;
  /** The ranges to ask fixes for, where a cell has several findings. */
  mds?: Range[];
  /** Its words can no longer be told: it has no fixes until the host sends it again. */
  lost?: boolean;
};

/** A finding that lies inside a picture's caption (`alt`), with offsets relative to `alt`. */
interface CaptionMark {
  alt: string;
  from: number;
  to: number;
}

/** What a gloss or picture decoration keeps beside its finding. */
interface FindingSpec {
  diagnostic: EditorDiagnostic;
  gloss?: GlossMark;
  caption?: CaptionMark;
}

/** A gloss cell, and the example it is in. */
interface CellPlace {
  cell: HTMLElement;
  key: GlossCellKey;
  gloss: Element;
  pos: number;
  raw: string;
}

function glossAt(view: EditorView, target: Element) {
  const gloss = target.closest('[data-fwmd-gloss]') as (Element & { fwmdGetPos?: () => number | undefined }) | null;
  const pos = gloss && view.dom.contains(gloss) ? gloss.fwmdGetPos?.() : undefined;
  const node = pos === undefined ? null : view.state.doc.nodeAt(pos);
  return gloss && node ? { gloss, pos: pos!, raw: String(node.attrs.raw || '') } : null;
}

function cellAt(view: EditorView, target: Element | null): CellPlace | null {
  const hit = glossCellFromElement(target, view.dom);
  if (!hit) return null;
  const at = glossAt(view, hit.gloss);
  return at ? { cell: hit.el, key: hit.key, ...at } : null;
}

/**
 * The findings of the example that are under `target`: those marking its cell, then those marking the whole
 * block. A finding marks the whole block when none of its cells is on screen.
 */
function glossFindings(view: EditorView, target: Element, sourceMap: SourceMap | null | undefined) {
  const at = glossAt(view, target);
  if (!at) return null;
  const { gloss, pos, raw } = at;
  const body = glossBody(raw);
  const cells = glossCellsOf(gloss);
  const division = getGlossDivision(gloss);
  const under = glossCellFromElement(target, gloss)?.el ?? null;
  const inCell: Finding[] = [];
  const onBlock: Finding[] = [];
  for (const d of diagnosticsPluginKey.getState(view.state)?.decorations.find(pos, pos + 1) ?? []) {
    const { diagnostic, gloss: mark } = d.spec as FindingSpec;
    if (!diagnostic || d.from !== pos || d.to !== pos + 1) continue;
    const marked = mark?.at && mark.raw === raw ? markedSpans(body, mark.at) : [];
    const shown = cells.filter(({ key }) => isCellMarked(marked, key, division));
    const md = mark && sourceMap ? glossMarkRange(sourceMap, pos, mark) : null;
    const finding = { from: d.from, to: d.to, diagnostic, ...(md ? { md } : {}), ...(mark && !mark.at ? { lost: true } : {}) };
    if (shown.length === 0) onBlock.push(finding);
    else if (shown.some(({ el }) => el === under)) inCell.push(finding);
  }
  return { inCell, onBlock };
}

/** The first finding of a cell, asking for the fixes of them all. */
function together(findings: Finding[]): Finding | undefined {
  const [first] = findings;
  return first && { ...first, mds: findings.flatMap((f) => (f.md ? [f.md] : [])) };
}

/** Whether the step draws one example anew in its place, as typing in a cell does. */
function redrawsGloss(step: Transaction['steps'][number], pos?: number): boolean {
  if (!(step instanceof ReplaceStep) || step.to !== step.from + 1) return false;
  const { content } = step.slice;
  return (pos === undefined || step.from === pos) && content.childCount === 1 && content.firstChild!.type.name === 'gloss_block';
}

/** ProseMirror drops a node's decorations when the node is replaced; an example's findings stay with it. */
function keepOnRedrawnGlosses(tr: Transaction, before: DecorationSet, after: DecorationSet): DecorationSet {
  if (before === DecorationSet.empty) return after;
  const kept: Decoration[] = [];
  const seen = new Set<number>();
  tr.steps.forEach((step, i) => {
    if (!redrawsGloss(step)) return;
    // Where the example was before this transaction.
    const start = tr.mapping.slice(0, i).invert().map((step as ReplaceStep).from, 1);
    if (seen.has(start) || tr.docs[0].nodeAt(start)?.type.name !== 'gloss_block') return;
    seen.add(start);
    const found = before.find(start, start + 1).filter((d) => d.from === start && d.to === start + 1);
    if (found.length === 0) return;
    let pos = start;
    for (let k = 0; k < tr.steps.length; k++) {
      if (redrawsGloss(tr.steps[k], pos)) continue;
      const at = tr.mapping.maps[k].mapResult(pos, 1);
      if (at.deleted) return;
      pos = at.pos;
    }
    const raw = String(tr.doc.nodeAt(pos)!.attrs.raw || '');
    const specs = found.map((d) => d.spec as FindingSpec);
    const marks = carryGlossMarks(specs.flatMap((s) => s.gloss ?? []), raw);
    let next = 0;
    for (const spec of specs) {
      const { diagnostic, gloss } = spec;
      if (!gloss) kept.push(Decoration.node(pos, pos + 1, { class: diagClass(diagnostic.severity) }, spec));
      else kept.push(Decoration.node(pos, pos + 1, {}, { diagnostic, gloss: marks[next++] }));
    }
  });
  return kept.length > 0 ? after.add(tr.doc, kept) : after;
}

/** A menu asked for with the pointer. `at` is the state it was asked in, once the caret is placed. */
interface PointerAsk {
  word: Finding;
  /** A right-click, which has taken the browser's menu away and so answers even with no fix. */
  menu: boolean;
  at?: EditorState;
}

/** Whether the finding is still marked where it was, saying the same: a host may send its findings again. */
function stillMarked(state: EditorState, { from, to, diagnostic: was }: Finding): boolean {
  return getDiagnosticsAtPos(state, from, to).some(
    ({ diagnostic: now, ...at }) =>
      at.from === from &&
      at.to === to &&
      (['id', 'code', 'severity', 'message', 'source'] as const).every((key) => now[key] === was[key]),
  );
}

const UNDERLINE = '.fwmd-diag-error, .fwmd-diag-warning, .fwmd-diag-info';
/** Surfaces with their own text inside one block of the document: a click there is not on an underlined word. */
const NO_POINTER_FIX = '[data-fwmd-gloss], [data-fwmd-front-matter], .fwmd-caption, textarea';
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock']);

/** The finding whose underlined words are under the pointer; a whole marked block is not one. */
function underlinedAt(view: EditorView, target: Element, pos?: number) {
  const mark = target.closest(UNDERLINE);
  if (!mark || target.closest(NO_POINTER_FIX)) return null;
  const { state } = view;
  // Where the underlined element starts: at the seam of two findings, the position alone names both.
  const start = view.posAtDOM(mark, 0);
  const words = getDiagnosticsAtPos(state, pos ?? start).filter((d) => {
    const node = state.doc.nodeAt(d.from);
    return !node || node.isInline || d.to !== d.from + node.nodeSize;
  });
  return words.find((d) => d.from <= start && start < d.to) ?? words[0] ?? null;
}

export function diagClass(severity: EditorDiagnostic['severity']): string {
  if (severity === 'error') return 'fwmd-diag-error';
  if (severity === 'warning') return 'fwmd-diag-warning';
  return 'fwmd-diag-info';
}

interface TopBlockIndex {
  doc: PmNode;
  children: readonly PmNode[];
  starts: number[];
}

function buildTopBlockIndex(doc: PmNode): TopBlockIndex {
  const children = doc.content.content;
  const starts = new Array<number>(children.length);
  let pos = 0;
  for (let i = 0; i < children.length; i++) {
    starts[i] = pos;
    pos += children[i].nodeSize;
  }
  return { doc, children, starts };
}

function nodeAtInIndex(index: TopBlockIndex, pos: number): PmNode | null {
  const { children, starts, doc } = index;
  if (children.length === 0 || pos < 0 || pos >= doc.content.size) return null;
  const idx = upperBound(starts, pos);
  const topNode = children[idx];
  const localPos = pos - starts[idx];
  if (localPos === 0) return topNode;
  if (topNode.isLeaf || localPos >= topNode.nodeSize - 1) return null;
  return topNode.nodeAt(localPos - 1);
}

interface IndexedPos {
  topNode: PmNode;
  topStart: number;
  local: ReturnType<PmNode['resolve']> | null;
  baseOffset: number;
  nodeAfter: PmNode | null;
  isInsideAtom: boolean;
}

function resolvePosInIndex(index: TopBlockIndex, pos: number): IndexedPos {
  const { children, starts } = index;
  const idx = upperBound(starts, pos);
  const topNode = children[idx];
  const topStart = starts[idx];
  const localPos = pos - topStart;
  if (localPos === 0) {
    return { topNode, topStart, local: null, baseOffset: 0, nodeAfter: topNode, isInsideAtom: false };
  }
  if (localPos === topNode.nodeSize) {
    return {
      topNode,
      topStart,
      local: null,
      baseOffset: 0,
      nodeAfter: children[idx + 1] ?? null,
      isInsideAtom: false,
    };
  }
  if (topNode.isLeaf) {
    return {
      topNode,
      topStart,
      local: null,
      baseOffset: 0,
      nodeAfter: null,
      isInsideAtom: topNode.isAtom && !topNode.isInline,
    };
  }
  const local = topNode.resolve(localPos - 1);
  return {
    topNode,
    topStart,
    local,
    baseOffset: topStart + 1,
    nodeAfter: local.nodeAfter,
    isInsideAtom: false,
  };
}

function beforeParent(r: IndexedPos): number {
  const local = r.local!;
  return local.depth === 0 ? r.topStart : r.baseOffset + local.before(local.depth);
}

function endParent(r: IndexedPos): number {
  const local = r.local!;
  return local.depth === 0 ? r.topStart + r.topNode.nodeSize - 1 : r.baseOffset + local.end(local.depth);
}

type InternalDecoration = Decoration & { copy(from: number, to: number): Decoration };
type InternalDecorationSetCtor = new (
  local: Decoration[],
  children: (number | DecorationSet)[],
) => DecorationSet;

const DecorationSetCtor = DecorationSet as unknown as InternalDecorationSetCtor;

let internalDecorationSetSupported: boolean | undefined;

/**
 * Verifies once at runtime that `prosemirror-view`'s `@internal` `Decoration.copy(from, to)` and
 * `new DecorationSet(local, children)` `[start, end, subtree]` triple layout still behave as
 * expected. Falls back to `DecorationSet.create(doc, decos)` if a future upgrade changes them.
 */
function supportsDecorationSetByBlock(): boolean {
  if (internalDecorationSetSupported !== undefined) return internalDecorationSetSupported;
  try {
    const probe = Decoration.inline(1, 2, { class: 'fwmd-probe' }) as Partial<InternalDecoration>;
    if (typeof DecorationSetCtor !== 'function' || typeof probe.copy !== 'function') {
      return (internalDecorationSetSupported = false);
    }
    const sub = new DecorationSetCtor([probe.copy(0, 1)], []);
    const built = new DecorationSetCtor([], [0, 3, sub]);
    const found = built.find(0, 3);
    internalDecorationSetSupported =
      built instanceof DecorationSet &&
      found.length === 1 &&
      found[0].from === 1 &&
      found[0].to === 2;
  } catch {
    internalDecorationSetSupported = false;
  }
  return internalDecorationSetSupported;
}

/**
 * Builds a `DecorationSet` in O((M + B) log M) instead of `DecorationSet.create`'s O(M × B)
 * `takeSpansForNode` scan across every sibling block. Keeps `DiagnosticsState`'s `DecorationSet`
 * public contract intact. Skips `buildTree`'s `locals[i].type.valid(...)` check — safe for callers
 * here, which only pass `Decoration.inline`/`Decoration.node` from `makeDiagnosticDecoration` and
 * filtered `rawDecorations`. Falls back to `DecorationSet.create` if the runtime layout check fails.
 */
function createDecorationSetByBlock(index: TopBlockIndex, decos: Decoration[]): DecorationSet {
  const { children, starts, doc } = index;
  if (decos.length === 0) return DecorationSet.empty;
  if (
    children.length === 0 ||
    (children.length <= 64 && decos.length <= 16) ||
    !supportsDecorationSetByBlock()
  ) {
    return DecorationSet.create(doc, decos);
  }

  const locals: Decoration[] = [];
  const perBlock = new Map<number, Decoration[]>();
  for (let i = 0; i < decos.length; i++) {
    const d = decos[i];
    const idx = upperBound(starts, d.from);
    const topStart = starts[idx];
    const topNode = children[idx];
    const topEnd = topStart + topNode.nodeSize;
    if (!topNode.isLeaf && d.from > topStart && d.to < topEnd) {
      const shift = topStart + 1;
      const rel = (d as InternalDecoration).copy(d.from - shift, d.to - shift);
      let bucket = perBlock.get(idx);
      if (!bucket) {
        bucket = [];
        perBlock.set(idx, bucket);
      }
      bucket.push(rel);
    } else {
      locals.push(d);
    }
  }

  const treeChildren: (number | DecorationSet)[] = [];
  if (perBlock.size > 0) {
    const sortedIndices = Array.from(perBlock.keys()).sort((a, b) => a - b);
    for (let i = 0; i < sortedIndices.length; i++) {
      const idx = sortedIndices[i];
      const topNode = children[idx];
      const blockDecos = perBlock.get(idx)!;
      const subtree =
        topNode.childCount > 64 && blockDecos.length > 16
          ? createDecorationSetByBlock(buildTopBlockIndex(topNode), blockDecos)
          : DecorationSet.create(topNode, blockDecos);
      if (subtree !== DecorationSet.empty) {
        treeChildren.push(starts[idx], starts[idx] + topNode.nodeSize, subtree);
      }
    }
  }

  if (locals.length === 0 && treeChildren.length === 0) return DecorationSet.empty;
  locals.sort((a, b) => a.from - b.from || a.to - b.to);
  return new DecorationSetCtor(locals, treeChildren);
}

function makeDiagnosticDecoration(
  index: TopBlockIndex,
  rawFrom: number,
  rawTo: number,
  diag: EditorDiagnostic,
  glossMark?: (pos: number, node: PmNode) => GlossMark | null,
  caption?: CaptionMark,
): Decoration | null {
  const max = index.doc.content.size;
  if (max === 0) return null;

  let from = Math.max(0, Math.min(max, Math.min(rawFrom, rawTo)));
  let to = Math.max(0, Math.min(max, Math.max(rawFrom, rawTo)));
  const cls = diagClass(diag.severity);
  const spec: FindingSpec = caption ? { diagnostic: diag, caption } : { diagnostic: diag };

  // Check if from lies on or inside an atom/leaf block node (e.g., front_matter, gloss_block)
  const nodeAtFrom = nodeAtInIndex(index, from);
  if (nodeAtFrom && nodeAtFrom.isAtom && !nodeAtFrom.isInline) {
    const gloss = nodeAtFrom.type.name === 'gloss_block' ? glossMark?.(from, nodeAtFrom) : null;
    // The gloss view marks the cells; the block itself gets no class.
    if (gloss) return Decoration.node(from, from + nodeAtFrom.nodeSize, {}, { diagnostic: diag, gloss });
    return Decoration.node(from, from + nodeAtFrom.nodeSize, { class: cls }, spec);
  }
  const $from = resolvePosInIndex(index, from);
  if ($from.isInsideAtom) {
    return Decoration.node($from.topStart, $from.topStart + $from.topNode.nodeSize, { class: cls }, spec);
  }
  if ($from.local) {
    const ancestor = $from.local.parent;
    if (ancestor.isAtom && !ancestor.isInline) {
      const bFrom = beforeParent($from);
      return Decoration.node(bFrom, bFrom + ancestor.nodeSize, { class: cls }, spec);
    }
  }

  if (from === to) {
    if ($from.local && $from.local.parent.isTextblock) {
      if ($from.local.parentOffset < $from.local.parent.content.size) {
        return Decoration.inline(from, Math.min(max, from + 1), { class: cls }, spec);
      }
      if ($from.local.parentOffset > 0) {
        return Decoration.inline(Math.max(0, from - 1), to, { class: cls }, spec);
      }
      const bFrom = beforeParent($from);
      return Decoration.node(bFrom, bFrom + $from.local.parent.nodeSize, { class: cls }, spec);
    }
    const after = $from.nodeAfter;
    if (after && !after.isInline) {
      return Decoration.node(from, from + after.nodeSize, { class: cls }, spec);
    }
    return null;
  }

  if (from < to) {
    const $t = resolvePosInIndex(index, to);
    const fIsTextblock = $from.local !== null && $from.local.parent.isTextblock;
    const tIsTextblock = $t.local !== null && $t.local.parent.isTextblock;
    if (fIsTextblock && tIsTextblock) {
      return Decoration.inline(from, to, { class: cls }, spec);
    }
    if (fIsTextblock) {
      const endOfBlock = endParent($from);
      if (from < endOfBlock) {
        return Decoration.inline(from, Math.min(to, endOfBlock), { class: cls }, spec);
      }
    }
    const block = $from.nodeAfter;
    if (block && !block.isInline) {
      return Decoration.node(from, from + block.nodeSize, { class: cls }, spec);
    }
  }
  return null;
}

function normalizeIgnoreSources(sources?: readonly string[]): string[] {
  if (!sources || sources.length === 0) return [];
  const out: string[] = [];
  for (const s of sources) {
    const t = String(s).trim().toLowerCase();
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

const UNICODE_LETTER_RE = /\p{L}/gu;
const LATIN_SCRIPT_RE = /^\p{Script=Latin}$/u;

function isAnalysisLatin(analysisTag: string | null, resolver: WsResolver | null): boolean {
  if (!analysisTag) return true;
  // Latf and Latg are Fraktur and Gaelic Latin. A language the data does not know is taken as Latin.
  if (!/^Lat[nfg]$/.test(scriptOfTag(analysisTag) ?? 'Latn')) return false;
  // A written -Latn decides; otherwise a declared right-to-left direction does.
  return /-latn(?:-|$)/i.test(analysisTag) || resolver?.resolve(analysisTag).direction !== 'rtl';
}

function isNonAnalysisWsAttrs(
  via: unknown,
  lang: unknown,
  analysisTag: string | null,
): boolean {
  if (via === 'v') return true;
  if (typeof lang === 'string') {
    const trimmed = lang.trim().toLowerCase();
    if (trimmed && trimmed !== analysisTag) return true;
  }
  return false;
}

function hasNonAnalysisWsMark(marks: readonly Mark[], analysisTag: string | null): boolean {
  for (const m of marks) {
    if (m.type.name === 'ws' && isNonAnalysisWsAttrs(m.attrs.via, m.attrs.lang, analysisTag)) {
      return true;
    }
  }
  return false;
}

function hasNonLatinLetters(text: string): boolean {
  UNICODE_LETTER_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = UNICODE_LETTER_RE.exec(text)) !== null) {
    if (!LATIN_SCRIPT_RE.test(m[0])) return true;
  }
  return false;
}

function readResolverFromDoc(
  doc: PmNode,
  hostWs?: Record<string, WritingSystemOverride>,
): WsResolver {
  let meta = null;
  if (doc.childCount > 0 && doc.child(0).type.name === 'front_matter') {
    meta = parseFrontMatter(String(doc.child(0).attrs.raw || '')).frontMatter;
  }
  return createWsResolver(meta, hostWs);
}

function shouldSuppressDiagnostic(
  index: TopBlockIndex,
  rawFrom: number,
  rawTo: number,
  diag: EditorDiagnostic,
  ignoreSet: ReadonlySet<string>,
  resolver: WsResolver | null,
  caption?: CaptionMark,
): boolean {
  const src = diag.source?.trim().toLowerCase();
  if (!src || ignoreSet.size === 0 || !ignoreSet.has(src)) return false;

  const max = index.doc.content.size;
  if (max === 0) return false;

  const from = Math.max(0, Math.min(max, Math.min(rawFrom, rawTo)));
  const to = Math.max(0, Math.min(max, Math.max(rawFrom, rawTo)));
  const analysisTag = resolver?.defaults.analysis?.trim().toLowerCase() || null;

  const nodeAtFrom = nodeAtInIndex(index, from);
  if (
    nodeAtFrom &&
    (nodeAtFrom.type.name === 'front_matter' || nodeAtFrom.type.name === 'gloss_block')
  ) {
    return true;
  }

  const checkResolvedAncestors = (r: IndexedPos): boolean => {
    if (!r.local) return false;
    for (let d = r.local.depth; d >= 0; d--) {
      const anc = r.local.node(d);
      if (anc.type.name === 'front_matter' || anc.type.name === 'gloss_block') {
        return true;
      }
      if (
        anc.type.name === 'fenced_div' &&
        isNonAnalysisWsAttrs(anc.attrs.via, anc.attrs.lang, analysisTag)
      ) {
        return true;
      }
    }
    return false;
  };

  const $from = resolvePosInIndex(index, from);
  if (checkResolvedAncestors($from) || (to !== from && checkResolvedAncestors(resolvePosInIndex(index, to)))) {
    return true;
  }

  if (from === to) {
    if ($from.local) {
      if (hasNonAnalysisWsMark($from.local.marks(), analysisTag)) return true;
      if ($from.local.parent.isTextblock && $from.local.parentOffset < $from.local.parent.content.size) {
        const $after = resolvePosInIndex(index, Math.min(max, from + 1));
        if ($after.local && hasNonAnalysisWsMark($after.local.marks(), analysisTag)) return true;
      }
    }
  } else {
    const { children, starts } = index;
    const startIdx = upperBound(starts, from);
    const endIdx = upperBound(starts, to - 1);
    let suppressedByRange = false;
    for (let i = startIdx; i <= endIdx && !suppressedByRange; i++) {
      const topNode = children[i];
      if (topNode.type.name === 'front_matter' || topNode.type.name === 'gloss_block') {
        suppressedByRange = true;
        break;
      }
      if (
        topNode.type.name === 'fenced_div' &&
        isNonAnalysisWsAttrs(topNode.attrs.via, topNode.attrs.lang, analysisTag)
      ) {
        suppressedByRange = true;
        break;
      }
      if (topNode.isLeaf) continue;
      const topStart = starts[i];
      const innerFrom = Math.max(0, from - topStart - 1);
      const innerTo = Math.min(topNode.content.size, to - topStart - 1);
      if (innerFrom < innerTo) {
        topNode.nodesBetween(innerFrom, innerTo, (node) => {
          if (suppressedByRange) return false;
          if (node.type.name === 'front_matter' || node.type.name === 'gloss_block') {
            suppressedByRange = true;
            return false;
          }
          if (
            node.type.name === 'fenced_div' &&
            isNonAnalysisWsAttrs(node.attrs.via, node.attrs.lang, analysisTag)
          ) {
            suppressedByRange = true;
            return false;
          }
          if (node.isInline && hasNonAnalysisWsMark(node.marks, analysisTag)) {
            suppressedByRange = true;
            return false;
          }
        });
      }
    }
    if (suppressedByRange) return true;
  }

  // A picture's caption follows the same rule as ordinary text, without reading its leafText.
  if (caption) {
    const parsed = parseFwmd(caption.alt);
    if (!parsed.ok || parsed.doc.childCount !== 1 || parsed.doc.firstChild?.type.name !== 'paragraph') {
      return false;
    }
    const capRange = parsed.sourceMap.mdRangeToPm(caption.from, caption.to);
    return shouldSuppressDiagnostic(
      buildTopBlockIndex(parsed.doc),
      capRange.from,
      capRange.to,
      diag,
      ignoreSet,
      resolver,
    );
  }

  if (isAnalysisLatin(analysisTag, resolver)) {
    let spannedText = '';
    if (from < to) {
      const { children, starts } = index;
      const startIdx = upperBound(starts, from);
      const endIdx = upperBound(starts, to - 1);
      if (startIdx === endIdx) {
        const topNode = children[startIdx];
        if (!topNode.isLeaf) {
          const topStart = starts[startIdx];
          const innerFrom = Math.max(0, from - topStart - 1);
          const innerTo = Math.min(topNode.content.size, to - topStart - 1);
          if (innerFrom < innerTo) {
            spannedText = topNode.textBetween(innerFrom, innerTo, ' ', ' ');
          }
        }
      } else {
        const parts: string[] = [];
        for (let i = startIdx; i <= endIdx; i++) {
          const topNode = children[i];
          if (topNode.isLeaf) continue;
          const topStart = starts[i];
          const innerFrom = Math.max(0, from - topStart - 1);
          const innerTo = Math.min(topNode.content.size, to - topStart - 1);
          if (innerFrom < innerTo) {
            const chunk = topNode.textBetween(innerFrom, innerTo, ' ', ' ');
            if (chunk) parts.push(chunk);
          }
        }
        spannedText = parts.join(' ');
      }
    } else if ($from.local && $from.local.parent.isTextblock) {
      spannedText = $from.local.parent.textContent;
    }
    if (spannedText && hasNonLatinLetters(spannedText)) {
      return true;
    }
  }

  return false;
}

/** Blocks the Rich view shows as one unit, with no place inside them for a finding. */
const WHOLE_BLOCK = '.fwmd-raw-html, .fwmd-fm-card';

/** Whether `deco` would mark such a block whole. Only FWMD's own findings, about the block itself, may. */
function marksWholeBlock(index: TopBlockIndex, deco: Decoration, diag: EditorDiagnostic): boolean {
  const node = nodeAtInIndex(index, deco.from);
  if (!node || deco.to !== deco.from + node.nodeSize || diag.source === 'fwmd') return false;
  return node.type.name === 'raw_html_block' || node.type.name === 'front_matter';
}

function buildRawDiagnosticsDecorations(
  index: TopBlockIndex,
  payload: SetDiagnosticsPayload,
): DecorationSet {
  const decos: Decoration[] = [];
  // An example with many findings is read once.
  const bodies = new Map<number, { body: GlossBody; starts: number[] }>();
  const read = (pos: number, node: PmNode) => {
    let found = bodies.get(pos);
    if (!found) {
      const raw = String(node.attrs.raw || '');
      bodies.set(pos, (found = { body: glossBody(raw), starts: glossStarts(payload.sourceMap, pos, raw) }));
    }
    return found;
  };
  for (const diag of payload.diagnostics) {
    const range = payload.sourceMap.mdRangeToPm(diag.from, diag.to);
    const glossMark = payload.glossCells
      ? (pos: number, node: PmNode) => {
          const { body, starts } = read(pos, node);
          return glossMarkAt(payload.sourceMap, pos, body, starts, diag.from, diag.to);
        }
      : undefined;
    let caption: CaptionMark | undefined;
    const node = nodeAtInIndex(index, range.from);
    if (node?.type.name === 'image' && range.to === range.from + 1) {
      const alt = String(node.attrs.alt || '');
      if (alt) {
        const { lineIndex } = payload.sourceMap;
        const altStart = lineIndex.origToNorm(payload.sourceMap.pmToMd(range.from, 1)) + 2;
        const mdFrom = lineIndex.origToNorm(diag.from);
        const mdTo = lineIndex.origToNorm(diag.to);
        if (
          mdFrom >= altStart &&
          mdTo <= altStart + alt.length &&
          lineIndex.norm.slice(altStart, altStart + alt.length) === alt
        ) {
          caption = { alt, from: mdFrom - altStart, to: mdTo - altStart };
        }
      }
    }
    const deco = makeDiagnosticDecoration(index, range.from, range.to, diag, glossMark, caption);
    if (deco && !marksWholeBlock(index, deco, diag)) decos.push(deco);
  }
  return createDecorationSetByBlock(index, decos);
}

function filterDiagnosticDecorations(
  index: TopBlockIndex,
  rawDecorations: DecorationSet,
  ignoreSources: readonly string[],
  resolver: WsResolver | null,
): DecorationSet {
  if (rawDecorations === DecorationSet.empty || ignoreSources.length === 0) {
    return rawDecorations;
  }
  const ignoreSet = new Set(ignoreSources);
  const all = rawDecorations.find();
  if (all.length === 0) return rawDecorations;

  const kept: Decoration[] = [];
  for (const d of all) {
    const spec = d.spec as FindingSpec | undefined;
    const diag = spec?.diagnostic;
    if (!diag || !shouldSuppressDiagnostic(index, d.from, d.to, diag, ignoreSet, resolver, spec?.caption)) {
      kept.push(d);
    }
  }
  if (kept.length === all.length) return rawDecorations;
  return createDecorationSetByBlock(index, kept);
}

export function getDiagnosticsAtPos(
  state: EditorState,
  from: number,
  to = from,
): { from: number; to: number; diagnostic: EditorDiagnostic }[] {
  const pluginState = diagnosticsPluginKey.getState(state);
  if (!pluginState) return [];
  const found = pluginState.decorations.find(from, to);
  const out: { from: number; to: number; diagnostic: EditorDiagnostic }[] = [];
  for (const d of found) {
    const diag = (d.spec as { diagnostic?: EditorDiagnostic } | undefined)?.diagnostic;
    if (diag) {
      out.push({ from: d.from, to: d.to, diagnostic: diag });
    }
  }
  return out;
}

export function triggerQuickFixOnView(view: EditorView): boolean {
  const fn = quickFixHandlers.get(view);
  if (!fn) return false;
  fn();
  return true;
}

export interface DiagnosticsPluginOptions {
  getSourceMap?: () => SourceMap | null;
  getHostWs?: () => Record<string, WritingSystemOverride>;
  ignoreDiagnosticSourcesInVernacular?: readonly string[];
  isEditable?: () => boolean;
  getHover?: (mdOffset: number) => Promise<EditorHover | null> | EditorHover | null;
  onHoverCommand?: (commandUri: string) => void;
  getCodeActions?: (
    mdFrom: number,
    mdTo: number,
  ) => Promise<EditorCodeAction[]> | EditorCodeAction[];
  applyEdits?: (edits: TextChange[]) => boolean | void;
  runCodeAction?: (id: string) => void;
  /** A right-click on an underlined word opens its fixes in place of the browser's menu. */
  quickFixOnContextMenu?: boolean;
}

export function diagnosticsPlugin(options: DiagnosticsPluginOptions = {}): Plugin<DiagnosticsState> {
  return new Plugin<DiagnosticsState>({
    key: diagnosticsPluginKey,
    state: {
      init() {
        return {
          version: -1,
          rawDecorations: DecorationSet.empty,
          decorations: DecorationSet.empty,
          ignoreSources: normalizeIgnoreSources(options.ignoreDiagnosticSourcesInVernacular),
        };
      },
      apply(tr, prev, _oldState, newState) {
        const nextIgnore = tr.getMeta(setIgnoreDiagnosticSourcesMeta) as
          | readonly string[]
          | undefined;
        const ignoreChanged = nextIgnore !== undefined;
        const ignoreSources = ignoreChanged
          ? normalizeIgnoreSources(nextIgnore)
          : prev.ignoreSources;
        const hostWsChanged = tr.getMeta(setWritingSystemsMeta) !== undefined;

        const resolver =
          wsDecorationsPluginKey.getState(newState)?.resolver ??
          readResolverFromDoc(tr.doc, options.getHostWs?.());

        const payload = tr.getMeta(setDiagnosticsMeta) as SetDiagnosticsPayload | undefined;
        if (payload) {
          const index = buildTopBlockIndex(tr.doc);
          if (payload.version < prev.version) {
            const rawDecorations = tr.docChanged
              ? keepOnRedrawnGlosses(tr, prev.rawDecorations, prev.rawDecorations.map(tr.mapping, tr.doc))
              : prev.rawDecorations;
            return {
              version: prev.version,
              rawDecorations,
              decorations: filterDiagnosticDecorations(index, rawDecorations, ignoreSources, resolver),
              ignoreSources,
            };
          }
          const rawDecorations = buildRawDiagnosticsDecorations(index, payload);
          return {
            version: payload.version,
            rawDecorations,
            decorations: filterDiagnosticDecorations(index, rawDecorations, ignoreSources, resolver),
            ignoreSources,
          };
        }

        if (tr.docChanged || ignoreChanged || hostWsChanged) {
          const rawDecorations =
            tr.docChanged && prev.rawDecorations !== DecorationSet.empty
              ? keepOnRedrawnGlosses(tr, prev.rawDecorations, prev.rawDecorations.map(tr.mapping, tr.doc))
              : prev.rawDecorations;
          const index =
            rawDecorations !== DecorationSet.empty && ignoreSources.length > 0
              ? buildTopBlockIndex(tr.doc)
              : null;
          return {
            version: prev.version,
            rawDecorations,
            decorations: index
              ? filterDiagnosticDecorations(index, rawDecorations, ignoreSources, resolver)
              : rawDecorations,
            ignoreSources,
          };
        }

        return prev;
      },
    },
    props: {
      // ProseMirror calls this for a plain single click or tap, not after a drag; false leaves the caret to it.
      handleClick(view, pos, event) {
        clickHandlers.get(view)?.(pos, event);
        return false;
      },
      decorations(state) {
        return diagnosticsPluginKey.getState(state)?.decorations ?? null;
      },
      handleKeyDown(view, event) {
        if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key === '.') {
          if (options.isEditable && !options.isEditable()) return false;
          return triggerQuickFixOnView(view);
        }
        return false;
      },
    },
    view(editorView) {
      const doc = editorView.dom.ownerDocument;
      if (!doc || typeof doc.createElement !== 'function') {
        return {};
      }

      let hoverTimer: ReturnType<typeof setTimeout> | null = null;
      let leaveTimer: ReturnType<typeof setTimeout> | null = null;
      let tooltipHovered = false;
      let hoverSeq = 0;
      let actionSeq = 0;
      /** The request whose menu the hover it was asked from stays up for. */
      let heldFor = -1;
      const holding = () => heldFor === actionSeq;
      let tooltipEl: HTMLDivElement | null = null;
      let popoverEl: HTMLDivElement | null = null;
      let tooltipOverlay: FloatingOverlayHandle | null = null;
      let popoverOverlay: FloatingOverlayHandle | null = null;
      /** A menu asked for with the pointer, pending or open. It has not the keyboard, so writing closes it. */
      let pointerAsk: PointerAsk | null = null;
      let pointerTimer: ReturnType<typeof setTimeout> | null = null;
      /** Where the button or finger went down: a click that ends elsewhere was a drag. */
      let pressed: { x: number; y: number } | null = null;
      /** The document the latest menu was asked for. */
      let askedIn: PmNode | null = null;
      let askedSource: unknown;

      const clearLeaveTimer = () => {
        if (leaveTimer !== null) {
          clearTimeout(leaveTimer);
          leaveTimer = null;
        }
      };

      const clearHoverState = () => {
        if (hoverTimer !== null) {
          clearTimeout(hoverTimer);
          hoverTimer = null;
        }
        clearLeaveTimer();
        tooltipHovered = false;
        hoverSeq++;
      };

      const hideTooltip = () => {
        clearHoverState();
        tooltipOverlay?.close('programmatic');
      };

      /** The one record of "a menu is open": the quick-fix popover itself. No hover starts while it is. */
      const quickFixOpen = () => popoverOverlay?.isOpen() ?? false;

      const scheduleHideTooltip = () => {
        clearLeaveTimer();
        if (holding()) return;
        leaveTimer = setTimeout(() => {
          leaveTimer = null;
          if (!tooltipHovered) {
            hideTooltip();
          }
        }, 180);
      };

      const ensureTooltip = (): { el: HTMLDivElement; overlay: FloatingOverlayHandle } => {
        if (!tooltipEl || !tooltipOverlay) {
          tooltipEl = doc.createElement('div');
          tooltipEl.className = 'fwmd-tooltip';
          tooltipEl.setAttribute('role', 'tooltip');
          tooltipEl.addEventListener('mouseenter', () => {
            tooltipHovered = true;
            clearLeaveTimer();
          });
          tooltipEl.addEventListener('mouseleave', (e) => {
            tooltipHovered = false;
            const next = e.relatedTarget as Node | null;
            if (next && editorView.dom.contains(next)) return;
            scheduleHideTooltip();
          });
          doc.body.appendChild(tooltipEl);
          tooltipOverlay = createFloatingOverlay({
            doc,
            el: tooltipEl,
            gap: 8,
            blurTargets: [editorView.dom],
            onClose: (reason) => {
              clearHoverState();
              // Dismissing a hover that is waiting for its menu takes the request back.
              if (holding() && (reason === 'escape' || reason === 'outside-click')) actionSeq++;
            },
          });
        }
        return { el: tooltipEl, overlay: tooltipOverlay };
      };

      const ensurePopover = (): { el: HTMLDivElement; overlay: FloatingOverlayHandle } => {
        if (!popoverEl || !popoverOverlay) {
          popoverEl = doc.createElement('div');
          popoverEl.className = 'fwmd-quickfix-popover';
          popoverEl.setAttribute('role', 'menu');
          doc.body.appendChild(popoverEl);
          popoverOverlay = createFloatingOverlay({
            doc,
            el: popoverEl,
            gap: 16,
            blurTargets: [editorView.dom],
            onClose: () => {
              actionSeq++;
              pointerAsk = null;
              holdLinkPreview(editorView, false);
            },
          });
        }
        return { el: popoverEl, overlay: popoverOverlay };
      };

      const hidePopover = () => {
        actionSeq++;
        pointerAsk = null;
        if (pointerTimer !== null) clearTimeout(pointerTimer);
        pointerTimer = null;
        popoverOverlay?.close('programmatic');
      };

      /** True when the text or the caret is not what it was when the menu was asked for. */
      const moved = (at: EditorState) =>
        editorView.state.doc !== at.doc || !editorView.state.selection.eq(at.selection);

      /** Also true where the document looks the same but its source differs, which moves the offsets. */
      const sourceChanged = () => editorView.state.doc !== askedIn || options.getSourceMap?.() !== askedSource;

      const openQuickFix = async (
        pmFrom: number,
        pmTo: number,
        coords?: { x: number; y: number },
        fromHover = false,
        // Asked for with the pointer. A click shows nothing unless there is a fix.
        pointer?: PointerAsk,
        // A gloss finding's own source range, and the cell the menu was asked from.
        mds?: Range[],
        from?: CellPlace | null,
      ) => {
        if (options.isEditable && !options.isEditable()) return;
        if (!options.getCodeActions || !options.getSourceMap) return;
        const sm = options.getSourceMap();
        if (!sm) return;

        // Close any older menu before requesting a new one, so a fix from it cannot
        // apply its edit after the host drops that menu's pending commands (#246).
        popoverOverlay?.close('programmatic');
        const seq = ++actionSeq;
        pointerAsk = pointer ?? null;
        if (fromHover) {
          clearHoverState();
          heldFor = seq;
        } else if (!pointer) hideTooltip();
        const ranges = mds?.length ? mds : [sm.pmRangeToMd(pmFrom, pmTo)];
        askedIn = editorView.state.doc;
        askedSource = sm;
        let actions: EditorCodeAction[] | undefined;
        let failed = false;
        try {
          const replies = await Promise.all(ranges.map((r) => options.getCodeActions!(r.from, r.to)));
          // Two findings may be given the same fix.
          actions = [...new Map(replies.flat().map((a) => [JSON.stringify([a.title, a.id, a.edits]), a])).values()];
        } catch {
          failed = true;
        }
        // Its edits are offsets in the text it was asked for.
        if (seq !== actionSeq) return;
        if (sourceChanged()) {
          // A hover waiting for this menu is let go, or no other hover would open.
          if (heldFor === seq) {
            actionSeq++;
            hideTooltip();
          }
          return;
        }
        if (pointer && ((!pointer.menu && !actions?.length) || (options.isEditable && !options.isEditable()))) {
          pointerAsk = null;
          return;
        }

        const { el: pop, overlay } = ensurePopover();
        pop.textContent = '';
        if (!actions || actions.length === 0) {
          const empty = doc.createElement('div');
          empty.className = 'fwmd-quickfix-empty';
          const none = pointer ? 'No suggestions' : 'No code actions available';
          empty.textContent = failed ? 'Quick fixes could not be loaded' : none;
          pop.appendChild(empty);
        } else {
          for (const action of actions) {
            const btn = doc.createElement('button');
            btn.type = 'button';
            btn.className = 'fwmd-quickfix-item';
            btn.textContent = action.title;
            // Where a press does not focus a button (Safari), the editor's blur would close the menu before the click.
            btn.addEventListener('mousedown', (e) => e.preventDefault());
            btn.addEventListener('click', (e) => {
              e.preventDefault();
              e.stopPropagation();
              hidePopover();
              hideTooltip();
              const applied = options.applyEdits?.(action.edits);
              if (action.id !== undefined && applied !== false) options.runCodeAction?.(action.id);
              if (!from || !backToCell(from)) editorView.focus();
            });
            pop.appendChild(btn);
          }
        }

        const anchor = coords
          ? { left: coords.x, top: coords.y, right: coords.x, bottom: coords.y }
          : from?.cell.isConnected
            ? from.cell.getBoundingClientRect()
            : (() => {
              const c = editorView.coordsAtPos(pmFrom);
              return { left: c.left, top: c.top, right: c.right, bottom: c.bottom };
            })();
        // A hover may have started while the actions were being fetched.
        hideTooltip();
        holdLinkPreview(editorView, true);
        overlay.open(anchor);
      };

      /** Keeps the caret in the example after a fix, in the same cell even if it was drawn anew. */
      const backToCell = ({ cell, key, pos }: CellPlace): boolean => {
        if (doc.activeElement === cell && cell.isConnected) return true;
        const gloss = editorView.nodeDOM(pos) as Element | null;
        const next = gloss ? findGlossCellElement(gloss, key) : null;
        if (!next) return false;
        next.focus();
        doc.getSelection()?.selectAllChildren(next);
        doc.getSelection()?.collapseToEnd();
        return true;
      };

      const canPointerFix = () =>
        !!options.getCodeActions && !!options.getSourceMap && (!options.isEditable || options.isEditable());

      /** Opens the fixes of `word` once the browser has placed the caret, which it does after a tap's events. */
      const askByPointer = (word: Finding, menu: boolean, from?: CellPlace) => {
        const ask: PointerAsk = { word, menu };
        pointerAsk = ask;
        pointerTimer = setTimeout(() => {
          pointerTimer = null;
          if (!menu && !(from ? (doc.getSelection()?.isCollapsed ?? true) : editorView.state.selection.empty)) {
            pointerAsk = null;
            return;
          }
          ask.at = editorView.state;
          const mds = word.mds ?? (word.md ? [word.md] : undefined);
          void openQuickFix(word.from, word.to, undefined, false, ask, mds, from);
        }, 20);
      };

      clickHandlers.set(editorView, (pos, event) => {
        // A modified click leaves a menu alone: on macOS, Ctrl+click is the right-click that has just asked for one.
        if (event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
        // Before asking: an open menu's own outside click would take back what is asked for here.
        hidePopover();
        if (event.detail > 1 || !canPointerFix()) return;
        const word = underlinedAt(editorView, event.target as Element, pos);
        if (word) askByPointer(word, false);
      });

      /** The finding to fix for a pointer in a gloss cell; one that marks the whole block is not one. */
      const markedCellAt = (target: Element) => {
        const cell = cellAt(editorView, target);
        const word = cell && together(glossFindings(editorView, cell.cell, options.getSourceMap?.())?.inCell ?? []);
        return word ? { word, cell } : null;
      };

      const onPress = (e: MouseEvent) => {
        pressed = { x: e.clientX, y: e.clientY };
      };

      // ProseMirror leaves events in a gloss to its node view, so `handleClick` never hears of a cell.
      const onCellClick = (e: MouseEvent) => {
        const target = e.target as Element;
        if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
        if (!cellAt(editorView, target)) return;
        hidePopover();
        if (e.detail > 1 || !canPointerFix()) return;
        if (pressed && Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) > 4) return;
        const at = markedCellAt(target);
        if (at) askByPointer(at.word, false, at.cell);
      };

      const onFixContextMenu = (e: Event) => {
        if (!options.quickFixOnContextMenu || !canPointerFix()) return;
        const target = e.target as Element;
        const at = markedCellAt(target);
        const word = at?.word ?? underlinedAt(editorView, target);
        if (!word) return;
        e.preventDefault();
        hidePopover();
        askByPointer(word, true, at?.cell);
      };

      /** A press, or focus leaving, outside the menu takes back one that is still being fetched. */
      const dropPointerAsk = (e: Event) => {
        const next = (e.type === 'blur' ? (e as FocusEvent).relatedTarget : e.target) as Node | null;
        if (pointerAsk && !(next && popoverEl?.contains(next))) hidePopover();
      };

      // Ahead of the keymaps, so Escape closes the menu without also selecting the block.
      const onFixKeyDown = (e: KeyboardEvent) => {
        const inCell = !!cellAt(editorView, e.target as Element);
        // In a cell the key never reaches the plugin's own `handleKeyDown`.
        if (inCell && (e.metaKey || e.ctrlKey) && !e.altKey && e.key === '.') {
          if (options.isEditable && !options.isEditable()) return;
          e.preventDefault();
          e.stopPropagation();
          triggerQuickFixOnView(editorView);
          return;
        }
        // Or the cell's own Escape would take the keyboard out of it.
        if (inCell && e.key === 'Escape' && !pointerAsk && quickFixOpen()) {
          e.preventDefault();
          e.stopPropagation();
          hidePopover();
          return;
        }
        if (!pointerAsk || MODIFIER_KEYS.has(e.key)) return;
        if (e.key === 'Escape' && popoverOverlay?.isOpen()) {
          e.preventDefault();
          // Or it would close the link preview that comes back as the menu closes.
          e.stopPropagation();
        }
        hidePopover();
      };

      const onMouseMove = (e: MouseEvent) => {
        if (tooltipHovered || quickFixOpen() || holding()) return;
        clearLeaveTimer();
        if (hoverTimer !== null) clearTimeout(hoverTimer);
        const clientX = e.clientX;
        const clientY = e.clientY;
        const target = e.target as Element;
        const wholeBlock = target.closest?.(WHOLE_BLOCK);
        hoverTimer = setTimeout(async () => {
          hoverTimer = null;
          if (tooltipHovered) return;
          const seq = ++hoverSeq;
          const hit = editorView.posAtCoords({ left: clientX, top: clientY });
          if (!hit) {
            tooltipOverlay?.close('programmatic');
            return;
          }

          const gloss = glossAt(editorView, target) ? glossFindings(editorView, target, options.getSourceMap?.()) : null;
          let diags: Finding[] = getDiagnosticsAtPos(editorView.state, hit.pos, hit.pos);
          if (gloss) {
            // Those of the blocks around the example stay: only the example's own are told apart by cell.
            const own = glossAt(editorView, target)!.pos;
            diags = [...gloss.inCell, ...gloss.onBlock, ...diags.filter((d) => d.from !== own || d.to !== own + 1)];
          }
          const hovered = editorView.state.doc;
          const fixable = diags.filter((d) => !d.lost);
          let hoverInfo: EditorHover | null = null;
          // Over a whole block there is only the block's edge to ask about, which is not what is pointed at.
          if (options.getHover && options.getSourceMap && !wholeBlock) {
            const sm = options.getSourceMap();
            if (sm) {
              try {
                hoverInfo = await options.getHover(diags[0]?.md?.from ?? sm.pmToMd(hit.pos));
              } catch {
                hoverInfo = null;
              }
            }
          }
          if (seq !== hoverSeq || tooltipHovered) return;

          if (diags.length === 0 && !hoverInfo?.contents) {
            tooltipOverlay?.close('programmatic');
            return;
          }

          const { el: tip, overlay } = ensureTooltip();
          tip.textContent = '';

          for (const entry of diags) {
            const row = doc.createElement('div');
            row.className = `fwmd-tooltip-diag fwmd-tooltip-${entry.diagnostic.severity}`;
            const msg = doc.createElement('span');
            msg.textContent = entry.diagnostic.message;
            row.appendChild(msg);
            const srcLabel = entry.diagnostic.source?.trim();
            const codeLabel = entry.diagnostic.code?.trim();
            if (srcLabel || codeLabel) {
              const code = doc.createElement('span');
              code.className = 'fwmd-tooltip-code';
              code.textContent =
                srcLabel && codeLabel
                  ? ` [${srcLabel}: ${codeLabel}]`
                  : ` (${srcLabel || codeLabel})`;
              row.appendChild(code);
            }
            tip.appendChild(row);
          }

          if (hoverInfo?.contents) {
            const hoverEl = doc.createElement('div');
            hoverEl.className = 'fwmd-tooltip-hover';
            hoverEl.appendChild(
              renderHoverContent(doc, hoverInfo, (commandUri) => {
                hideTooltip();
                options.onHoverCommand?.(commandUri);
              }),
            );
            tip.appendChild(hoverEl);
          }

          if (fixable.length > 0 && options.getCodeActions && (!options.isEditable || options.isEditable())) {
            const fixBtn = doc.createElement('button');
            fixBtn.type = 'button';
            fixBtn.className = 'fwmd-tooltip-action';
            fixBtn.textContent = 'Quick Fix…';
            fixBtn.addEventListener('click', (ev) => {
              ev.preventDefault();
              ev.stopPropagation();
              // The hover is about the text as it was.
              if (editorView.state.doc !== hovered) return hideTooltip();
              const cell = cellAt(editorView, target);
              const inCell = gloss?.inCell.filter((d) => !d.lost) ?? [];
              const word = together(inCell) ?? fixable[0];
              const mds = word.mds ?? (word.md ? [word.md] : undefined);
              void openQuickFix(word.from, word.to, { x: clientX, y: clientY }, true, undefined, mds, cell);
            });
            tip.appendChild(fixBtn);
          }

          overlay.open({ left: clientX, top: clientY, right: clientX, bottom: clientY });
        }, 250);
      };

      const onMouseLeave = (e: MouseEvent) => {
        if (hoverTimer !== null) {
          clearTimeout(hoverTimer);
          hoverTimer = null;
        }
        const next = e.relatedTarget as Node | null;
        if (next && tooltipEl && tooltipEl.contains(next)) return;
        scheduleHideTooltip();
      };

      // A page is not told when the host's context menu closes (VS Code draws its own), so this only drops
      // the hover that is shown or pending; the next mouse move may start one. The hover's own menu keeps it.
      const onContextMenu = (e: Event) => {
        if (tooltipEl?.contains(e.target as Node | null)) return;
        hideTooltip();
      };

      doc.addEventListener('contextmenu', onContextMenu, true);
      doc.addEventListener('mousedown', dropPointerAsk, true);
      editorView.dom.addEventListener('blur', dropPointerAsk);
      editorView.dom.addEventListener('keydown', onFixKeyDown, true);
      editorView.dom.addEventListener('contextmenu', onFixContextMenu);
      editorView.dom.addEventListener('mousedown', onPress, true);
      editorView.dom.addEventListener('click', onCellClick);
      editorView.dom.addEventListener('mousemove', onMouseMove);
      editorView.dom.addEventListener('mouseleave', onMouseLeave);

      quickFixHandlers.set(editorView, () => {
        const cell = cellAt(editorView, doc.activeElement);
        const { from, to } = editorView.state.selection;
        const selected = editorView.state.doc.nodeAt(from)?.type.name === 'gloss_block';
        const dom = cell ? cell.cell : selected ? (editorView.nodeDOM(from) as Element | null) : null;
        const sm = options.getSourceMap?.();
        const at = dom ? glossFindings(editorView, dom, sm) : null;
        if (at) {
          const all = [...at.inCell, ...at.onBlock];
          let finding = together(at.inCell) ?? at.onBlock.find((d) => !d.lost);
          if (!finding && cell) {
            // Nothing is marked here: ask about the cell's own text.
            const body = glossBody(cell.raw);
            const own = spansForCell(cell.gloss, cell.key, body)[0];
            if (!own || !sm) return;
            const md = cellSourceRange(sm, cell.pos, body, own);
            if (!md) return;
            finding = { from: cell.pos, to: cell.pos + 1, md } as Finding;
          }
          // A finding that lost its words must not turn into a request about the whole example.
          if (!finding && all.length > 0) return;
          if (finding) {
            const mds = finding.mds ?? (finding.md ? [finding.md] : undefined);
            void openQuickFix(finding.from, finding.to, undefined, false, undefined, mds, cell);
            return;
          }
        }
        const diags = getDiagnosticsAtPos(editorView.state, from, to);
        const targetFrom = diags.length > 0 ? diags[0].from : from;
        const targetTo = diags.length > 0 ? diags[0].to : to;
        void openQuickFix(targetFrom, targetTo);
      });

      return {
        update() {
          if (quickFixOpen() && sourceChanged()) hidePopover();
          if (!pointerAsk) return;
          if ((pointerAsk.at && moved(pointerAsk.at)) || !stillMarked(editorView.state, pointerAsk.word)) hidePopover();
        },
        destroy() {
          quickFixHandlers.delete(editorView);
          clickHandlers.delete(editorView);
          doc.removeEventListener('mousedown', dropPointerAsk, true);
          editorView.dom.removeEventListener('blur', dropPointerAsk);
          editorView.dom.removeEventListener('keydown', onFixKeyDown, true);
          editorView.dom.removeEventListener('contextmenu', onFixContextMenu);
          editorView.dom.removeEventListener('mousedown', onPress, true);
          editorView.dom.removeEventListener('click', onCellClick);
          hideTooltip();
          hidePopover();
          doc.removeEventListener('contextmenu', onContextMenu, true);
          editorView.dom.removeEventListener('mousemove', onMouseMove);
          editorView.dom.removeEventListener('mouseleave', onMouseLeave);
          tooltipOverlay?.destroy();
          popoverOverlay?.destroy();
          tooltipOverlay = null;
          popoverOverlay = null;
          tooltipEl = null;
          popoverEl = null;
        },
      };
    },
  });
}
