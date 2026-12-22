import type { Node as PmNode } from 'prosemirror-model';
import { Plugin } from 'prosemirror-state';
import { isHistoryTransaction } from 'prosemirror-history';
import { ReplaceStep } from 'prosemirror-transform';
import { APPLY_EDITS_META } from '../meta.js';
import { fwmdSchema } from '../schema.js';

/**
 * A footnote definition is source, so it is not joined with other text: where a selection that ran from a
 * paragraph into a definition, or out of one, is deleted or typed over, what is left of each stays apart.
 */
export function noteJoinsPlugin(): Plugin {
  return new Plugin({
    appendTransaction(trs, _old, state) {
      // Text that arrives from outside already says what the blocks are.
      if (trs.some((t) => t.getMeta(APPLY_EDITS_META))) return null;
      let tr = null;
      for (const [t, done] of trs.entries()) {
        if (!done.docChanged || isHistoryTransaction(done)) continue;
        for (const [i, step] of done.steps.entries()) {
          if (!(step instanceof ReplaceStep)) continue;
          const before = done.docs[i];
          const from = before.resolve(step.from).parent;
          const $to = before.resolve(step.to);
          const to: PmNode = $to.parent;
          if (from === to || !from.isTextblock || !to.isTextblock) continue;
          if (from.type !== fwmdSchema.nodes.note_def && to.type !== fwmdSchema.nodes.note_def) continue;
          // Where what was left of the second block now begins.
          let at = step.from + step.slice.size;
          for (const map of done.mapping.maps.slice(i + 1)) at = map.map(at, -1);
          for (const later of trs.slice(t + 1)) at = later.mapping.map(at, -1);
          if (tr) at = tr.mapping.map(at, -1);
          const $at = (tr ?? state).doc.resolve(at);
          if (!$at.parent.isTextblock || $at.parentOffset === $at.parent.content.size) continue;
          tr = (tr ?? state.tr).split(at, 1, [{ type: to.type, attrs: to.attrs }]);
        }
      }
      return tr;
    },
  });
}
