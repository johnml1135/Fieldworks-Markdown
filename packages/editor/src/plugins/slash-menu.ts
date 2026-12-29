import { type EditorState, Plugin, PluginKey, TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { getActiveBlockType, isMarkActive } from '../commands.js';
import { fieldAt } from '../field.js';
import type { WritingSystemOverride } from '../host.js';
import { fwmdSchema } from '../schema.js';
import { createFloatingOverlay } from './floating-overlay.js';
import { filterSlashItems, getSlashItems, type SlashItem } from './slash-items.js';

export interface SlashMenuState {
  active: boolean;
  from: number;
  to: number;
  query: string;
  selectedIndex: number;
  dismissedPos: number | null;
}

export const slashMenuPluginKey = new PluginKey<SlashMenuState>('fwmd-slash-menu');
const SLASH_META = 'fwmd-slash-menu-meta';

interface SlashMatch {
  from: number;
  to: number;
  query: string;
}

function detectSlashTrigger(state: EditorState, editable: boolean): SlashMatch | null {
  if (!editable) return null;
  const sel = state.selection;
  if (!sel.empty || !(sel instanceof TextSelection)) return null;
  if (getActiveBlockType(state) === 'code_block') return null;
  if (isMarkActive(state, fwmdSchema.marks.code)) return null;

  const { $from } = sel;
  if (!$from.parent.isTextblock) return null;
  const textBefore = $from.parent.textBetween(0, $from.parentOffset, '\ufffc', '\ufffc');
  const m = /(?:^|\s)(\/([^\s/]*))$/.exec(textBefore);
  if (!m) return null;

  const fullMatch = m[1];
  const query = m[2];
  return {
    from: sel.from - fullMatch.length,
    to: sel.from,
    query,
  };
}

export function isSlashMenuOpen(state: EditorState): boolean {
  return slashMenuPluginKey.getState(state)?.active ?? false;
}

export function closeSlashMenuOnView(view: EditorView): void {
  if (isSlashMenuOpen(view.state)) {
    view.dispatch(view.state.tr.setMeta(SLASH_META, { type: 'close' }));
  }
}

export interface SlashMenuPluginOptions {
  isEditable: () => boolean;
  /** When false, typing `/` does not open the menu (e.g. `controls: 'fewer'`). Defaults to true. */
  isEnabled?: () => boolean;
  subscribeEditable?: (cb: () => void) => () => void;
  getHostWs?: () => Record<string, WritingSystemOverride>;
}

export function slashMenuPlugin(options: SlashMenuPluginOptions): Plugin<SlashMenuState> {
  const isActiveAllowed = () => options.isEditable() && (options.isEnabled ? options.isEnabled() : true);
  const getItemsForState = (state: EditorState, query: string): SlashItem[] =>
    filterSlashItems(getSlashItems(state, options.getHostWs?.()), query);

  const executeItem = (view: EditorView, match: SlashMenuState, item: SlashItem): boolean => {
    const deleteTr = view.state.tr
      .delete(match.from, match.to)
      .setMeta(SLASH_META, { type: 'close' });
    view.dispatch(deleteTr);
    item.run(view.state, view.dispatch, view);
    view.focus();
    return true;
  };

  return new Plugin<SlashMenuState>({
    key: slashMenuPluginKey,
    state: {
      init(_config, instance) {
        const m = detectSlashTrigger(instance, isActiveAllowed());
        return m
          ? {
              active: true,
              from: m.from,
              to: m.to,
              query: m.query,
              selectedIndex: 0,
              dismissedPos: null,
            }
          : {
              active: false,
              from: 0,
              to: 0,
              query: '',
              selectedIndex: 0,
              dismissedPos: null,
            };
      },
      apply(tr, prev, _oldState, newState) {
        const meta = tr.getMeta(SLASH_META) as
          | { type: 'dismiss'; pos: number }
          | { type: 'close' }
          | { type: 'select'; index: number }
          | undefined;

        if (meta?.type === 'close') {
          return {
            active: false,
            from: 0,
            to: 0,
            query: '',
            selectedIndex: 0,
            dismissedPos: null,
          };
        }
        if (meta?.type === 'dismiss') {
          return {
            active: false,
            from: 0,
            to: 0,
            query: '',
            selectedIndex: 0,
            dismissedPos: meta.pos,
          };
        }
        if (meta?.type === 'select' && prev.active) {
          return {
            ...prev,
            selectedIndex: meta.index,
          };
        }

        const m = detectSlashTrigger(newState, isActiveAllowed());
        if (!m) {
          return {
            active: false,
            from: 0,
            to: 0,
            query: '',
            selectedIndex: 0,
            dismissedPos: null,
          };
        }
        if (prev.dismissedPos === m.from && !tr.docChanged) {
          return prev;
        }
        const items = getItemsForState(newState, m.query);
        const clampedIdx =
          items.length === 0 ? 0 : Math.min(prev.selectedIndex, items.length - 1);
        return {
          active: true,
          from: m.from,
          to: m.to,
          query: m.query,
          selectedIndex: m.query !== prev.query ? 0 : clampedIdx,
          dismissedPos: null,
        };
      },
    },
    props: {
      handleKeyDown(view, event) {
        const ps = slashMenuPluginKey.getState(view.state);
        if (!ps || !ps.active || !isActiveAllowed()) return false;
        const items = getItemsForState(view.state, ps.query);

        if (event.key === 'Escape') {
          event.preventDefault();
          view.dispatch(view.state.tr.setMeta(SLASH_META, { type: 'dismiss', pos: ps.from }));
          return true;
        }

        if (items.length === 0) return false;

        if (event.key === 'ArrowDown') {
          event.preventDefault();
          const next = (ps.selectedIndex + 1) % items.length;
          view.dispatch(view.state.tr.setMeta(SLASH_META, { type: 'select', index: next }));
          return true;
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          const next = (ps.selectedIndex - 1 + items.length) % items.length;
          view.dispatch(view.state.tr.setMeta(SLASH_META, { type: 'select', index: next }));
          return true;
        }
        if (event.key === 'Enter' || (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey)) {
          event.preventDefault();
          const chosen = items[ps.selectedIndex] ?? items[0];
          if (chosen) {
            return executeItem(view, ps, chosen);
          }
        }
        return false;
      },
    },
    view(editorView) {
      const doc = editorView.dom.ownerDocument;
      if (!doc || typeof doc.createElement !== 'function') {
        return {};
      }

      const menuEl = doc.createElement('div');
      menuEl.className = 'fwmd-slash-menu';
      menuEl.setAttribute('role', 'listbox');
      doc.body.appendChild(menuEl);

      const overlay = createFloatingOverlay({
        doc,
        el: menuEl,
        gap: 6,
        blurTargets: [editorView.dom],
        dismissOnEscape: false,
        onClose: (reason) => {
          if (reason === 'programmatic') return;
          const ps = slashMenuPluginKey.getState(editorView.state);
          if (ps?.active) {
            editorView.dispatch(editorView.state.tr.setMeta(SLASH_META, { type: 'dismiss', pos: ps.from }));
          }
        },
      });

      const render = (view: EditorView) => {
        const ps = slashMenuPluginKey.getState(view.state);
        // A `/` left in the text is found again on each change, one typed in a cell too.
        if (!ps || !ps.active || !isActiveAllowed() || fieldAt(view)) {
          overlay.close('programmatic');
          return;
        }

        const items = getItemsForState(view.state, ps.query);
        menuEl.textContent = '';

        if (items.length === 0) {
          const empty = doc.createElement('div');
          empty.className = 'fwmd-slash-empty';
          empty.textContent = 'No matching commands';
          menuEl.appendChild(empty);
        } else {
          items.forEach((item, idx) => {
            const btn = doc.createElement('button');
            btn.type = 'button';
            btn.className =
              idx === ps.selectedIndex ? 'fwmd-slash-item is-selected' : 'fwmd-slash-item';
            btn.setAttribute('role', 'option');
            btn.setAttribute('aria-selected', idx === ps.selectedIndex ? 'true' : 'false');

            const title = doc.createElement('span');
            title.className = 'fwmd-slash-title';
            title.textContent = item.title;

            const desc = doc.createElement('span');
            desc.className = 'fwmd-slash-desc';
            desc.textContent = item.description;

            btn.appendChild(title);
            btn.appendChild(desc);

            btn.addEventListener('mousedown', (e) => {
              e.preventDefault();
            });
            btn.addEventListener('click', (e) => {
              e.preventDefault();
              e.stopPropagation();
              executeItem(view, ps, item);
            });
            menuEl.appendChild(btn);
          });
        }

        const coords = view.coordsAtPos(ps.from);
        overlay.open({
          left: coords.left,
          top: coords.top,
          right: coords.right,
          bottom: coords.bottom,
        });
      };

      const unsubEditable = options.subscribeEditable?.(() => {
        if (!options.isEditable()) {
          overlay.close('programmatic');
        }
      });

      render(editorView);

      return {
        update(view) {
          render(view);
        },
        destroy() {
          unsubEditable?.();
          overlay.destroy();
        },
      };
    },
  });
}
