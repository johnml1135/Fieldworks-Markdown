/**
 * Shared transaction guards and step-map range propagation for invariant plugins.
 */
import { isHistoryTransaction } from 'prosemirror-history';
import type { Node as PmNode } from 'prosemirror-model';
import type { Transaction } from 'prosemirror-state';
import { Mapping, ReplaceStep, type Step } from 'prosemirror-transform';
import { SourceStep } from '../history-source.js';
import { APPLY_EDITS_META } from '../meta.js';

export type Range = [number, number];

export interface ChangedRange {
  from: number;
  to: number;
  /** Nothing was replaced: typed or pasted text. */
  added: boolean;
  /** Something before the step was replaced or deleted. */
  removed: boolean;
}

export interface StepEntry {
  step: Step;
  /** The document immediately before `step`. */
  doc: PmNode;
  tr: Transaction;
  /** Maps positions in `doc` backward to before the first transaction. */
  back: Mapping;
  /** Maps positions immediately after `step` forward to after the last transaction. */
  forth: Mapping;
}

export interface InvariantGuardOptions {
  /** Also skip when any transaction contains only `SourceStep`s (or no steps). */
  ignoreSourceOnly?: boolean;
}

/**
 * Whether invariant plugins should skip `trs`: no document change, a history undo/redo, or a
 * document load (`APPLY_EDITS_META`).
 */
export function skipInvariantTransactions(
  trs: readonly Transaction[],
  options?: InvariantGuardOptions,
): boolean {
  if (!trs.some((t) => t.docChanged) || trs.some((t) => isHistoryTransaction(t) || t.getMeta(APPLY_EDITS_META))) {
    return true;
  }
  return !!options?.ignoreSourceOnly && trs.some((t) => t.steps.every((s) => s instanceof SourceStep));
}

/** Whether any transaction in `trs` replaces the entire document in a single step. */
export const isFullReload = (trs: readonly Transaction[]): boolean =>
  trs.some((t) => t.steps.some((s, i) => s instanceof ReplaceStep && s.from === 0 && s.to === t.docs[i].content.size));

/** Sorts and merges overlapping or adjacent `[from, to]` ranges. */
export function mergeRanges(ranges: readonly Range[]): Range[] {
  const out: Range[] = [];
  for (const [from, to] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

/**
 * Where what a step reaches ends: a join, or a list or section taken apart, takes everything
 * left in the second node with it, not only what borders the step.
 */
export function stepReach(doc: PmNode, from: number, to: number): number {
  const $to = doc.resolve(to);
  const shared = $to.sharedDepth(from);
  return to > from && $to.depth > shared ? $to.end(shared + 1) : to;
}

/** Every step across `trs` paired with the mappings before and after it. */
export function mapSteps(trs: readonly Transaction[]): StepEntry[] {
  const all = new Mapping();
  for (const tr of trs) all.appendMapping(tr.mapping);
  const out: StepEntry[] = [];
  let offset = 0;
  for (const tr of trs) {
    tr.steps.forEach((step, i) => {
      out.push({
        step,
        doc: tr.docs[i],
        tr,
        back: all.slice(0, offset + i).invert(),
        forth: all.slice(offset + i + 1),
      });
    });
    offset += tr.steps.length;
  }
  return out;
}

/**
 * Step-map ranges across `trs` in step order, mapped forward into `newState.doc` and clamped to
 * its bounds.
 */
export function changedStepRanges(trs: readonly Transaction[], newState: { doc: PmNode }): ChangedRange[] {
  const max = newState.doc.content.size;
  const clamp = (pos: number) => Math.max(0, Math.min(max, pos));
  const out: ChangedRange[] = [];
  for (const { step, forth } of mapSteps(trs)) {
    step.getMap().forEach((oldStart, oldEnd, newStart, newEnd) => {
      out.push({
        from: clamp(forth.map(newStart, -1)),
        to: clamp(forth.map(newEnd, 1)),
        added: oldStart === oldEnd && newEnd > newStart,
        removed: oldEnd > oldStart,
      });
    });
  }
  return out;
}

/**
 * Merged ranges in `newState.doc` touched by `trs`, clamped to `[0, newState.doc.content.size]`.
 */
export function changedRanges(trs: readonly Transaction[], newState: { doc: PmNode }): Range[] {
  return mergeRanges(changedStepRanges(trs, newState).map((r) => [r.from, r.to]));
}

/**
 * Merged ranges in the document before `trs[0]` touched by `trs`, expanded to enclosing block ends
 * when a step crosses block boundaries.
 */
export function changedOldRanges(trs: readonly Transaction[]): Range[] {
  const out: Range[] = [];
  for (const { step, doc, back } of mapSteps(trs)) {
    step.getMap().forEach((from, to) => {
      const end = stepReach(doc, from, to);
      out.push([back.map(from, -1), back.map(end, 1)]);
    });
  }
  return mergeRanges(out);
}
