import type { Command, EditorState, Transaction } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { ACTIONS, type CommandAction, shortcutOf } from '../actions.js';
import {
  addColumnAfter,
  addColumnBefore,
  addRowAfter,
  addRowBefore,
  deleteColumn,
  deleteRow,
  deleteTable,
  getAvailableWritingSystems,
  insertExampleGroup,
  insertLanguageSection,
  insertTable,
  isInTable,
  isMarkAllowedAtSelection,
  toggleWritingSystem,
} from '../commands.js';
import { afterBlock } from '../field.js';
import { canInsertFootnote, insertFootnote } from '../footnotes.js';
import type { WritingSystemOverride } from '../host.js';
import { displayNameForTag } from '../ws-label.js';
import { getMetaDefaults } from '../ws-resolve.js';
import { isExampleDiv } from './example-numbers.js';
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

export type MenuGroup = 'block' | 'table' | 'section';

export interface MenuAction {
  id: string;
  title: string;
  category: MenuActionCategory;
  shortcut?: string;
  keywords?: readonly string[];
  enabled?: boolean;
  /** Listed, but shown disabled: it would act on the text, and the keyboard is elsewhere. */
  blocked?: boolean;
  active?: boolean;
  menuGroup?: MenuGroup;
  slash?: SlashActionMeta;
  command?: Command;
  run: () => void;
}

export interface MenuActionContext {
  state: EditorState;
  dispatch: (tr: Transaction) => void;
  view?: EditorView;
  hostWs?: Record<string, WritingSystemOverride>;
  /** Opens the source in the host's text editor; absent, there is no Source action. */
  openSource?: () => void;
  toggleFormatRow?: () => void;
  toggleMetaDrawer: () => void;
  openLink?: () => void;
  /**
   * Where the block starts that has the keyboard in a gloss cell, a caption or a field of its own. A new
   * block then goes after it, and what acts on the text is `blocked`. -1 is the settings box of a document without
   * front matter: a new block then goes at the start.
   */
  fieldBlock?: number;
}

/** What has no use for the text's caret, so a field leaves it as it is. */
const ANYWHERE = new Set(['fmt-undo', 'fmt-redo', 'fmt-row-toggle', 'view-source', 'doc-meta']);
/** What adds a block, besides the language sections. */
const NEW_BLOCK = new Set(['fmt-codeblock', 'fmt-divider', 'ins-table', 'ins-gloss', 'ins-example-group']);

