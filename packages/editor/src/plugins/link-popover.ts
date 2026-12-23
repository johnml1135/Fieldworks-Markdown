import { type Command, Plugin } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { getActiveLinkAttrs, removeLink, setLink } from '../commands.js';
import { loadedSince } from '../meta.js';
import { createFloatingOverlay } from './floating-overlay.js';

export interface LinkPopoverHandle {
  close(): void;
  destroy(): void;
  isOpen(): boolean;
}

const activePopovers = new WeakMap<Document, LinkPopoverHandle>();

/** Opens the link box under the start of the selection, for its key. */
export const openLinkFromKey: Command = (state, dispatch, view) => {
  if (!view?.editable || !state.selection.$from.parent.type.allowsMarkType(state.schema.marks.link)) return false;
  if (dispatch) openLinkPopover({ view, coords: view.coordsAtPos(state.selection.from) });
  return true;
};

/** Closes a link box when the text it was opened on is loaded anew, or the editor goes. */
export function linkPopoverPlugin(): Plugin {
  return new Plugin({
    view: (view) => ({
      update(next, prev) {
        if (loadedSince(next.state, prev)) activePopovers.get(view.dom.ownerDocument)?.close();
      },
      destroy() {
        activePopovers.get(view.dom.ownerDocument)?.destroy();
      },
    }),
  });
}

export function openLinkPopover(options: {
  view: EditorView;
  anchorEl?: HTMLElement;
  coords?: { left: number; bottom: number };
  onClose?: () => void;
}): LinkPopoverHandle {
  const { view, anchorEl, coords, onClose } = options;
  const doc = view.dom.ownerDocument;
  activePopovers.get(doc)?.close();

  const existing = getActiveLinkAttrs(view.state);

  const pop = doc.createElement('div');
  pop.className = 'fwmd-link-popover';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Edit link');

  const input = doc.createElement('input');
  input.type = 'url';
  input.className = 'fwmd-link-input';
  input.placeholder = 'https://… or /lexicon/…';
  input.value = existing?.href ?? '';

  const applyBtn = doc.createElement('button');
  applyBtn.type = 'button';
  applyBtn.className = 'fwmd-link-btn is-primary';
  applyBtn.textContent = 'Apply';

  pop.appendChild(input);
  pop.appendChild(applyBtn);

  let removeBtn: HTMLButtonElement | null = null;
  if (existing) {
    removeBtn = doc.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'fwmd-link-btn is-danger';
    removeBtn.textContent = 'Remove';
    pop.appendChild(removeBtn);
  }

  let handle: LinkPopoverHandle;
  const overlay = createFloatingOverlay({
    doc,
    el: pop,
    estimatedSize: { width: 340, height: 90 },
    gap: 6,
    removeOnClose: true,
    onClose: (reason) => {
      if (activePopovers.get(doc) === handle) {
        activePopovers.delete(doc);
      }
      if (reason === 'escape') {
        view.focus();
      }
      onClose?.();
    },
  });

  const apply = () => {
    const val = input.value.trim();
    overlay.close('programmatic');
    if (val) {
      setLink(val)(view.state, view.dispatch, view);
    } else if (existing) {
      removeLink()(view.state, view.dispatch, view);
    }
    view.focus();
  };

  const remove = () => {
    overlay.close('programmatic');
    removeLink()(view.state, view.dispatch, view);
    view.focus();
  };

  applyBtn.addEventListener('mousedown', (e) => e.preventDefault());
  applyBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    apply();
  });

  removeBtn?.addEventListener('mousedown', (e) => e.preventDefault());
  removeBtn?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    remove();
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      apply();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      overlay.close('escape');
    }
  });

  handle = {
    close: () => overlay.close('programmatic'),
    destroy: () => overlay.destroy(),
    isOpen: () => overlay.isOpen(),
  };
  activePopovers.set(doc, handle);

  const anchorFromEl = anchorEl
    ? (() => {
        const r = anchorEl.getBoundingClientRect();
        return r.width > 0 || r.height > 0 ? r : null;
      })()
    : null;
  const anchor =
    anchorFromEl ??
    (coords ? { left: coords.left, top: coords.bottom, bottom: coords.bottom } : null) ??
    (() => {
      const c = view.coordsAtPos(view.state.selection.from);
      return { left: c.left, top: c.top, right: c.right, bottom: c.bottom };
    })();

  overlay.open(anchor);
  input.focus();
  if (input.value) input.select();

  return handle;
}
