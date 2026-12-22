import { redo, undo } from 'prosemirror-history';
import type { Command, EditorState, Transaction } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import {
  addColumnAfter,
  addColumnBefore,
  addRowAfter,
  addRowBefore,
  deleteColumn,
  deleteRow,
  deleteTable,
  exitWritingSystem,
  getActiveBlockType,
  getAvailableWritingSystems,
  insertExampleGroup,
  insertGlossExample,
  insertHorizontalRule,
  insertLanguageSection,
  insertTable,
  isInTable,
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
} from '../commands.js';
import { canInsertFootnote, insertFootnote } from '../footnotes.js';
import type { EditorMode, WritingSystemOverride } from '../host.js';
import { getMetaFromState, wsDecorationsPluginKey } from './ws-decorations.js';

export type MenuActionCategory =
  | 'Formatting'
  | 'Writing Systems'
  | 'Insert'
  | 'Table'
  | 'View'
  | 'Document';

export interface SlashActionMeta {
  id: string;
  title?: string;
  description: string;
  keywords?: readonly string[];
  group: 'Basic' | 'Linguistics' | 'Blocks';
  order: number;
  command?: Command;
}

export interface MenuAction {
  id: string;
  title: string;
  category: MenuActionCategory;
  shortcut?: string;
  keywords?: readonly string[];
  enabled?: boolean;
  active?: boolean;
  menuGroup?: 'block' | 'table' | 'section';
  slash?: SlashActionMeta;
  command?: Command;
  run: () => void;
}

export interface MenuActionContext {
  state: EditorState;
  dispatch: (tr: Transaction) => void;
  view?: EditorView;
  hostWs?: Record<string, WritingSystemOverride>;
  mode: EditorMode;
  setMode: (mode: EditorMode) => void;
  toggleFormatRow: () => void;
  toggleMetaDrawer: () => void;
  openLink?: () => void;
  /** The keyboard is in a gloss cell, a caption or a field, not in the document's text. */
  inField?: boolean;
}