export function buildMenuActions(ctx: MenuActionContext): MenuAction[] {
  const { state, dispatch, view } = ctx;
  const meta = getMetaFromState(state);
  const overrides = ctx.hostWs ?? wsDecorationsPluginKey.getState(state)?.hostWs;
  const availableWs = getAvailableWritingSystems(meta, overrides);
  const field = ctx.fieldBlock;
  const inTable = field === undefined && isInTable(state);

  const footnote = field === undefined && (view?.editable ?? true) && canInsertFootnote(state);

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

  /** An action of the shared table, with what only the menus say about it. */
  const shared = (
    action: CommandAction,
    category: MenuActionCategory,
    extra: Partial<Omit<MenuAction, 'run' | 'command'>>,
  ): MenuAction => {
    const shortcut = shortcutOf(action);
    return pmAction({
      id: action.id,
      title: action.title,
      category,
      ...(shortcut ? { shortcut } : {}),
      ...(extra.menuGroup === 'block' ? { active: action.isActive?.(state) } : {}),
      ...extra,
      command: action.run,
    });
  };

  const actions: MenuAction[] = [
    // Formatting
    shared(ACTIONS.bold, 'Formatting', { keywords: ['strong', 'weight'] }),
    shared(ACTIONS.italic, 'Formatting', { keywords: ['em', 'emphasis'] }),
    shared(ACTIONS.strike, 'Formatting', { keywords: ['strike', 'del'] }),
    shared(ACTIONS.code, 'Formatting', { keywords: ['code', 'monospace'] }),
    shared(ACTIONS.clear, 'Formatting', { keywords: ['plain', 'remove', 'format'] }),
    ...(ctx.openLink
      ? [
          {
            id: ACTIONS.link.id,
            title: ACTIONS.link.title,
            category: 'Formatting' as const,
            shortcut: shortcutOf(ACTIONS.link),
            keywords: ['url', 'href', 'lexicon'],
            enabled: Boolean(
              state.schema.marks.link && isMarkAllowedAtSelection(state, state.schema.marks.link),
            ),
            run: () => ctx.openLink?.(),
          },
        ]
      : []),
    shared(ACTIONS.paragraph, 'Formatting', {
      keywords: ['text', 'body', 'normal'],
      menuGroup: 'block',
      slash: {
        id: 'paragraph',
        description: 'Plain body text',
        keywords: ['p', 'text', 'plain', 'paragraph'],
        group: 'Basic',
        order: 4,
      },
    }),
    shared(ACTIONS.h1, 'Formatting', {
      keywords: ['h1', 'title'],
      menuGroup: 'block',
      slash: {
        id: 'heading1',
        description: 'Large section heading',
        keywords: ['h1', '#', 'title', 'heading'],
        group: 'Basic',
        order: 1,
      },
    }),
    shared(ACTIONS.h2, 'Formatting', {
      keywords: ['h2', 'subtitle'],
      menuGroup: 'block',
      slash: {
        id: 'heading2',
        description: 'Medium section heading',
        keywords: ['h2', '##', 'subtitle', 'heading'],
        group: 'Basic',
        order: 2,
      },
    }),
    shared(ACTIONS.h3, 'Formatting', {
      keywords: ['h3'],
      menuGroup: 'block',
      slash: {
        id: 'heading3',
        description: 'Small section heading',
        keywords: ['h3', '###', 'heading'],
        group: 'Basic',
        order: 3,
      },
    }),
    shared(ACTIONS.h4, 'Formatting', {
      keywords: ['h4'],
      menuGroup: 'block',
    }),
    shared(ACTIONS.quote, 'Formatting', {
      keywords: ['blockquote', '>'],
      menuGroup: 'block',
      slash: {
        id: 'blockquote',
        title: 'Blockquote',
        description: 'Quoted passage',
        keywords: ['quote', 'blockquote', '>'],
        group: 'Blocks',
        order: 12,
      },
    }),
    shared(ACTIONS.codeBlock, 'Formatting', {
      keywords: ['pre', 'fence', 'motif'],
      menuGroup: 'block',
      slash: {
        id: 'code_block',
        description: 'Fenced code or Motif query block',
        keywords: ['code', 'pre', 'fence', 'motif', '```'],
        group: 'Blocks',
        order: 14,
      },
    }),
    shared(ACTIONS.bullet, 'Formatting', {
      keywords: ['ul', 'list', 'unordered'],
      slash: {
        id: 'bullet_list',
        description: 'Unordered list',
        keywords: ['ul', 'list', 'bullet', '-'],
        group: 'Basic',
        order: 5,
      },
    }),
    shared(ACTIONS.ordered, 'Formatting', {
      keywords: ['ol', 'ordered', 'list'],
      slash: {
        id: 'ordered_list',
        description: 'Ordered list',
        keywords: ['ol', 'list', 'numbered', 'ordered', '1.'],
        group: 'Basic',
        order: 6,
      },
    }),
    shared(ACTIONS.divider, 'Formatting', {
      keywords: ['hr', 'horizontal rule', '---'],
      slash: {
        id: 'divider',
        description: 'Horizontal rule (---)',
        keywords: ['hr', 'rule', 'divider', 'line', '---'],
        group: 'Blocks',
        order: 13,
      },
    }),
    shared(ACTIONS.undo, 'Formatting', { enabled: ACTIONS.undo.run(state) }),
    shared(ACTIONS.redo, 'Formatting', { enabled: ACTIONS.redo.run(state) }),
    {
      id: 'fmt-row-toggle',
      title: 'Toggle formatting row',
      category: 'Formatting',
      keywords: ['aa', 'toolbar', 'options'],
      enabled: Boolean(ctx.toggleFormatRow),
      run: () => ctx.toggleFormatRow?.(),
    },

    // Writing systems
    shared(ACTIONS.vernacular, 'Writing Systems', { keywords: ['.v', 'language', 'span'] }),
    shared(ACTIONS.analysis, 'Writing Systems', { keywords: ['.a', 'language', 'span'] }),
  ];

  for (const ws of availableWs) {
    const label = ws.name ? `${ws.name} (${ws.tag})` : ws.tag;
    actions.push(
      pmAction({
        id: `ws-lang-${ws.tag}`,
        title: `Writing system: ${label}`,
        category: 'Writing Systems',
        keywords: ['language', 'span', ws.tag, ...(ws.name ? [ws.name] : [])],
        command: toggleWritingSystem(ws.via ? { via: ws.via } : { lang: ws.tag }),
      }),
    );
  }

  actions.push(
    shared(ACTIONS.exitSpan, 'Writing Systems', { keywords: ['plain', 'exit', 'leave', 'esc'] }),
  );

  // Insert & Table
  actions.push(
    pmAction({
      id: 'ins-table',
      title: 'Insert 3×3 table',
      category: 'Table',
      keywords: ['table', 'grid'],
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
      // In a field it is listed and `blocked`.
      enabled: footnote || field !== undefined,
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
    shared(ACTIONS.gloss, 'Insert', {
      keywords: ['gloss', 'interlinear', 'flex', 'tx', 'mb', 'ge'],
      slash: {
        id: 'gloss',
        title: 'Interlinear example',
        description: 'FLEx-style interlinear example (\\tx, \\mb, \\ge)',
        keywords: ['gloss', 'interlinear', 'flex', 'tx', 'mb', 'ge', 'example'],
        group: 'Linguistics',
        order: 8,
      },
    }),
    pmAction({
      id: 'ins-example-group',
      title: 'Example group (:::)',
      category: 'Insert',
      keywords: ['example', 'group', 'subexample', 'insert', ':::'],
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
  );

  // One section for each language. The document's own two are written as roles, so that they follow a change
  // of its front matter; both are offered when it declares none.
  const defaults = getMetaDefaults(meta);
  const sections: { via?: 'v' | 'a'; tag?: string; name: string; rtl?: boolean }[] = availableWs.map((ws) => ({
    via: ws.via,
    tag: ws.tag,
    name: ws.name || displayNameForTag(ws.tag) || ws.tag,
    rtl: ws.direction === 'rtl',
  }));
  if (!defaults.analysis) sections.unshift({ via: 'a', name: 'Analysis' });
  if (!defaults.vernacular) sections.unshift({ via: 'v', name: 'Vernacular' });

  for (const { via, tag, name, rtl } of sections) {
    const shared = sections.filter((other) => other.name === name).length > 1;
    const title = `Language section: ${shared && tag ? `${name} (${tag})` : name}`;
    const role = via === 'v' ? ['vernacular', '.v'] : via === 'a' ? ['analysis', '.a'] : [];
    const keywords = ['section', 'div', 'language', ...role, ...(tag ? [tag] : []), name];
    actions.push(
      pmAction({
        id: `ins-section-${via ?? tag}`,
        title,
        category: 'Insert',
        keywords: [...keywords, 'insert'],
        menuGroup: 'section',
        slash: {
          id: via === 'v' ? 'section_v' : `section_lang_${tag ?? via}`,
          description: `Fenced section in ${name}${rtl ? ' (RTL)' : ''}`,
          keywords: [...keywords, ':::'],
          group: 'Linguistics',
          order: via === 'v' ? 10 : 11,
        },
        command: insertLanguageSection(via ? { via } : { lang: tag }),
      }),
    );
  }

  // View & Document
  actions.push(
    {
      id: 'view-source',
      title: 'Edit Markdown',
      category: 'View',
      keywords: ['source', 'markdown', 'raw', 'text editor'],
      enabled: Boolean(ctx.openSource),
      run: () => ctx.openSource?.(),
    },
    {
      id: 'doc-meta',
      title: 'Document settings',
      category: 'Document',
      keywords: ['front matter', 'yaml', 'meta', 'metadata', 'fwmd', 'settings'],
      enabled: true,
      run: () => ctx.toggleMetaDrawer(),
    },
  );

  if (field === undefined) return actions;
  return actions.map((action) => {
    if (ANYWHERE.has(action.id)) return action;
    if (action.command && (NEW_BLOCK.has(action.id) || action.id.startsWith('ins-section-'))) {
      // A group inside a group would number nothing, so a new one goes after the one the field is in.
      const command = afterBlock(field, action.command, action.id === 'ins-example-group' ? isExampleDiv : undefined);
      return { ...action, command, run: () => runPm(command) };
    }
    return { ...action, active: false, blocked: true };
  });
}

export function getMenuGroupActions(ctx: MenuActionContext, group: MenuGroup): MenuAction[] {
  return buildMenuActions(ctx).filter((a) => a.menuGroup === group && a.enabled !== false);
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
