import { type EditorState, Plugin, PluginKey } from 'prosemirror-state';

/** Set on a transaction that loads a parsed text: the text is already known, and the host owns it. */
export const APPLY_EDITS_META = 'fwmd-apply-edits';

/** The text of the blocks a transaction inserts, where they were just read from source. */
export const SOURCE_HINTS_META = 'fwmd-source-hints';

const loads = new PluginKey<number>('fwmd-loads');

/** Counts the texts loaded into the editor, so that menus opened on the old text can close. */
export const loadCountPlugin = (): Plugin<number> =>
  new Plugin({
    key: loads,
    state: { init: () => 0, apply: (tr, count) => (tr.getMeta(APPLY_EDITS_META) ? count + 1 : count) },
  });

export const loadedSince = (state: EditorState, prev: EditorState): boolean => loads.getState(state) !== loads.getState(prev);
