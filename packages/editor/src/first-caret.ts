/** Where the caret goes, so that the editor never selects a block the writer did not choose. */
import type { Node as PmNode } from 'prosemirror-model';
import { NodeSelection, Selection } from 'prosemirror-state';
import { GapCursor } from 'prosemirror-gapcursor';

/**
 * Null unless `selection` has a block without text selected. Otherwise the first text after the block, or,
 * with no text there, the gap at the end, where typing makes a new paragraph.
 */
export function offLine(doc: PmNode, selection: Selection): Selection | null {
  if (!(selection instanceof NodeSelection) || !selection.node.isBlock || !selection.node.isAtom) return null;
  return afterNode(doc, selection);
}

/** A caret after a selected node: in the first text there, or in the gap at the end. */
function afterNode(doc: PmNode, selection: NodeSelection): Selection {
  return Selection.findFrom(doc.resolve(selection.to), 1, true) ?? new GapCursor(doc.resolve(doc.content.size));
}
