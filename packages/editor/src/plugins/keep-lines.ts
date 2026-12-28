/** Keeps a `{...}`, raw HTML, an example and front matter from being deleted by a key aimed at the text beside them. */
import { keymap } from 'prosemirror-keymap';
import { type Command, NodeSelection, Plugin, TextSelection } from 'prosemirror-state';
import { changedRanges, skipInvariantTransactions } from './changed-ranges.js';

/** The blocks that one key at the edge of the text beside them must not remove. */
const KEPT = new Set(['attr_line', 'raw_html_block', 'gloss_block']);

/**
 * At the edge of a block with text, Backspace and Delete would remove the block beside it, a `{...}` line
 * the reader may not have noticed or all of an example. They select it instead, so that the next press
 * removes it on purpose.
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
    if (!$at.depth) return false;
    if ($at.parentOffset !== (dir < 0 ? 0 : $at.parent.content.size)) return false;
    const pos = dir < 0 ? $at.before() : $at.after();
    const $pos = state.doc.resolve(pos);
    const beside = dir < 0 ? $pos.nodeBefore : $pos.nodeAfter;
    // Front matter cannot be selected, and is often out of sight: the key does nothing.
    if (beside?.type.name === 'front_matter') return true;
    if (!$at.parent.content.size || !beside || !KEPT.has(beside.type.name)) return false;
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
      if (skipInvariantTransactions(trs)) return null;
      // only where this edit was: a heading loaded with a break is left until it is edited
      const breaks = new Set<number>();
      for (const [from, to] of changedRanges(trs, state)) {
        state.doc.nodesBetween(from, to, (node, pos, parent) => {
          const oneLine = node.type.name === 'heading' || (node.isTextblock && /^table_(cell|header)$/.test(parent!.type.name));
          if (!oneLine) return !node.isTextblock;
          node.forEach((child, offset) => {
            if (child.type.name === 'hard_break') breaks.add(pos + 1 + offset);
          });
          return false;
        });
      }
      if (!breaks.size) return null;
      const tr = state.tr;
      // a space takes the place of the break, so the other positions stay
      for (const pos of breaks) tr.replaceWith(pos, pos + 1, state.schema.text(' ', state.doc.nodeAt(pos)!.marks));
      return tr;
    },
  });
}
