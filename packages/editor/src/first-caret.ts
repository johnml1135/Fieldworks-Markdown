/** Where the caret starts, so that typing never replaces a block nobody chose. */
import type { Node as PmNode, ResolvedPos } from 'prosemirror-model';
import { NodeSelection, Selection } from 'prosemirror-state';
import { GapCursor } from 'prosemirror-gapcursor';

/**
 * Where to put the caret for a whole block at `from`..`to`, which a selection would let the next letter
 * replace: the end of the text before it; else a gap cursor before it, where Backspace removes nothing;
 * else the start of the text after it, or a gap cursor there. A gap cursor is used only where ProseMirror
 * allows one, as Undo and mapping turn any other into a selection of the block.
 */
export function caretBeside(doc: PmNode, from: number, to: number): Selection | null {
  const gap = (at: number) => {
    const $pos = doc.resolve(at);
    return validGap($pos) ? new GapCursor($pos) : null;
  };
  const type = doc.nodeAt(from)?.type.name;
  // A {...} line belongs to the block below it, so the caret goes there, or to the end: never between.
  if (type === 'attr_line') return Selection.findFrom(doc.resolve(to), 1, true) ?? gap(doc.content.size);
  // Nothing may be typed before front matter.
  const before = type === 'front_matter' ? null : from;
  return (
    Selection.findFrom(doc.resolve(from), -1, true) ??
    (before === null ? null : gap(before)) ??
    Selection.findFrom(doc.resolve(to), 1, true) ??
    gap(to)
  );
}

// Public in the package, though its types leave it out.
const validGap = (GapCursor as unknown as { valid($pos: ResolvedPos): boolean }).valid;

/** Null unless `selection` has such a block selected: a `{...}` line, raw HTML, an example or a rule. */
export function offLine(doc: PmNode, selection: Selection): Selection | null {
  if (!(selection instanceof NodeSelection) || !(selection.node.isBlock && selection.node.isAtom)) return null;
  return caretBeside(doc, selection.from, selection.to);
}
