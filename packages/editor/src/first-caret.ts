/** Where the caret starts, so that typing never replaces a `{...}` line nobody chose. */
import type { Node as PmNode } from 'prosemirror-model';
import { NodeSelection, Selection } from 'prosemirror-state';
import { GapCursor } from 'prosemirror-gapcursor';

/**
 * Null unless `selection` has a `{...}` line selected. Otherwise the first text after the line, or,
 * with no text there, the gap at the end, where typing makes a new paragraph.
 */
export function offLine(doc: PmNode, selection: Selection): Selection | null {
  if (!(selection instanceof NodeSelection) || selection.node.type.name !== 'attr_line') return null;
  return Selection.findFrom(doc.resolve(selection.to), 1, true) ?? new GapCursor(doc.resolve(doc.content.size));
}
