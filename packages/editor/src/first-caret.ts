/** Where the caret starts, so that typing never replaces a block nobody chose. */
import type { Node as PmNode } from 'prosemirror-model';
import { NodeSelection, Selection } from 'prosemirror-state';
import { GapCursor } from 'prosemirror-gapcursor';

/**
 * Null unless `selection` has a whole block selected that the next letter would replace: a `{...}` line, raw
 * HTML, an example or a rule. Otherwise the first text after it, or, with no text there, the gap at the end,
 * where typing makes a new paragraph.
 */
export function offLine(doc: PmNode, selection: Selection): Selection | null {
  if (!(selection instanceof NodeSelection) || !(selection.node.isBlock && selection.node.isAtom)) return null;
  return afterNode(doc, selection);
}

/** A caret after a selected node: in the first text there, or in the gap at the end. */
function afterNode(doc: PmNode, selection: NodeSelection): Selection {
  return Selection.findFrom(doc.resolve(selection.to), 1, true) ?? new GapCursor(doc.resolve(doc.content.size));
}
