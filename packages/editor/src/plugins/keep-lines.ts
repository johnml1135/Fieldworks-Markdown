/** Keeps a `{...}`, whether a line or one that marks only a space, from being deleted by a key aimed at the text beside it. */
import { keymap } from 'prosemirror-keymap';
import { type Command, NodeSelection, TextSelection } from 'prosemirror-state';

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
