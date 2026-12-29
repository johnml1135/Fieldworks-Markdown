// The keyboard in a gloss cell, a picture's caption or another box inside a block. ProseMirror's selection is
// then where the caret last was in the text, so an action of the menus must not go by it.
import { type Command, type EditorState, Selection, TextSelection, type Transaction } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { fwmdSchema } from './schema.js';
import { keyboardElement } from './view-state.js';

/**
 * Shows a button as disabled, or not. Not by `disabled`: a click on such a button takes the keyboard out of the
 * field, and the next one would act on the text.
 */
export function setBlocked(button: HTMLButtonElement, blocked: boolean): void {
  if (blocked) button.setAttribute('aria-disabled', 'true');
  else button.removeAttribute('aria-disabled');
}

export const isBlocked = (button: Element): boolean => button.getAttribute('aria-disabled') === 'true';

export interface Field {
  /** What `fieldAt` takes to find the same block again after it is redrawn. */
  element: Element;
  /** Where the block that holds the field starts. */
  block: number;
}

/** The field that `element` is or is in; null when it is the document's own text or outside the editor. */
export function fieldAt(view: EditorView, element: Element | null = keyboardElement(view)): Field | null {
  if (!element || element === view.dom) return null;
  // The toolbar's front matter box is outside `view.dom`, and stands for the block at the start.
  if (element.matches('.fwmd-meta-textarea') && view.dom.closest('.fwmd-editor')?.contains(element)) return { element, block: 0 };
  if (!view.dom.contains(element)) return null;
  let found: Field | null = null;
  view.state.doc.descendants((node, pos) => {
    if (node.isText) return false;
    const dom = view.nodeDOM(pos);
    if (!dom?.contains(element)) return false;
    // A picture is inside a block of text, and that is the block.
    if (!node.isInline) found = { element: dom as Element, block: pos };
    else if (found) found.element = dom as Element;
    return true;
  });
  return found;
}

/**
 * Runs `command` in a new empty line after the block at `block`, as one step to undo. It goes below a whole
 * table, as a table cell holds one line, and below any enclosing block that `outside` names.
 */
export function afterBlock(block: number, command: Command, outside?: (node: EditorState['doc']) => boolean): Command {
  return (state, dispatch, view) => {
    const node = state.doc.nodeAt(block);
    if (!node) return false;
    const $block = state.doc.resolve(block);
    let at = block + node.nodeSize;
    for (let d = 1; d <= $block.depth; d++) {
      const parent = $block.node(d);
      if (parent.type === fwmdSchema.nodes.table || outside?.(parent)) {
        at = $block.after(d);
        break;
      }
    }
    const tr: Transaction = state.tr.insert(at, fwmdSchema.nodes.paragraph.create());
    tr.setSelection(TextSelection.create(tr.doc, at + 1));
    const made = state.apply(tr);
    return command(
      made,
      dispatch &&
        ((next) => {
          for (const step of next.steps) tr.step(step);
          tr.setSelection(Selection.fromJSON(tr.doc, next.selection.toJSON()));
          dispatch(tr.scrollIntoView());
        }),
      view,
    );
  };
}
