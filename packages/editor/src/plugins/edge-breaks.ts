/**
 * A line break at the start or end of a paragraph cannot be written. It stays while the caret is in the
 * paragraph, so that the line can be typed on, and is not shown once the caret is elsewhere.
 */
import type { Node as PmNode } from 'prosemirror-model';
import { type EditorState, Plugin } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';

/** Whether a part of a paragraph is something the file holds by itself. */
export const says = (node: PmNode): boolean => node.type.name !== 'hard_break' && !(node.isText && !/[^ \t]/.test(node.text!));

function edgeBreaks(state: EditorState): DecorationSet {
  const decorations: Decoration[] = [];
  const { $from, $to } = state.selection;
  state.doc.descendants((node, pos) => {
    if (node.type.name !== 'paragraph') return true;
    const end = pos + node.nodeSize;
    if ($from.pos < end && $to.pos > pos) return false;
    let first = -1;
    let last = -1;
    node.forEach((child, _offset, i) => {
      if (!says(child)) return;
      if (first < 0) first = i;
      last = i;
    });
    // A paragraph of nothing but breaks is not written at all, and stays as the place it is.
    if (first < 0) return false;
    node.forEach((child, offset, i) => {
      if (child.type.name !== 'hard_break' || (i > first && i < last)) return;
      decorations.push(Decoration.node(pos + 1 + offset, pos + 2 + offset, { class: 'fwmd-unsaved-break' }));
    });
    return false;
  });
  return DecorationSet.create(state.doc, decorations);
}

export function edgeBreaksPlugin(): Plugin {
  return new Plugin({ props: { decorations: edgeBreaks } });
}
