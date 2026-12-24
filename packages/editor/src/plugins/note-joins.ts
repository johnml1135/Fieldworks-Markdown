import type { Node as PmNode } from 'prosemirror-model';
import { Plugin } from 'prosemirror-state';
import { ReplaceStep } from 'prosemirror-transform';
import { fwmdSchema } from '../schema.js';
import { mapSteps, skipInvariantTransactions } from './changed-ranges.js';

/**
 * A footnote definition is source, so it is not joined with other text: where a selection that ran from a
 * paragraph into a definition, or out of one, is deleted or typed over, what is left of each stays apart.
 */
export function noteJoinsPlugin(): Plugin {
  return new Plugin({
    appendTransaction(trs, _old, state) {
      // Text that arrives from outside already says what the blocks are.
      if (skipInvariantTransactions(trs)) return null;
      let tr = null;
      for (const { step, doc: before, forth } of mapSteps(trs)) {
        if (!(step instanceof ReplaceStep)) continue;
        const from = before.resolve(step.from).parent;
        const $to = before.resolve(step.to);
        const to: PmNode = $to.parent;
        if (from === to || !from.isTextblock || !to.isTextblock) continue;
        if (from.type !== fwmdSchema.nodes.note_def && to.type !== fwmdSchema.nodes.note_def) continue;
        // Where what was left of the second block now begins.
        let at = forth.map(step.from + step.slice.size, -1);
        if (tr) at = tr.mapping.map(at, -1);
        const $at = (tr ?? state).doc.resolve(at);
        if (!$at.parent.isTextblock || $at.parentOffset === $at.parent.content.size) continue;
        tr = (tr ?? state.tr).split(at, 1, [{ type: to.type, attrs: to.attrs }]);
      }
      return tr;
    },
  });
}
