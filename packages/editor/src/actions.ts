/**
 * Each editing action that has a key or a button of its own, written once. The keymap, the menus
 * (plugins/menu-actions.ts), the toolbar and the selection menu read it.
 */
import { redo, undo } from 'prosemirror-history';
import { keydownHandler } from 'prosemirror-keymap';
import type { MarkType } from 'prosemirror-model';
import { liftListItem, sinkListItem } from 'prosemirror-schema-list';
import { type Command, type EditorState, Plugin } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import {
  type ActiveBlockType,
  clearFormatting,
  exitWritingSystem,
  getActiveBlockType,
  insertGlossExample,
  insertHorizontalRule,
  isMarkActive,
  setHeading,
  setParagraph,
  toggleBlockquote,
  toggleBold,
  toggleBulletList,
  toggleCode,
  toggleCodeBlock,
  toggleItalic,
  toggleOrderedList,
  toggleStrike,
  toggleWritingSystem,
} from './commands.js';
import { openLinkFromKey } from './plugins/link-popover.js';
import { isMacPlatform } from './plugins/shortcut.js';
import { getActiveWritingSystemFromState } from './plugins/ws-decorations.js';
import { fwmdSchema } from './schema.js';

export interface EditorAction {
  /** Its id in menus and menu search. */
  id: string;
  title: string;
  /** ProseMirror key name, and a second one that does the same. */
  key?: string;
  alias?: string;
  /** A key everywhere but macOS, where menus show it instead of `key`. On macOS it types a character. */
  pcKey?: string;
  run?: Command;
  /** Only a list has a use for the key, so elsewhere it stays the host's, in a code block too. */
  listOnly?: boolean;
  isActive?: (state: EditorState) => boolean;
  /** How a button shows it: `aria` and `tip` where they are not the title, `orKey` a further key the tooltip names. */
  button?: { label: string; className?: string; aria?: string; tip?: string; orKey?: string };
}

/** An action that is a command, so a button or a key can run it. */
export type CommandAction = EditorAction & { run: Command };

const mark = (type: MarkType) => (state: EditorState) => isMarkActive(state, type);
const block = (type: ActiveBlockType) => (state: EditorState) => getActiveBlockType(state) === type;
const span = (via: 'v' | 'a') => (state: EditorState) => getActiveWritingSystemFromState(state)?.via === via;
/** Whether the nearest list around the caret is of this type. */
const list = (type: 'bullet_list' | 'ordered_list') => (state: EditorState) => {
  const { $from } = state.selection;
  for (let d = $from.depth; d >= 1; d--) {
    const name = $from.node(d).type.name;
    if (name === 'bullet_list' || name === 'ordered_list') return name === type;
  }
  return false;
};

const heading = (level: 1 | 2 | 3 | 4 | 5 | 6) => ({
  id: `fmt-h${level}`,
  title: `Heading ${level}`,
  key: `Mod-Alt-${level}`,
  run: setHeading(level),
  isActive: block(`heading${level}`),
});

export const ACTIONS = {
  bold: {
    id: 'fmt-bold', title: 'Bold', key: 'Mod-b', run: toggleBold(), isActive: mark(fwmdSchema.marks.strong),
    button: { label: 'B', className: 'fwmd-tb-bold' },
  },
  italic: {
    id: 'fmt-italic', title: 'Italic', key: 'Mod-i', run: toggleItalic(), isActive: mark(fwmdSchema.marks.em),
    button: { label: 'I', className: 'fwmd-tb-italic' },
  },
  strike: {
    id: 'fmt-strike', title: 'Strikethrough', key: 'Mod-Shift-x', pcKey: 'Alt-Shift-5', run: toggleStrike(), isActive: mark(fwmdSchema.marks.strike),
    button: { label: 'S', className: 'fwmd-tb-strike' },
  },
  code: {
    id: 'fmt-code', title: 'Inline code', key: 'Mod-`', run: toggleCode(), isActive: mark(fwmdSchema.marks.code),
    button: { label: '</>', className: 'fwmd-tb-mono' },
  },
  clear: { id: 'fmt-clear', title: 'Clear formatting', key: 'Mod-\\', run: clearFormatting() },
  /** Each menu opens the link box where it stands; `run` is for the key, which opens it at the selection. */
  link: {
    id: 'fmt-link', title: 'Link', key: 'Mod-k', run: openLinkFromKey, isActive: mark(fwmdSchema.marks.link),
    button: { label: 'Link', tip: 'Insert or edit link' },
  },
  paragraph: { id: 'fmt-paragraph', title: 'Paragraph', key: 'Mod-Alt-0', run: setParagraph(), isActive: block('paragraph') },
  h1: heading(1),
  h2: heading(2),
  h3: heading(3),
  h4: heading(4),
  h5: heading(5),
  h6: heading(6),
  quote: {
    id: 'fmt-quote', title: 'Quote', run: toggleBlockquote(), isActive: block('blockquote'),
    button: { label: '❝', aria: 'Blockquote', tip: 'Blockquote' },
  },
  codeBlock: { id: 'fmt-codeblock', title: 'Code block', run: toggleCodeBlock(), isActive: block('code_block') },
  bullet: {
    id: 'fmt-bullet', title: 'Bullet list', key: 'Mod-Shift-8', run: toggleBulletList(), isActive: list('bullet_list'),
    button: { label: '•' },
  },
  ordered: {
    id: 'fmt-ordered', title: 'Numbered list', key: 'Mod-Shift-7', alias: 'Mod-Shift-9', run: toggleOrderedList(), isActive: list('ordered_list'),
    button: { label: '1.' },
  },
  /** Beside Tab and Shift+Tab. Outside a list they do nothing, so the host has the key. */
  indent: { id: 'fmt-indent', title: 'Indent list item', key: 'Mod-]', listOnly: true, run: sinkListItem(fwmdSchema.nodes.list_item) },
  outdent: { id: 'fmt-outdent', title: 'Outdent list item', key: 'Mod-[', listOnly: true, run: liftListItem(fwmdSchema.nodes.list_item) },
  divider: {
    id: 'fmt-divider', title: 'Divider', run: insertHorizontalRule(),
    button: { label: '—', aria: 'Insert divider', tip: 'Insert divider (---)' },
  },
  undo: { id: 'fmt-undo', title: 'Undo', key: 'Mod-z', run: undo, button: { label: '↶' } },
  redo: { id: 'fmt-redo', title: 'Redo', key: 'Mod-y', alias: 'Mod-Shift-z', run: redo, button: { label: '↷' } },
  vernacular: {
    id: 'ws-vernacular', title: 'Vernacular', key: 'Mod-Alt-v', run: toggleWritingSystem({ via: 'v' }), isActive: span('v'),
    button: { label: 'V', aria: 'Vernacular writing system', tip: 'Vernacular span (.v)' },
  },
  analysis: {
    id: 'ws-analysis', title: 'Analysis', key: 'Mod-Alt-a', alias: 'Mod-Shift-a', run: toggleWritingSystem({ via: 'a' }), isActive: span('a'),
    button: { label: 'A', aria: 'Analysis writing system', tip: 'Analysis span (.a)' },
  },
  exitSpan: {
    id: 'ws-exit', title: 'Exit writing-system span', key: 'Mod-Shift-Space', run: exitWritingSystem(),
    button: { label: 'Plain', orKey: 'Esc' },
  },
  gloss: {
    id: 'ins-gloss', title: 'Insert interlinear example', key: 'Mod-Shift-g', run: insertGlossExample(),
    button: { label: 'Interlinear example' },
  },
} satisfies Record<string, EditorAction>;

