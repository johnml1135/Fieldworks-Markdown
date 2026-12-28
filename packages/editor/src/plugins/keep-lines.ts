/** Keeps blocks from being removed by input aimed elsewhere: a key at the text beside one, or typing over a selected one. */
import { keydownHandler, keymap } from 'prosemirror-keymap';
import { type Command, type EditorState, NodeSelection, Plugin, Selection, TextSelection, type Transaction } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { offLine } from '../first-caret.js';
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
    // Front matter is often out of sight, and Backspace would remove it: only an empty paragraph below it goes,
    // while the body has another block.
    if (beside?.type.name === 'front_matter') {
      if (!$at.parent.content.size && state.doc.childCount > 2) {
        const tr = state.tr.delete(pos, $at.after());
        dispatch?.(tr.setSelection(Selection.near(tr.doc.resolve(pos), 1)).scrollIntoView());
      }
      return true;
    }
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

/** The selected block, if one is: a whole block selected, however it came to be, that input would replace. */
const selectedBlock = ({ selection }: EditorState): NodeSelection | null =>
  selection instanceof NodeSelection && selection.node.isBlock && selection.node.isAtom ? selection : null;

/**
 * Moves the caret to where input aimed at a selected block goes: a new paragraph after it, or after what holds
 * it where no paragraph may stand there. Nothing may go between a `{...}` line and the block it marks, so from
 * a line the caret goes to the text after it.
 */
function besideBlock(state: EditorState): Transaction | null {
  const selection = selectedBlock(state);
  if (!selection) return null;
  const off = offLine(state.doc, selection);
  if (off) return state.tr.setSelection(off);
  const paragraph = state.schema.nodes.paragraph;
  let $at = selection.$to;
  while (!$at.parent.canReplaceWith($at.index(), $at.index(), paragraph)) $at = state.doc.resolve($at.after());
  const tr = state.tr.insert($at.pos, paragraph.create());
  return tr.setSelection(TextSelection.create(tr.doc, $at.pos + 1));
}

/**
 * Typing, composing, pasting and Shift+Enter never replace a selected block: they go into a new paragraph
 * after it. Backspace, Delete and Cut still remove it.
 */
export function keepBlocks(): Plugin {
  const move = (view: EditorView) => {
    const tr = view.editable ? besideBlock(view.state) : null;
    if (tr) view.dispatch(tr.scrollIntoView());
    // ProseMirror then carries on at the new caret.
    return false;
  };
  const insert = (view: EditorView, text: string) => {
    const tr = !view.editable || /[\r\n]/.test(text) ? null : besideBlock(view.state);
    // In one step with its paragraph, so that one Undo takes both.
    if (tr) view.dispatch(tr.insertText(text).scrollIntoView());
    return !!tr;
  };
  const shiftEnter = keydownHandler({
    'Shift-Enter': (state, dispatch) => {
      const tr = besideBlock(state);
      if (tr) dispatch?.(tr.scrollIntoView());
      return !!tr;
    },
  });
  return new Plugin({
    props: {
      handleDOMEvents: {
        keydown(view, event) {
          // 229 is a key an input method takes. The caret has to move before it starts to compose: moving it
          // under a composition already started leaves the composed text twice.
          if (event.keyCode === 229) move(view);
          // A character is put in here, not at keypress: by then Chromium can have moved the caret from a
          // selected example to the start of the text. AltGr arrives as Ctrl+Alt.
          const typed =
            [...event.key].length === 1 &&
            (event.getModifierState('AltGraph') || !(event.ctrlKey || event.metaKey)) &&
            insert(view, event.key);
          if (!typed && !(view.editable && shiftEnter(view, event))) return false;
          event.preventDefault();
          return true;
        },
        // Text with no key press, as from an emoji picker or dictation.
        beforeinput(view, event) {
          const { inputType, data } = event as InputEvent;
          if (!/^insert(Text|ReplacementText)$/.test(inputType) || !data || !insert(view, data)) return false;
          event.preventDefault();
          return true;
        },
        compositionstart: move,
        paste: (view, { clipboardData }) =>
          !!(clipboardData?.getData('text/plain') || clipboardData?.getData('text/html')) && move(view),
      },
    },
  });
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
