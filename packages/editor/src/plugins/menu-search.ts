import type { EditorView } from 'prosemirror-view';
import { fieldAt, setBlocked } from '../field.js';
import { createFloatingOverlay } from './floating-overlay.js';
import {
  buildMenuActions,
  filterMenuActions,
  type MenuAction,
  type MenuActionContext,
} from './menu-actions.js';
import { formatShortcut } from './shortcut.js';

export interface MenuSearchController {
  open(anchorEl?: HTMLElement): void;
  close(): void;
  isOpen(): boolean;
  destroy(): void;
}

export function createMenuSearchController(options: {
  doc: Document;
  view: EditorView;
  getContext: () => Omit<MenuActionContext, 'state' | 'dispatch' | 'view'>;
  getDefaultAnchor?: () => HTMLElement | null;
}): MenuSearchController {
  const { doc, view, getContext, getDefaultAnchor } = options;

  const pop = doc.createElement('div');
  pop.className = 'fwmd-menu-search-popover';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Search menus');

  const input = doc.createElement('input');
  input.type = 'text';
  input.className = 'fwmd-menu-search-input';
  input.placeholder = 'Search menus (table, example, markdown, bold…)';
  input.setAttribute('aria-label', 'Search menus');

  const list = doc.createElement('div');
  list.className = 'fwmd-menu-search-list';
  list.setAttribute('role', 'listbox');

  pop.appendChild(input);
  pop.appendChild(list);
  doc.body.appendChild(pop);

  /** The row Enter runs, always one that can be used; -1 when none can. */
  let selectedIndex = 0;
  let filtered: MenuAction[] = [];
  /** The field that had the keyboard when the search opened; its input has it from then. */
  let field: Element | null = null;

  const overlay = createFloatingOverlay({
    doc,
    el: pop,
    gap: 4,
    ignoredOutsideEls: () => [getDefaultAnchor?.()],
    onClose: (reason) => {
      if (reason === 'escape') {
        view.focus();
      }
    },
  });

  const runSelected = () => {
    const chosen = filtered[selectedIndex];
    if (!chosen || chosen.blocked) return;
    overlay.close('programmatic');
    const prevActive = doc.activeElement;
    chosen.run();
    const nextActive = doc.activeElement;
    const openedPopover = doc.querySelector('.fwmd-link-popover') !== null;
    const movedFocusOutsidePm =
      Boolean(nextActive) &&
      nextActive !== prevActive &&
      nextActive !== doc.body &&
      !view.dom.contains(nextActive);
    if (!openedPopover && !movedFocusOutsidePm) {
      view.focus();
    }
  };

  const scrollToSelected = () => {
    const row = list.children[selectedIndex] as HTMLElement | undefined;
    row?.scrollIntoView?.({ block: 'nearest' });
  };

  const renderList = () => {
    const ctx = getContext();
    const all = buildMenuActions({
      ...ctx,
      fieldBlock: fieldAt(view, field)?.block,
      state: view.state,
      dispatch: view.dispatch,
      view,
    });
    filtered = filterMenuActions(all, input.value);
    if (!filtered[selectedIndex] || filtered[selectedIndex].blocked) selectedIndex = filtered.findIndex((a) => !a.blocked);

    list.textContent = '';
    if (filtered.length === 0) {
      const empty = doc.createElement('div');
      empty.className = 'fwmd-menu-search-empty';
      empty.textContent = 'No matching actions';
      list.appendChild(empty);
      return;
    }

    filtered.forEach((action, idx) => {
      const row = doc.createElement('button');
      row.type = 'button';
      setBlocked(row, Boolean(action.blocked));
      row.className =
        idx === selectedIndex ? 'fwmd-menu-search-item is-selected' : 'fwmd-menu-search-item';
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', idx === selectedIndex ? 'true' : 'false');

      const main = doc.createElement('span');
      main.className = 'fwmd-menu-search-main';

      const title = doc.createElement('span');
      title.className = 'fwmd-menu-search-title';
      title.textContent = action.title;

      const cat = doc.createElement('span');
      cat.className = 'fwmd-menu-search-cat';
      cat.textContent = action.category;

      main.appendChild(title);
      main.appendChild(cat);
      row.appendChild(main);

      if (action.shortcut) {
        const kbd = doc.createElement('kbd');
        kbd.className = 'fwmd-menu-search-kbd';
        kbd.textContent = formatShortcut(action.shortcut);
        row.appendChild(kbd);
      }

      row.addEventListener('mousedown', (e) => e.preventDefault());
      row.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (action.blocked) return;
        selectedIndex = idx;
        runSelected();
      });

      list.appendChild(row);
    });
  };

  /** Selects the next row that can be used, `by` 1 downwards or -1 upwards, going round at an end. */
  const step = (by: 1 | -1) => {
    if (selectedIndex < 0) return; // no row can be used
    const count = filtered.length;
    for (let k = 1; k <= count; k++) {
      const i = (selectedIndex + by * k + count) % count;
      if (filtered[i].blocked) continue;
      selectedIndex = i;
      renderList();
      scrollToSelected();
      return;
    }
  };

  const open = (anchorEl?: HTMLElement) => {
    if (overlay.isOpen()) {
      overlay.close('programmatic');
      view.focus();
      return;
    }
    input.value = '';
    selectedIndex = 0;
    field = fieldAt(view)?.element ?? null;
    renderList();
    overlay.open(() => {
      const target = anchorEl ?? getDefaultAnchor?.();
      if (target) return target;
      const r = view.dom.getBoundingClientRect();
      return { left: r.left, top: r.top, bottom: r.top };
    });
    // Only now, as a hidden list cannot scroll.
    scrollToSelected();
    input.focus();
  };

  input.addEventListener('input', () => {
    selectedIndex = 0;
    renderList();
    scrollToSelected();
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      overlay.close('escape');
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      step(e.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      runSelected();
    }
  });

  return {
    open,
    close: () => overlay.close('programmatic'),
    isOpen: () => overlay.isOpen(),
    destroy: () => overlay.destroy(),
  };
}
