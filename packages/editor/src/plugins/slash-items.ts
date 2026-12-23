import type { Command, EditorState } from 'prosemirror-state';
import type { WritingSystemOverride } from '../host.js';
import { buildMenuActions, type MenuAction, type SlashActionMeta } from './menu-actions.js';

export interface SlashItem {
  id: string;
  title: string;
  description: string;
  keywords: readonly string[];
  group: 'Basic' | 'Linguistics' | 'Blocks';
  shortcut?: string;
  run: Command;
}

const NOOP = () => {};

/** Projects slash-menu items from the canonical `buildMenuActions` catalog. */
export function getSlashItems(
  state: EditorState,
  hostWs?: Record<string, WritingSystemOverride>,
): SlashItem[] {
  const actions = buildMenuActions({
    state,
    dispatch: NOOP,
    hostWs,
    toggleFormatRow: NOOP,
    toggleMetaDrawer: NOOP,
  });

  const slashActions = actions.filter(
    (a): a is MenuAction & { slash: SlashActionMeta } =>
      Boolean(a.slash && (a.slash.command || a.command)),
  );
  slashActions.sort((a, b) => a.slash.order - b.slash.order);

  return slashActions.map((a) => ({
    id: a.slash.id,
    title: a.slash.title ?? a.title,
    description: a.slash.description,
    keywords: a.slash.keywords ?? a.keywords ?? [],
    group: a.slash.group,
    ...(a.shortcut ? { shortcut: a.shortcut } : {}),
    run: (a.slash.command ?? a.command)!,
  }));
}

export function filterSlashItems(items: readonly SlashItem[], query: string): SlashItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...items];
  return items.filter((item) => {
    if (item.title.toLowerCase().includes(q)) return true;
    if (item.description.toLowerCase().includes(q)) return true;
    return item.keywords.some((kw) => kw.toLowerCase().includes(q));
  });
}