export function buildMenuActions(ctx: MenuActionContext): MenuAction[] {
  const { state, dispatch, view, mode } = ctx;
  const isRichOrCurrent = mode !== 'source';
  const meta = getMetaFromState(state);
  const overrides = ctx.hostWs ?? wsDecorationsPluginKey.getState(state)?.hostWs;
  const availableWs = getAvailableWritingSystems(meta, overrides);
  const inTable = isRichOrCurrent && isInTable(state);
  const activeBlock = isRichOrCurrent ? getActiveBlockType(state) : null;

  // The other views do not show the place where the note would be typed.
  const footnote = mode === 'rich' && !ctx.inField && (view?.editable ?? true) && canInsertFootnote(state);

  const runPm = (cmd: Command) => {
    cmd(state, dispatch, view);
    view?.focus();
  };

  const pmAction = (
    def: Omit<MenuAction, 'run' | 'command'> & { command: Command },
  ): MenuAction => ({
    ...def,
    run: () => runPm(def.command),
  });

  const actions: MenuAction[] = [
    // Formatting
    pmAction({
      id: 'fmt-bold',
      title: 'Bold',
      category: 'Formatting',
      shortcut: 'Mod+B',
      keywords: ['strong', 'weight'],
      enabled: isRichOrCurrent,
      command: toggleBold(),
    }),
    pmAction({
      id: 'fmt-italic',
      title: 'Italic',
      category: 'Formatting',
      shortcut: 'Mod+I',
      keywords: ['em', 'emphasis'],
      enabled: isRichOrCurrent,
      command: toggleItalic(),
    }),
    pmAction({
      id: 'fmt-strike',
      title: 'Strikethrough',
      category: 'Formatting',
      shortcut: 'Mod+Shift+X',
      keywords: ['strike', 'del'],
      enabled: isRichOrCurrent,
      command: toggleStrike(),
    }),
    pmAction({
      id: 'fmt-code',
      title: 'Inline code',
      category: 'Formatting',
      shortcut: 'Mod+`',
      keywords: ['code', 'monospace'],
      enabled: isRichOrCurrent,
      command: toggleCode(),
    }),
    ...(ctx.openLink
      ? [
          {
            id: 'fmt-link',
            title: 'Link',
            category: 'Formatting' as const,
            keywords: ['url', 'href', 'lexicon'],
            enabled: isRichOrCurrent,
            run: () => ctx.openLink?.(),
          },
        ]
      : []),
    pmAction({
      id: 'fmt-paragraph',
      title: 'Paragraph',
      category: 'Formatting',
      shortcut: 'Mod+Alt+0',
      keywords: ['text', 'body', 'normal'],
      enabled: isRichOrCurrent,
      active: activeBlock === 'paragraph',
      menuGroup: 'block',
      slash: {
        id: 'paragraph',
        description: 'Plain body text',
        keywords: ['p', 'text', 'plain', 'paragraph'],
        group: 'Basic',
        order: 4,
      },
      command: setParagraph(),
    }),
    pmAction({
      id: 'fmt-h1',
      title: 'Heading 1',
      category: 'Formatting',
      shortcut: 'Mod+Alt+1',
      keywords: ['h1', 'title'],
      enabled: isRichOrCurrent,
      active: activeBlock === 'heading1',
      menuGroup: 'block',
      slash: {
        id: 'heading1',
        description: 'Large section heading',
        keywords: ['h1', '#', 'title', 'heading'],
        group: 'Basic',
        order: 1,
      },
      command: setHeading(1),
    }),
    pmAction({
      id: 'fmt-h2',
      title: 'Heading 2',
      category: 'Formatting',
      shortcut: 'Mod+Alt+2',
      keywords: ['h2', 'subtitle'],
      enabled: isRichOrCurrent,
      active: activeBlock === 'heading2',
      menuGroup: 'block',
      slash: {
        id: 'heading2',
        description: 'Medium section heading',
        keywords: ['h2', '##', 'subtitle', 'heading'],
        group: 'Basic',
        order: 2,
      },
      command: setHeading(2),
    }),
    pmAction({
      id: 'fmt-h3',
      title: 'Heading 3',
      category: 'Formatting',
      shortcut: 'Mod+Alt+3',
      keywords: ['h3'],
      enabled: isRichOrCurrent,
      active: activeBlock === 'heading3',
      menuGroup: 'block',
      slash: {
        id: 'heading3',
        description: 'Small section heading',
        keywords: ['h3', '###', 'heading'],
        group: 'Basic',
        order: 3,
      },
      command: setHeading(3),
    }),
    pmAction({
      id: 'fmt-h4',
      title: 'Heading 4',
      category: 'Formatting',
      shortcut: 'Mod+Alt+4',
      keywords: ['h4'],
      enabled: isRichOrCurrent,
      active: activeBlock === 'heading4',
      menuGroup: 'block',
      command: setHeading(4),
    }),
    pmAction({
      id: 'fmt-quote',
      title: 'Quote',
      category: 'Formatting',
      keywords: ['blockquote', '>'],
      enabled: isRichOrCurrent,
      active: activeBlock === 'blockquote',
      menuGroup: 'block',
      slash: {
        id: 'blockquote',
        title: 'Blockquote',
        description: 'Quoted passage',
        keywords: ['quote', 'blockquote', '>'],
        group: 'Blocks',
        order: 12,
      },
      command: toggleBlockquote(),
    }),
    pmAction({
      id: 'fmt-codeblock',
      title: 'Code block',
      category: 'Formatting',
      keywords: ['pre', 'fence', 'motif'],
      enabled: isRichOrCurrent,
      active: activeBlock === 'code_block',
      menuGroup: 'block',
      slash: {
        id: 'code_block',
        description: 'Fenced code or Motif query block',
        keywords: ['code', 'pre', 'fence', 'motif', '```'],
        group: 'Blocks',
        order: 14,
      },
      command: toggleCodeBlock(),
    }),
    pmAction({
      id: 'fmt-bullet',
      title: 'Bullet list',
      category: 'Formatting',
      shortcut: 'Mod+Shift+8',
      keywords: ['ul', 'list', 'unordered'],
      enabled: isRichOrCurrent,
      slash: {
        id: 'bullet_list',
        description: 'Unordered list',
        keywords: ['ul', 'list', 'bullet', '-'],
        group: 'Basic',
        order: 5,
      },
      command: toggleBulletList(),
    }),
    pmAction({
      id: 'fmt-ordered',
      title: 'Numbered list',
      category: 'Formatting',
      shortcut: 'Mod+Shift+9',
      keywords: ['ol', 'ordered', 'list'],
      enabled: isRichOrCurrent,
      slash: {
        id: 'ordered_list',
        description: 'Ordered list',
        keywords: ['ol', 'list', 'numbered', 'ordered', '1.'],
        group: 'Basic',
        order: 6,
      },
      command: toggleOrderedList(),
    }),
    pmAction({
      id: 'fmt-divider',
      title: 'Divider',
      category: 'Formatting',
      keywords: ['hr', 'horizontal rule', '---'],
      enabled: isRichOrCurrent,
      slash: {
        id: 'divider',
        description: 'Horizontal rule (---)',
        keywords: ['hr', 'rule', 'divider', 'line', '---'],
        group: 'Blocks',
        order: 13,
      },
      command: insertHorizontalRule(),
    }),
    pmAction({
      id: 'fmt-undo',
      title: 'Undo',
      category: 'Formatting',
      shortcut: 'Mod+Z',
      enabled: isRichOrCurrent && undo(state),
      command: undo,
    }),
    pmAction({
      id: 'fmt-redo',
      title: 'Redo',
      category: 'Formatting',
      shortcut: 'Mod+Y',
      enabled: isRichOrCurrent && redo(state),
      command: redo,
    }),
    {
      id: 'fmt-row-toggle',
      title: 'Toggle formatting row',
      category: 'Formatting',
      keywords: ['aa', 'toolbar', 'options'],
      enabled: isRichOrCurrent,
      run: () => ctx.toggleFormatRow(),
    },

    // Writing systems
    pmAction({
      id: 'ws-vernacular',
      title: 'Vernacular',
      category: 'Writing Systems',
      shortcut: 'Mod+Shift+V',
      keywords: ['.v', 'language', 'span'],
      enabled: isRichOrCurrent,
      command: toggleWritingSystem({ via: 'v' }),
    }),
    pmAction({
      id: 'ws-analysis',
      title: 'Analysis',
      category: 'Writing Systems',
      shortcut: 'Mod+Shift+A',
      keywords: ['.a', 'language', 'span'],
      enabled: isRichOrCurrent,
      command: toggleWritingSystem({ via: 'a' }),
    }),
  ];

  for (const ws of availableWs) {
    const label = ws.name ? `${ws.name} (${ws.tag})` : ws.tag;
    actions.push(
      pmAction({
        id: `ws-lang-${ws.tag}`,
        title: `Writing system: ${label}`,
        category: 'Writing Systems',
        keywords: ['language', 'span', ws.tag, ...(ws.name ? [ws.name] : [])],
        enabled: isRichOrCurrent,
        command: toggleWritingSystem(ws.via ? { via: ws.via } : { lang: ws.tag }),
      }),
    );
  }

  actions.push(
    pmAction({
      id: 'ws-exit',
      title: 'Exit writing-system span',
      category: 'Writing Systems',
      shortcut: 'Mod+Shift+Space',
      keywords: ['plain', 'exit', 'leave', 'esc'],
      enabled: isRichOrCurrent,
      command: exitWritingSystem(),
    }),
  );

  // Insert & Table
  actions.push(
    pmAction({
      id: 'ins-table',
      title: 'Insert 3×3 table',
      category: 'Table',
      keywords: ['table', 'grid'],
      enabled: isRichOrCurrent,
      menuGroup: 'table',
      slash: {
        id: 'table',
        title: 'Table',
        description: 'Insert 3×3 Markdown table',
        keywords: ['table', 'grid', '3x3', 'pipe'],
        group: 'Blocks',
        order: 7,
      },
      command: insertTable(3, 3),
    }),
  );

  if (inTable) {
    actions.push(
      pmAction({
        id: 'tbl-row-above',
        title: '+ Row above',
        category: 'Table',
        keywords: ['table', 'row', 'add', 'insert'],
        enabled: true,
        menuGroup: 'table',
        command: addRowBefore,
      }),
      pmAction({
        id: 'tbl-row-below',
        title: '+ Row below',
        category: 'Table',
        keywords: ['table', 'row', 'add', 'insert'],
        enabled: true,
        menuGroup: 'table',
        command: addRowAfter,
      }),
      pmAction({
        id: 'tbl-row-del',
        title: 'Delete row',
        category: 'Table',
        keywords: ['table', 'row', 'remove'],
        enabled: true,
        menuGroup: 'table',
        command: deleteRow,
      }),
      pmAction({
        id: 'tbl-col-left',
        title: '+ Col left',
        category: 'Table',
        keywords: ['table', 'column', 'col', 'add', 'insert'],
        enabled: true,
        menuGroup: 'table',
        command: addColumnBefore,
      }),
      pmAction({
        id: 'tbl-col-right',
        title: '+ Col right',
        category: 'Table',
        keywords: ['table', 'column', 'col', 'add', 'insert'],
        enabled: true,
        menuGroup: 'table',
        command: addColumnAfter,
      }),
      pmAction({
        id: 'tbl-col-del',
        title: 'Delete col',
        category: 'Table',
        keywords: ['table', 'column', 'col', 'remove'],
        enabled: true,
        menuGroup: 'table',
        command: deleteColumn,
      }),
      pmAction({
        id: 'tbl-delete',
        title: 'Delete table',
        category: 'Table',
        keywords: ['table', 'remove'],
        enabled: true,
        menuGroup: 'table',
        command: deleteTable,
      }),
    );
  }

  actions.push(
    pmAction({
      id: 'ins-footnote',
      title: 'Insert footnote',
      category: 'Insert',
      keywords: ['footnote', 'note', 'reference', '[^'],
      enabled: footnote,
      ...(footnote
        ? {
            slash: {
              id: 'footnote',
              description: 'A numbered note at the end of the document',
              keywords: ['footnote', 'note', 'reference', '[^'],
              group: 'Basic' as const,
              order: 6.5,
            },
          }
        : {}),
      command: insertFootnote,
    }),
    pmAction({
      id: 'ins-gloss',
      title: 'Insert interlinear gloss',
      category: 'Insert',
      shortcut: 'Mod+Shift+G',
      keywords: ['gloss', 'interlinear', 'flex', 'tx', 'mb', 'ge'],
      enabled: isRichOrCurrent,
      slash: {
        id: 'gloss',
        title: 'Interlinear gloss',
        description: 'FLEx-style interlinear gloss block (\\tx, \\mb, \\ge)',
        keywords: ['gloss', 'interlinear', 'flex', 'tx', 'mb', 'ge', 'example'],
        group: 'Linguistics',
        order: 8,
      },
      command: insertGlossExample(),
    }),
    pmAction({
      id: 'ins-example-group',
      title: 'Example group (:::)',
      category: 'Insert',
      keywords: ['example', 'group', 'subexample', 'insert', ':::'],
      enabled: isRichOrCurrent,
      menuGroup: 'section',
      slash: {
        id: 'example_group',
        title: 'Example group',
        description: 'Numbered sub-example group (::: {.example})',
        keywords: ['example', 'group', 'subexample', ':::', 'a', 'b'],
        group: 'Linguistics',
        order: 9,
      },
      command: insertExampleGroup(),
    }),
    pmAction({
      id: 'ins-section-v',
      title: 'Language section: Vernacular (.v)',
      category: 'Insert',
      keywords: ['section', 'div', 'vernacular', 'insert', '.v'],
      enabled: isRichOrCurrent,
      menuGroup: 'section',
      slash: {
        id: 'section_v',
        title: 'Language section (Vernacular .v)',
        description: 'Fenced section using document vernacular language',
        keywords: ['language', 'section', 'div', 'vernacular', '.v', ':::'],
        group: 'Linguistics',
        order: 10,
      },
      command: insertLanguageSection({ via: 'v' }),
    }),
    pmAction({
      id: 'ins-section-a',
      title: 'Language section: Analysis (.a)',
      category: 'Insert',
      keywords: ['section', 'div', 'analysis', 'insert', '.a'],
      enabled: isRichOrCurrent,
      menuGroup: 'section',
      command: insertLanguageSection({ via: 'a' }),
    }),
  );

  for (const ws of availableWs) {
    const label = ws.name ? `${ws.name} (${ws.tag})` : ws.tag;
    actions.push(
      pmAction({
        id: `ins-section-${ws.tag}`,
        title: `Language section: ${label}`,
        category: 'Insert',
        keywords: ['section', 'div', 'language', 'insert', ws.tag, ...(ws.name ? [ws.name] : [])],
        enabled: isRichOrCurrent,
        menuGroup: 'section',
        ...(ws.via !== 'v'
          ? {
              slash: {
                id: `section_lang_${ws.tag}`,
                description: `Fenced section in ${ws.tag}${ws.direction === 'rtl' ? ' (RTL)' : ''}`,
                keywords: ['language', 'section', 'div', ws.tag, ...(ws.name ? [ws.name] : [])],
                group: 'Linguistics',
                order: 11,
                command: insertLanguageSection(ws.via ? { via: ws.via } : { lang: ws.tag }),
              },
            }
          : {}),
        command: insertLanguageSection({ lang: ws.tag }),
      }),
    );
  }

  // View & Document
  actions.push(
    {
      id: 'view-rich',
      title: 'View: Rich (WYSIWYG)',
      category: 'View',
      keywords: ['mode', 'wysiwyg', 'rich'],
      enabled: true,
      run: () => ctx.setMode('rich'),
    },
    {
      id: 'view-current',
      title: 'View: Current paragraph Markdown',
      category: 'View',
      keywords: ['mode', 'current', 'markdown', 'block'],
      enabled: true,
      run: () => ctx.setMode('current'),
    },
    {
      id: 'view-source',
      title: 'View: Full Markdown source',
      category: 'View',
      keywords: ['mode', 'source', 'markdown', 'raw'],
      enabled: true,
      run: () => ctx.setMode('source'),
    },
    {
      id: 'doc-meta',
      title: 'Toggle metadata',
      category: 'Document',
      keywords: ['front matter', 'yaml', 'meta', 'fwmd'],
      enabled: isRichOrCurrent,
      run: () => ctx.toggleMetaDrawer(),
    },
  );

  return actions;
}

export function filterMenuActions(actions: readonly MenuAction[], query: string): MenuAction[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const enabled = actions.filter((a) => a.enabled !== false);
  if (tokens.length === 0) return enabled;

  return enabled.filter((a) => {
    const haystack = [
      a.title,
      a.category,
      a.shortcut ?? '',
      ...(a.keywords ?? []),
    ]
      .join(' ')
      .toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  });
}
