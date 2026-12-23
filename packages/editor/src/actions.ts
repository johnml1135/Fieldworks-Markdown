/**
 * Each editing action that has a key or a button of its own, written once. The keymap, the menus
 * (plugins/menu-actions.ts), the toolbar and the selection menu read it.
 */
import { redo, undo } from 'prosemirror-history';
import type { MarkType } from 'prosemirror-model';
import type { Command, EditorState } from 'prosemirror-state';
import {
  type ActiveBlockType,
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
import { getActiveWritingSystemFromState } from './plugins/ws-decorations.js';
import { fwmdSchema } from './schema.js';

export interface EditorAction {
  /** Its id in menus and menu search. */
  id: string;
  title: string;
  /** ProseMirror key name, and a second one that does the same. */
  key?: string;
  alias?: string;
  run?: Command;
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

const heading = (level: 1 | 2 | 3 | 4) => ({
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
    id: 'fmt-strike', title: 'Strikethrough', key: 'Mod-Shift-x', run: toggleStrike(), isActive: mark(fwmdSchema.marks.strike),
    button: { label: 'S', className: 'fwmd-tb-strike' },
  },
  code: {
    id: 'fmt-code', title: 'Inline code', key: 'Mod-`', run: toggleCode(), isActive: mark(fwmdSchema.marks.code),
    button: { label: '</>', className: 'fwmd-tb-mono' },
  },
  /** Each menu opens the link box where it stands, so there is no command. */
  link: {
    id: 'fmt-link', title: 'Link', isActive: mark(fwmdSchema.marks.link),
    button: { label: 'Link', tip: 'Insert or edit link' },
  },
  paragraph: { id: 'fmt-paragraph', title: 'Paragraph', key: 'Mod-Alt-0', run: setParagraph(), isActive: block('paragraph') },
  h1: heading(1),
  h2: heading(2),
  h3: heading(3),
  h4: heading(4),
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
    id: 'fmt-ordered', title: 'Numbered list', key: 'Mod-Shift-9', run: toggleOrderedList(), isActive: list('ordered_list'),
    button: { label: '1.' },
  },
  divider: {
    id: 'fmt-divider', title: 'Divider', run: insertHorizontalRule(),
    button: { label: '—', aria: 'Insert divider', tip: 'Insert divider (---)' },
  },
  undo: { id: 'fmt-undo', title: 'Undo', key: 'Mod-z', run: undo, button: { label: '↶' } },
  redo: { id: 'fmt-redo', title: 'Redo', key: 'Mod-y', alias: 'Mod-Shift-z', run: redo, button: { label: '↷' } },
  vernacular: {
    id: 'ws-vernacular', title: 'Vernacular', key: 'Mod-Shift-v', run: toggleWritingSystem({ via: 'v' }), isActive: span('v'),
    button: { label: 'V', aria: 'Vernacular writing system', tip: 'Vernacular span (.v)' },
  },
  analysis: {
    id: 'ws-analysis', title: 'Analysis', key: 'Mod-Shift-a', run: toggleWritingSystem({ via: 'a' }), isActive: span('a'),
    button: { label: 'A', aria: 'Analysis writing system', tip: 'Analysis span (.a)' },
  },
  exitSpan: {
    id: 'ws-exit', title: 'Exit writing-system span', key: 'Mod-Shift-Space', run: exitWritingSystem(),
    button: { label: 'Plain', orKey: 'Esc' },
  },
  gloss: {
    id: 'ins-gloss', title: 'Insert interlinear gloss', key: 'Mod-Shift-g', run: insertGlossExample(),
    button: { label: 'Gloss' },
  },
} satisfies Record<string, EditorAction>;

/** The key as menus show it, `Mod+Shift+X`, which formatShortcut turns into the platform's. */
export function shortcutOf({ key }: EditorAction): string | undefined {
  return key?.split('-').map((part) => (part.length === 1 ? part.toUpperCase() : part)).join('+');
}

/** A button's tooltip, before formatShortcut. */
export function tooltipOf(action: EditorAction, tip = action.button?.tip ?? action.title): string {
  const shortcut = shortcutOf(action);
  const orKey = action.button?.orKey;
  return shortcut ? `${tip} (${shortcut}${orKey ? ` / ${orKey}` : ''})` : tip;
}

export function keyBindings(actions: readonly EditorAction[] = Object.values(ACTIONS)): Record<string, Command> {
  return Object.fromEntries(
    actions.flatMap(({ key, alias, run }) => (run ? [key, alias].flatMap((k) => (k ? [[k, run]] : [])) : [])),
  );
}

/**
 * The key bindings that apply or remove inline marks. The editor and the nested picture
 * caption editor share them, so a mark shortcut works the same in both.
 */
export function markKeyBindings(): Record<string, Command> {
  const { bold, italic, strike, code, vernacular, analysis, exitSpan } = ACTIONS;
  return keyBindings([bold, italic, strike, code, vernacular, analysis, exitSpan]);
}
