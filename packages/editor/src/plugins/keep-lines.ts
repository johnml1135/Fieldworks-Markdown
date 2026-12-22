/** Keeps a `{...}`, whether a line or one that marks only a space, from being deleted by a key aimed at the text beside it. */
import { keymap } from 'prosemirror-keymap';
import { isHistoryTransaction } from 'prosemirror-history';
import { type Command, NodeSelection, Plugin, TextSelection } from 'prosemirror-state';
import { APPLY_EDITS_META } from '../meta.js';

/**
 * At the edge of a block with text, Backspace and Delete would remove the line beside it, which the
 * reader may not have noticed. They select it instead, so that the next press removes it on purpose.
 */
const selectLine =
  (dir: -1 | 1): Command =>
  (state, dispatch) => {
    const { selection } = state;
    if (!(selection instanceof TextSelection) || !selection.$cursor) return false;
    const $at = selection.$cursor;
    const near = dir < 0 ? $at.nodeBefore : $at.nodeAfter;
    if (near?.type.name === 'attr_space') {
      const from = dir < 0 ? $at.pos - near.nodeSize : $at.pos;
      dispatch?.(state.tr.setSelection(NodeSelection.create(state.doc, from)).scrollIntoView());
      return true;
    }
    if (!$at.depth || !$at.parent.content.size) return false;
    if ($at.parentOffset !== (dir < 0 ? 0 : $at.parent.content.size)) return false;
    const pos = dir < 0 ? $at.before() : $at.after();
    const $pos = state.doc.resolve(pos);
    const beside = dir < 0 ? $pos.nodeBefore : $pos.nodeAfter;
    if (beside?.type.name !== 'attr_line') return false;
    // An empty paragraph above the line, as Enter before the block leaves one, goes first.
    const above = dir < 0 ? state.doc.resolve(pos - beside.nodeSize).nodeBefore : null;
    if (above?.type.name === 'paragraph' && !above.content.size) {
      dispatch?.(state.tr.delete(pos - beside.nodeSize - above.nodeSize, pos - beside.nodeSize).scrollIntoView());
      return true;
    }
    dispatch?.(state.tr.setSelection(NodeSelection.create(state.doc, dir < 0 ? pos - beside.nodeSize : pos)).scrollIntoView());
    return true;
  };

export function keepLines() {
  const back = selectLine(-1);
  const forward = selectLine(1);
  return keymap({ Backspace: back, 'Mod-Backspace': back, Delete: forward, 'Mod-Delete': forward });
}

/**
 * A heading and a table cell are each written on one line, so a line break that a paste, a join or a change of
 * block type leaves in one is shown as the space the file gets.
 */
export function headingsOnOneLine(): Plugin {
  return new Plugin({
    appendTransaction(trs, _before, state) {
      if (!trs.some((t) => t.docChanged) || trs.some((t) => isHistoryTransaction(t) || t.getMeta(APPLY_EDITS_META))) return null;
      // only where this edit was: a heading loaded with a break is left until it is edited
      const breaks = new Set<number>();
      trs.forEach((t, i) => {
        const later = trs.slice(i + 1);
        t.mapping.maps.forEach((map, step) => {
          map.forEach((_from, _to, a, b) => {
            const onward = (pos: number, side: -1 | 1) =>
              later.reduce((at, next) => next.mapping.map(at, side), t.mapping.slice(step + 1).map(pos, side));
            state.doc.nodesBetween(onward(a, -1), onward(b, 1), (node, pos, parent) => {
              const oneLine = node.type.name === 'heading' || (node.isTextblock && /^table_(cell|header)$/.test(parent!.type.name));
              if (!oneLine) return !node.isTextblock;
              node.forEach((child, offset) => {
                if (child.type.name === 'hard_break') breaks.add(pos + 1 + offset);
              });
              return false;
            });
          });
        });
      });
      if (!breaks.size) return null;
      const tr = state.tr;
      // a space takes the place of the break, so the other positions stay
      for (const pos of breaks) tr.replaceWith(pos, pos + 1, state.schema.text(' ', state.doc.nodeAt(pos)!.marks));
      return tr;
    },
  });
}
