import { type Command, Plugin, PluginKey, TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import {
  findContiguousMarkRange,
  getActiveBlockType,
  getActiveLinkAttrs,
  removeLink,
  setLink,
  setLinkWithText,
  type SetLinkOptions,
} from '../commands.js';
import { isSenseGuid } from '../gloss-model.js';
import type { FwmdEditorHost, PickerKind, PickerRequest, PickerResult } from '../host.js';
import { sanitizeFwmdLinkHref } from '../html-sanitize.js';
import { findLinkElementAtPos, openLinkTarget } from '../link-click.js';
import { loadedSince } from '../meta.js';
import { createFloatingOverlay } from './floating-overlay.js';
import { formatShortcut } from './shortcut.js';
import { isSlashMenuOpen } from './slash-menu.js';
import { getActiveWritingSystemFromState } from './ws-decorations.js';

export const linkPopoverPluginKey = new PluginKey('fwmd-link-popover');

export interface LinkPopoverHandle {
  close(): void;
  destroy(): void;
  isOpen(): boolean;
}

const PICK_NOT_APPLIED_MESSAGE =
  'The picked link was not applied: the document or selection changed while the list was open.';

export interface LinkPopoverPluginOptions {
  isEditable?: () => boolean;
  subscribeEditable?: (cb: () => void) => () => void;
  onOpenLink?: (href: string) => void;
  openPicker?: FwmdEditorHost['openPicker'];
  hasPicker?: (kind: PickerKind) => boolean;
  subscribePickerKinds?: (cb: () => void) => () => void;
  onPickNotApplied?: FwmdEditorHost['onPickNotApplied'];
}

interface LinkPickerConfig {
  openPicker?: FwmdEditorHost['openPicker'];
  hasPicker: (kind: PickerKind) => boolean;
  subscribePickerKinds?: (cb: () => void) => () => void;
  onPickNotApplied?: FwmdEditorHost['onPickNotApplied'];
}

interface LinkPreviewController {
  hide(): void;
  destroy(): void;
}

const activePopovers = new WeakMap<Document, LinkPopoverHandle>();
const activePreviews = new WeakMap<Document, LinkPreviewController>();
const activePickers = new WeakMap<EditorView, LinkPickerConfig>();
const previewHolds = new WeakMap<EditorView, (held: boolean) => void>();

/** Keeps the link preview away while something else is open at the caret, and brings it back after. */
export function holdLinkPreview(view: EditorView, held: boolean): void {
  previewHolds.get(view)?.(held);
}

function hasNonZeroRect(el: HTMLElement | null): el is HTMLElement {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 || r.height > 0;
}

function getLinkRectAnchor(view: EditorView, from: number, to: number) {
  const start = view.coordsAtPos(from);
  const end = view.coordsAtPos(to);
  return { left: start.left, right: end.right, top: start.top, bottom: start.bottom };
}

/** Opens the link box under the start of the selection, for its key. */
export const openLinkFromKey: Command = (state, dispatch, view) => {
  if (!view?.editable || !state.selection.$from.parent.type.allowsMarkType(state.schema.marks.link)) return false;
  if (dispatch) openLinkPopover({ view, coords: view.coordsAtPos(state.selection.from) });
  return true;
};

/**
 * Manages both the floating link preview bubble (collapsed caret inside a link, `Alt+Enter` to open)
 * and cleanup of the two-field link editor box on document reload or destroy.
 */
export function linkPopoverPlugin(options: LinkPopoverPluginOptions = {}): Plugin {
  const isEditable = options.isEditable ?? (() => true);

  return new Plugin({
    key: linkPopoverPluginKey,
    props: {
      handleKeyDown(view, event) {
        if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.key !== 'Enter') {
          return false;
        }
        const linkType = view.state.schema.marks.link;
        if (!linkType || !view.state.selection.empty) return false;
        const range = findContiguousMarkRange(view.state, linkType);
        if (!range) return false;
        const href = String(range.mark.attrs.href || '');
        if (!openLinkTarget(view, href, options.onOpenLink)) {
          return false;
        }
        event.preventDefault();
        return true;
      },
    },
    view(editorView) {
      const doc = editorView.dom.ownerDocument;
      if (!doc || typeof doc.createElement !== 'function') {
        return {};
      }

      const pickerConfig: LinkPickerConfig = {
        openPicker: options.openPicker,
        hasPicker: options.hasPicker ?? (() => true),
        subscribePickerKinds: options.subscribePickerKinds,
        onPickNotApplied: options.onPickNotApplied,
      };
      activePickers.set(editorView, pickerConfig);

      const previewEl = doc.createElement('div');
      previewEl.className = 'fwmd-link-preview';
      previewEl.setAttribute('role', 'toolbar');
      previewEl.setAttribute('aria-label', 'Link preview');

      const urlEl = doc.createElement('span');
      urlEl.className = 'fwmd-link-preview-url';

      const makeBtn = (label: string, className: string, ariaLabel: string, title = ariaLabel) => {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = `fwmd-tb-btn ${className}`;
        btn.textContent = label;
        btn.setAttribute('aria-label', ariaLabel);
        btn.title = title;
        btn.addEventListener('mousedown', (e) => e.preventDefault());
        return btn;
      };

      const openBtn = makeBtn(
        'Open',
        'fwmd-link-preview-open',
        'Open link',
        formatShortcut('Open link (Alt+Enter)'),
      );
      const editBtn = makeBtn('Edit', 'fwmd-link-preview-edit', 'Edit link');
      const removeBtn = makeBtn('Remove', 'fwmd-link-preview-remove', 'Remove link');

      previewEl.appendChild(urlEl);
      previewEl.appendChild(openBtn);
      previewEl.appendChild(editBtn);
      previewEl.appendChild(removeBtn);
      doc.body.appendChild(previewEl);

      let suppressed = false;
      let held = false;
      let currentHref = '';
      let currentRange: { from: number; to: number } | null = null;

      const previewOverlay = createFloatingOverlay({
        doc,
        el: previewEl,
        placement: 'below',
        align: 'start',
        gap: 6,
        dismissOnOutsideClick: false,
        onClose: (reason) => {
          if (reason === 'escape') suppressed = true;
        },
      });

      const controller: LinkPreviewController = {
        hide: () => previewOverlay.close('programmatic'),
        destroy: () => previewOverlay.destroy(),
      };
      activePreviews.set(doc, controller);

      openBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!currentHref || !currentRange) return;
        openLinkTarget(editorView, currentHref, options.onOpenLink);
      });

      editBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!isEditable() || !currentRange) return;
        const anchorEl = findLinkElementAtPos(editorView, Math.min(currentRange.from + 1, currentRange.to));
        const rectAnchor = getLinkRectAnchor(editorView, currentRange.from, currentRange.to);
        controller.hide();
        openLinkPopover({
          view: editorView,
          anchorEl: hasNonZeroRect(anchorEl) ? anchorEl : undefined,
          coords: { left: rectAnchor.left, bottom: rectAnchor.bottom },
        });
      });

      removeBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        controller.hide();
        if (!isEditable()) return;
        removeLink()(editorView.state, editorView.dispatch, editorView);
        editorView.focus();
      });

      const updatePreview = (view: EditorView) => {
        const state = view.state;
        const sel = state.selection;
        const linkType = state.schema.marks.link;
        const popoverOpen = Boolean(activePopovers.get(doc)?.isOpen());
        const range =
          !suppressed &&
          !held &&
          !popoverOpen &&
          isEditable() &&
          sel.empty &&
          sel instanceof TextSelection &&
          linkType &&
          getActiveBlockType(state) !== 'code_block' &&
          !isSlashMenuOpen(state)
            ? findContiguousMarkRange(state, linkType)
            : null;
        const href = range ? String(range.mark.attrs.href || '') : '';

        if (!range || !href) {
          currentHref = '';
          currentRange = null;
          controller.hide();
          return;
        }

        currentHref = href;
        currentRange = { from: range.from, to: range.to };
        urlEl.textContent = href;
        urlEl.title = href;
        const safe = Boolean(sanitizeFwmdLinkHref(href));
        openBtn.disabled = !safe;

        const anchorEl = findLinkElementAtPos(view, Math.min(range.from + 1, range.to));
        previewOverlay.open(
          hasNonZeroRect(anchorEl) ? anchorEl : getLinkRectAnchor(view, range.from, range.to),
        );
      };

      const hold = (on: boolean) => {
        if (held === on) return;
        held = on;
        if (on) controller.hide();
        else if (editorView.hasFocus()) updatePreview(editorView);
      };
      previewHolds.set(editorView, hold);

      const onBlur = (e: FocusEvent) => {
        const next = e.relatedTarget as Node | null;
        if (next && previewEl.contains(next)) return;
        previewOverlay.close('blur');
      };
      editorView.dom.addEventListener('blur', onBlur);

      const unsubEditable = options.subscribeEditable?.(() => {
        if (!isEditable()) controller.hide();
      });

      return {
        update(next, prev) {
          if (loadedSince(next.state, prev)) {
            suppressed = false;
            activePopovers.get(doc)?.close();
            controller.hide();
            return;
          }
          if (!next.state.doc.eq(prev.doc)) {
            suppressed = true;
            controller.hide();
            return;
          }
          if (!next.state.selection.eq(prev.selection)) {
            suppressed = false;
          }
          updatePreview(next);
        },
        destroy() {
          unsubEditable?.();
          previewHolds.delete(editorView);
          editorView.dom.removeEventListener('blur', onBlur);
          if (activePreviews.get(doc) === controller) {
            activePreviews.delete(doc);
          }
          if (activePickers.get(editorView) === pickerConfig) {
            activePickers.delete(editorView);
          }
          activePopovers.get(doc)?.destroy();
          controller.destroy();
        },
      };
    },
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
  activePreviews.get(doc)?.hide();
  activePopovers.get(doc)?.close();

  const { state } = view;
  const linkType = state.schema.marks.link;
  const existingRange =
    state.selection.empty && linkType ? findContiguousMarkRange(state, linkType) : null;
  const existing = getActiveLinkAttrs(state);
  const textFrom = !state.selection.empty ? state.selection.from : existingRange?.from;
  const textTo = !state.selection.empty ? state.selection.to : existingRange?.to;
  const initialText =
    textFrom !== undefined && textTo !== undefined && textTo > textFrom
      ? state.doc.textBetween(textFrom, textTo)
      : '';

  const pop = doc.createElement('div');
  pop.className = 'fwmd-link-popover';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Edit link');

  const fields = doc.createElement('div');
  fields.className = 'fwmd-link-fields';

  const textField = doc.createElement('label');
  textField.className = 'fwmd-link-field';
  const textLabel = doc.createElement('span');
  textLabel.className = 'fwmd-link-label';
  textLabel.textContent = 'Text';
  const textInput = doc.createElement('input');
  textInput.type = 'text';
  textInput.className = 'fwmd-link-text-input';
  textInput.placeholder = 'Link text';
  textInput.setAttribute('aria-label', 'Link text');
  textInput.value = initialText;
  textField.appendChild(textLabel);
  textField.appendChild(textInput);

  const linkField = doc.createElement('label');
  linkField.className = 'fwmd-link-field';
  const linkLabel = doc.createElement('span');
  linkLabel.className = 'fwmd-link-label';
  linkLabel.textContent = 'Link';
  const input = doc.createElement('input');
  input.type = 'url';
  input.className = 'fwmd-link-input';
  input.placeholder = 'https://… or /lexicon/…';
  input.setAttribute('aria-label', 'Link URL');
  input.value = existing?.href ?? '';
  linkField.appendChild(linkLabel);
  linkField.appendChild(input);

  fields.appendChild(textField);
  fields.appendChild(linkField);

  const actions = doc.createElement('div');
  actions.className = 'fwmd-link-actions';

  const picker = activePickers.get(view);
  let pendingGuid: string | null = existing?.guid ?? null;
  let pendingGuidHref: string | null = existing?.href ?? null;
  let hasGuidOverride = false;
  let pendingTitle: string | null = null;
  let hasTitleOverride = false;
  let pickerPending = false;

  let pickBtn: HTMLButtonElement | null = null;
  if (picker?.openPicker) {
    pickBtn = doc.createElement('button');
    pickBtn.type = 'button';
    pickBtn.className = 'fwmd-link-btn fwmd-link-pick';
    pickBtn.textContent = 'Pick…';
    pickBtn.setAttribute('aria-label', 'Pick link target');
    pickBtn.title = 'Pick link target';
    pickBtn.hidden = !picker.hasPicker('link');
    actions.appendChild(pickBtn);
  }

  const unsubPicker = picker?.subscribePickerKinds?.(() => {
    if (pickBtn) {
      pickBtn.hidden = !picker.hasPicker('link');
    }
  });

  const applyBtn = doc.createElement('button');
  applyBtn.type = 'button';
  applyBtn.className = 'fwmd-link-btn is-primary';
  applyBtn.textContent = 'Apply';
  actions.appendChild(applyBtn);

  let removeBtn: HTMLButtonElement | null = null;
  if (existing) {
    removeBtn = doc.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'fwmd-link-btn is-danger';
    removeBtn.textContent = 'Remove';
    actions.appendChild(removeBtn);
  }

  pop.appendChild(fields);
  pop.appendChild(actions);

  let handle: LinkPopoverHandle;
  const overlay = createFloatingOverlay({
    doc,
    el: pop,
    gap: 6,
    removeOnClose: true,
    dismissOnBlur: () => !pickerPending,
    onClose: (reason) => {
      unsubPicker?.();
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
    const nextText = textInput.value;
    const opts: SetLinkOptions | undefined =
      hasGuidOverride || hasTitleOverride
        ? {
            ...(hasGuidOverride ? { guid: pendingGuid } : {}),
            ...(hasTitleOverride ? { title: pendingTitle } : {}),
          }
        : undefined;
    overlay.close('programmatic');
    if (val) {
      if (nextText !== initialText) {
        setLinkWithText(nextText, val, opts)(view.state, view.dispatch, view);
      } else {
        setLink(val, opts)(view.state, view.dispatch, view);
      }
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

  input.addEventListener('input', () => {
    if (pendingGuid !== null && input.value.trim() !== pendingGuidHref) {
      pendingGuid = null;
      pendingGuidHref = null;
    }
  });

  pickBtn?.addEventListener('mousedown', (e) => e.preventDefault());
  pickBtn?.addEventListener('click', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!picker?.openPicker || !pickBtn || pickerPending) return;
    pickerPending = true;
    pickBtn.disabled = true;
    const openDoc = view.state.doc;
    const openFrom = view.state.selection.from;
    const openTo = view.state.selection.to;
    const activeLang = getActiveWritingSystemFromState(view.state)?.lang || undefined;
    const request: PickerRequest = {
      kind: 'link',
      query: textInput.value.trim() || undefined,
      currentHref: input.value.trim() || undefined,
      currentGuid: pendingGuid || undefined,
      lang: activeLang,
    };
    let result: PickerResult | null = null;
    try {
      result = await picker.openPicker(request);
    } catch {
      result = null;
    } finally {
      pickerPending = false;
      pickBtn.disabled = false;
    }
    if (!overlay.isOpen()) {
      if (result && view.state.doc !== openDoc) {
        picker.onPickNotApplied?.(PICK_NOT_APPLIED_MESSAGE);
      }
      return;
    }
    if (!result) {
      input.focus();
      return;
    }
    if (
      view.state.doc !== openDoc ||
      view.state.selection.from !== openFrom ||
      view.state.selection.to !== openTo
    ) {
      overlay.close('programmatic');
      picker.onPickNotApplied?.(PICK_NOT_APPLIED_MESSAGE);
      return;
    }
    const rawPickedHref = typeof result.href === 'string' ? result.href.trim() : '';
    const pickedHref = rawPickedHref && sanitizeFwmdLinkHref(rawPickedHref) ? rawPickedHref : '';
    if (rawPickedHref && !pickedHref) {
      input.focus();
      return;
    }
    if (pickedHref) {
      input.value = pickedHref;
    }
    if (typeof result.text === 'string' && result.text.trim() !== '' && textInput.value.trim() === '') {
      textInput.value = result.text;
    }
    const rawPickedGuid = typeof result.guid === 'string' ? result.guid.trim() : '';
    const pickedGuid = rawPickedGuid && isSenseGuid(rawPickedGuid) ? rawPickedGuid : '';
    if (pickedGuid) {
      pendingGuid = pickedGuid;
      pendingGuidHref = input.value.trim();
      hasGuidOverride = true;
    } else if (pickedHref && pickedHref !== (existing?.href ?? '')) {
      pendingGuid = null;
      pendingGuidHref = null;
      hasGuidOverride = true;
    }
    if (result.title !== undefined) {
      pendingTitle = result.title || null;
      hasTitleOverride = true;
    } else if (pickedHref && pickedHref !== (existing?.href ?? '')) {
      pendingTitle = null;
      hasTitleOverride = true;
    }
    applyBtn.focus();
  });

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

  const onInputKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      apply();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      overlay.close('escape');
    }
  };
  textInput.addEventListener('keydown', onInputKeyDown);
  input.addEventListener('keydown', onInputKeyDown);
  applyBtn.addEventListener('keydown', onInputKeyDown);

  handle = {
    close: () => overlay.close('programmatic'),
    destroy: () => overlay.destroy(),
    isOpen: () => overlay.isOpen(),
  };
  activePopovers.set(doc, handle);

  const anchor =
    (hasNonZeroRect(anchorEl ?? null) ? anchorEl : null) ??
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
