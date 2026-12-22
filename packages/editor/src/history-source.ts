/**
 * Keeps the text in the undo history. The Markdown of a block is not a function of its node (`*a*` and
 * `_a_` are the same node), so each history event records how the text changed, as a step that does
 * nothing to the document. Undoing and redoing apply these, and give back exactly the earlier text.
 */
import type { Node as PmNode } from 'prosemirror-model';
import { Step, StepMap, StepResult } from 'prosemirror-transform';
import type { BlockOrigin } from './parse.js';
import type { TextState } from './serialize.js';

interface SourceChange {
  at: number;
  before: readonly BlockOrigin[];
  after: readonly BlockOrigin[];
  from: Omit<TextState, 'blocks'>;
  to: Omit<TextState, 'blocks'>;
}

const sameOrigin = (a: BlockOrigin, b: BlockOrigin): boolean => a.raw === b.raw && a.sepBefore === b.sepBefore;

export class SourceStep extends Step {
  private constructor(private readonly change: SourceChange) {
    super();
  }

  /** The step that records going from `prev` to `next`, or null when the text stays the same. */
  static between(prev: TextState, next: TextState): SourceStep | null {
    const a = prev.blocks;
    const b = next.blocks;
    let at = 0;
    while (at < a.length && at < b.length && sameOrigin(a[at], b[at])) at++;
    let end = 0;
    while (end < a.length - at && end < b.length - at && sameOrigin(a[a.length - 1 - end], b[b.length - 1 - end])) end++;
    const { blocks: _a, ...from } = prev;
    const { blocks: _b, ...to } = next;
    const unchanged =
      a.length === b.length && at === a.length && from.trailingSep === to.trailingSep && from.text === to.text;
    return unchanged ? null : new SourceStep({ at, before: a.slice(at, a.length - end), after: b.slice(at, b.length - end), from, to });
  }

  /** The text state this step leads to from `state`. */
  applyTo(state: TextState): TextState {
    const { at, before, after, to } = this.change;
    const blocks = [...state.blocks];
    blocks.splice(at, before.length, ...after);
    return { ...to, blocks };
  }

  apply(doc: PmNode): StepResult {
    return StepResult.ok(doc);
  }

  getMap(): StepMap {
    return StepMap.empty;
  }

  invert(): SourceStep {
    const { at, before, after, from, to } = this.change;
    return new SourceStep({ at, before: after, after: before, from: to, to: from });
  }

  map(): SourceStep {
    return this;
  }

  toJSON(): { stepType: string } {
    return { stepType: 'fwmdSource' };
  }
}
