/** Where the caret goes, so that the editor never selects a block the writer did not choose. */
import type { Node as PmNode } from 'prosemirror-model';
import { NodeSelection, Selection } from 'prosemirror-state';
import { GapCursor } from 'prosemirror-gapcursor';

/**
 * Null unless `selection` has a block without text selected. Otherwise the first text after the block, footnote
 * definitions aside, or, with none there, the gap at the end, where typing makes a new paragraph.
 */
export function offLine(doc: PmNode, selection: Selection): Selection | null {
  if (!(selection instanceof NodeSelection) || !selection.node.isBlock || !selection.node.isAtom) return null;
  return caretFrom(doc, selection.to);
}

/** Where the caret goes in a file just opened: at its start, else in the first text that will do. */
export function openingCaret(doc: PmNode): Selection {
  const start = Selection.atStart(doc);
  return offLine(doc, start) ?? (inNote(start) ? caretFrom(doc, 0) : start);
}

/** A footnote definition is edited as its source, so a letter at its start would break its label. */
export const isNote = (node: PmNode): boolean => node.type.name === 'note_def';
const inNote = (selection: Selection): boolean => isNote(selection.$head.parent);
export const atNoteStart = (selection: Selection): boolean => inNote(selection) && !selection.$head.parentOffset;

/** A caret in the first text from `pos` on that is not a footnote definition, or in the gap at the end. */
export function caretFrom(doc: PmNode, pos: number): Selection {
  let found = Selection.findFrom(doc.resolve(pos), 1, true);
  while (found && inNote(found)) found = Selection.findFrom(doc.resolve(found.$head.after()), 1, true);
  return found ?? new GapCursor(doc.resolve(doc.content.size));
}
