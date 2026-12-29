/** Keeps the block with the caret laid out. */
import { Plugin } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';

/**
 * `content-visibility: auto` leaves a new block out until the next frame, and Chromium then loses a
 * composition started in it, whose text comes twice. So the block with the caret is never left out.
 */
export function caretBlock(): Plugin {
  return new Plugin({
    props: {
      decorations({ doc, selection: { $head } }) {
        if (!$head.depth) return null;
        return DecorationSet.create(doc, [Decoration.node($head.before(1), $head.after(1), { class: 'fwmd-caret-block' })]);
      },
    },
  });
}