/** The key as menus show it, `Mod+Shift+X`, which formatShortcut turns into the platform's. */
export function shortcutOf({ key, pcKey }: EditorAction): string | undefined {
  return ((!isMacPlatform() && pcKey) || key)?.split('-').map((part) => (part.length === 1 ? part.toUpperCase() : part)).join('+');
}

/** A button's tooltip, before formatShortcut. */
export function tooltipOf(action: EditorAction, tip = action.button?.tip ?? action.title): string {
  const shortcut = shortcutOf(action);
  const orKey = action.button?.orKey;
  return shortcut ? `${tip} (${shortcut}${orKey ? ` / ${orKey}` : ''})` : tip;
}

export function keyBindings(actions: readonly EditorAction[] = Object.values(ACTIONS)): Record<string, Command> {
  const mac = isMacPlatform();
  return Object.fromEntries(
    actions.flatMap(({ key, alias, pcKey, run }) =>
      run ? [key, alias, mac ? undefined : pcKey].flatMap((k) => (k ? [[k, run]] : [])) : [],
    ),
  );
}

/**
 * A keymap whose Ctrl+Alt shortcuts also work on a keyboard layout that is not Latin. Ctrl+Alt is also how
 * Windows reports AltGr, so nothing here may take a typed character: a key with `AltGraph` is left alone, and a
 * letter is read by its position only if it is not a Latin letter, a digit or a sign. Under Ctrl, a Latin letter
 * on a punctuation or digit key, such as the German ö or ß, is that letter and not the sign a US keyboard has there.
 */
export function keys(bindings: Record<string, Command>): Plugin {
  const handle = keydownHandler(bindings);
  return new Plugin({
    props: {
      handleKeyDown(view, event) {
        const { ctrlKey, altKey, metaKey, shiftKey, key, keyCode } = event;
        if ((ctrlKey || altKey) && event.getModifierState?.('AltGraph')) return false;
        const latin = /^\p{Script=Latin}$/u.test(key);
        const letterKey = keyCode >= 65 && keyCode <= 90;
        // Without a key code, prosemirror-keymap goes by the character alone.
        const byName = ctrlKey && !metaKey && latin && !letterKey;
        if (handle(view, byName ? ({ key, ctrlKey, altKey, metaKey, shiftKey } as KeyboardEvent) : event)) return true;
        // prosemirror-keymap does not look at the position of a key under Ctrl+Alt on Windows.
        if (!ctrlKey || !altKey || metaKey || shiftKey || key.length !== 1) return false;
        const digit = keyCode >= 48 && keyCode <= 57;
        const letter = letterKey && !/[\p{Script=Latin}\p{N}\p{P}\p{S}]/u.test(key);
        if (!digit && !letter) return false;
        const at = String.fromCharCode(keyCode).toLowerCase();
        return at !== key && handle(view, { key: at, keyCode, ctrlKey, altKey, metaKey, shiftKey } as KeyboardEvent);
      },
    },
  });
}

/** Whether this is a key of one of the actions, matched as `keys()` matches it, so never a typed character. */
export function isShortcut(event: KeyboardEvent, actions?: readonly EditorAction[]): boolean {
  const plugin = keys(Object.fromEntries(Object.keys(keyBindings(actions)).map((key) => [key, () => true])));
  // The commands above do not look at the view.
  return plugin.props.handleKeyDown?.call(plugin, {} as EditorView, event) === true;
}

/**
 * The key bindings that apply or remove inline marks. The editor and the nested picture
 * caption editor share them, so a mark shortcut works the same in both.
 */
export function markKeyBindings(): Record<string, Command> {
  const { bold, italic, strike, code, clear, vernacular, analysis, exitSpan } = ACTIONS;
  return keyBindings([bold, italic, strike, code, clear, vernacular, analysis, exitSpan]);
}
