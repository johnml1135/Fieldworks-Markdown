import type { EditorState } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { ACTIONS, shortcutOf } from '../actions.js';
import {
  clearLanguageWithin,
  exitWritingSystem,
  getAvailableWritingSystems,
  isMarkAllowedAtSelection,
  toggleWritingSystem,
} from '../commands.js';
import { isBlocked } from '../field.js';
import { isValidBcp47Tag } from '../gloss-model.js';
import type { AvailableWritingSystem, WritingSystemOverride } from '../host.js';
import { fwmdSchema } from '../schema.js';
import { displayNameForTag } from '../ws-label.js';
import { createWsResolver, getMetaDefaults } from '../ws-resolve.js';
import { attrsChangedOnPurpose } from './keep-attrs.js';
import { formatShortcut } from './shortcut.js';
import {
  blockLanguageOf,
  getActiveWritingSystemFromState,
  getMetaFromState,
  wsDecorationsPluginKey,
} from './ws-decorations.js';

export interface ActiveWsDisplay {
  /** Human-readable name (falls back to tag, or "Writing system" if none declared). */
  label: string;
  /** BCP 47 tag if resolved. */
  tag: string | null;
  /** Keyboard name if declared on the resolved writing system. */
  keyboard?: string;
  /** True when the caret is inside an explicit override span or block. */
  explicit: boolean;
  /** Tooltip describing the active writing system and keyboard. */
  title: string;
}

function createGlobeIconSvg(doc: Document): SVGSVGElement | HTMLElement {
  if (typeof doc.createElementNS !== 'function') {
    const span = doc.createElement('span');
    span.textContent = '🌐';
    return span;
  }
  const ns = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(ns, 'svg');
  svg.setAttribute('width', '13');
  svg.setAttribute('height', '13');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.3');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('style', 'vertical-align:-2px');
  for (const [tag, attrs] of [
    ['circle', { cx: '8', cy: '8', r: '6.2' }],
    ['ellipse', { cx: '8', cy: '8', rx: '2.9', ry: '6.2' }],
    ['path', { d: 'M2 8h12M3 4.8h10M3 11.2h10' }],
  ] as const) {
    const el = doc.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.appendChild(el);
  }
  return svg;
}

export function getActiveWsDisplay(
  state: EditorState,
  hostWs?: Record<string, WritingSystemOverride>,
): ActiveWsDisplay {
  const meta = getMetaFromState(state);
  const overrides = hostWs ?? wsDecorationsPluginKey.getState(state)?.hostWs;
  const resolver = createWsResolver(meta, overrides);
  const active = getActiveWritingSystemFromState(state);
  const defaultTag = resolver.defaults.analysis ?? null;

  let label = 'Writing system';
  let tag: string | null = null;
  let keyboard: string | undefined;
  let explicit = false;

  if (active) {
    explicit = true;
    tag = active.lang ?? null;
    if (active.lang) {
      const resolved = resolver.resolve(active.lang);
      label = resolved.name || displayNameForTag(active.lang) || active.lang;
      keyboard = active.keyboard || resolved.keyboard;
    } else if (active.via) {
      label = active.via === 'v' ? 'Vernacular' : 'Analysis';
    } else if (defaultTag) {
      const resolved = resolver.resolve(defaultTag);
      label = resolved.name || displayNameForTag(defaultTag) || defaultTag;
      keyboard = resolved.keyboard;
      tag = defaultTag;
    }
  } else if (defaultTag) {
    const resolved = resolver.resolve(defaultTag);
    label = resolved.name || displayNameForTag(defaultTag) || defaultTag;
    keyboard = resolved.keyboard;
    tag = defaultTag;
  }

  const titleParts = [`Writing system: ${label}${tag && tag !== label ? ` (${tag})` : ''}`];
  if (keyboard) titleParts.push(`Keyboard: ${keyboard}`);
  return { label, tag, ...(keyboard ? { keyboard } : {}), explicit, title: titleParts.join(' · ') };
}

export interface WsDropdownButtonHandle {
  button: HTMLButtonElement;
  sync: (state: EditorState, hostWs?: Record<string, WritingSystemOverride>) => ActiveWsDisplay;
}

/**
 * Shared writing-system dropdown button used by both the toolbar and the selection bubble.
 * Always shows the active writing system's human-readable name (including untagged default text)
 * and its keyboard name when declared.
 */
export function createWsDropdownButton(options: {
  doc: Document;
  className?: string;
  compactShort?: boolean;
  onClick: (btn: HTMLButtonElement) => void;
}): WsDropdownButtonHandle {
  const { doc, className, compactShort = true, onClick } = options;
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = className ? `fwmd-tb-btn ${className}` : 'fwmd-tb-btn fwmd-tb-dropdown-btn fwmd-tb-ws-btn';
  button.setAttribute('aria-label', 'Writing system');
  button.setAttribute('aria-haspopup', 'menu');

  const fullSpan = doc.createElement('span');
  fullSpan.className = compactShort ? 'fwmd-label-full fwmd-ws-btn-name' : 'fwmd-ws-btn-name';
  fullSpan.textContent = 'Writing system';

  const kbdBadge = doc.createElement('span');
  kbdBadge.className = 'fwmd-ws-kbd-badge';
  kbdBadge.hidden = true;

  let shortSpan: HTMLSpanElement | null = null;
  let globeIcon: SVGSVGElement | HTMLElement | null = null;
  if (compactShort) {
    shortSpan = doc.createElement('span');
    shortSpan.className = 'fwmd-label-short';
    globeIcon = createGlobeIconSvg(doc);
    shortSpan.appendChild(globeIcon);
  }

  const caretSpan = doc.createElement('span');
  caretSpan.textContent = ' ▾';

  button.appendChild(fullSpan);
  button.appendChild(kbdBadge);
  if (shortSpan) button.appendChild(shortSpan);
  button.appendChild(caretSpan);

  button.addEventListener('mousedown', (e) => e.preventDefault());
  button.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (isBlocked(button)) return;
    onClick(button);
  });

  const sync = (state: EditorState, hostWs?: Record<string, WritingSystemOverride>): ActiveWsDisplay => {
    const display = getActiveWsDisplay(state, hostWs);
    fullSpan.textContent = display.label;
    button.title = display.title;
    button.classList.toggle('is-active', display.explicit);
    button.setAttribute('aria-pressed', display.explicit ? 'true' : 'false');

    if (display.keyboard) {
      kbdBadge.textContent = display.keyboard;
      kbdBadge.hidden = false;
    } else {
      kbdBadge.textContent = '';
      kbdBadge.hidden = true;
    }

    if (shortSpan && globeIcon) {
      if (display.explicit && display.tag) {
        shortSpan.textContent = display.tag;
      } else {
        shortSpan.textContent = '';
        shortSpan.appendChild(globeIcon);
      }
    }
    return display;
  };

  return { button, sync };
}

function isInsideNonDefaultBlock(
  state: EditorState,
  defaultTag: string,
  hostWs?: Record<string, WritingSystemOverride>,
): boolean {
  const resolver = createWsResolver(getMetaFromState(state), hostWs);
  const { $from } = state.selection;
  for (let d = $from.depth; d >= 1; d--) {
    const own = blockLanguageOf($from.node(d));
    if (own) {
      const lang = resolver.resolveElement(own).active?.lang;
      return Boolean(lang && lang.toLowerCase() !== defaultTag.toLowerCase());
    }
  }
  return false;
}

function selectDefaultLanguage(
  view: EditorView,
  defaultTag: string,
  hostWs?: Record<string, WritingSystemOverride>,
): void {
  const wsType = fwmdSchema.marks.ws;
  if (!wsType) return;
  const { state } = view;
  if (!isMarkAllowedAtSelection(state, wsType)) return;
  const { from, to, empty, $from } = state.selection;
  if (empty) {
    const marks = state.storedMarks ?? $from.marks();
    const hasWs = marks.some((m) => m.type === wsType);
    if (isInsideNonDefaultBlock(state, defaultTag, hostWs)) {
      const tr = (hasWs ? state.tr.removeStoredMark(wsType) : state.tr).addStoredMark(
        wsType.create({ lang: defaultTag, via: null, dir: null, id: null, classes: [], extraAttrs: [] }),
      );
      view.dispatch(tr);
    } else if (hasWs) {
      view.dispatch(state.tr.removeStoredMark(wsType));
    }
    return;
  }
  const tr = state.tr.removeMark(from, to, wsType);
  clearLanguageWithin(tr, from, to);
  view.dispatch(tr.setMeta(attrsChangedOnPurpose, true));
}

function sortWritingSystems(list: AvailableWritingSystem[]): AvailableWritingSystem[] {
  const rank = (ws: AvailableWritingSystem) => (ws.via === 'v' ? 0 : ws.via === 'a' ? 1 : 2);
  return [...list].sort((a, b) => rank(a) - rank(b));
}

export function buildWsPickerDropdownContent(options: {
  doc: Document;
  view: EditorView;
  hostWs?: Record<string, WritingSystemOverride>;
  container: HTMLElement;
  onClose: () => void;
}): void {
  const { doc, view, hostWs, container, onClose } = options;
  container.textContent = '';

  const meta = getMetaFromState(view.state);
  const overrides = hostWs ?? wsDecorationsPluginKey.getState(view.state)?.hostWs;
  const defaultTag = getMetaDefaults(meta).analysis ?? null;
  const available = sortWritingSystems(getAvailableWritingSystems(meta, overrides));
  const active = getActiveWritingSystemFromState(view.state);

  const vShortcut = shortcutOf(ACTIONS.vernacular);
  const aShortcut = shortcutOf(ACTIONS.analysis);

  for (const ws of available) {
    const isDefault = Boolean(defaultTag && ws.tag.toLowerCase() === defaultTag.toLowerCase());
    const isCurrent = active
      ? (active.lang && active.lang.toLowerCase() === ws.tag.toLowerCase()) ||
        (ws.via !== undefined && active.via === ws.via)
      : isDefault;

    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = isCurrent ? 'fwmd-dropdown-item is-active' : 'fwmd-dropdown-item';

    const main = doc.createElement('span');
    main.className = 'fwmd-ws-item-main';

    const displayName = ws.name || displayNameForTag(ws.tag);

    const label = doc.createElement('span');
    label.className = 'fwmd-ws-item-name';
    label.textContent = displayName ?? ws.tag;
    main.appendChild(label);

    if (ws.keyboard) {
      const kbdBadge = doc.createElement('span');
      kbdBadge.className = 'fwmd-ws-kbd-badge';
      kbdBadge.textContent = ws.keyboard;
      main.appendChild(kbdBadge);
    }

    const metaParts: string[] = [];
    if (displayName && displayName.toLowerCase() !== ws.tag.toLowerCase()) metaParts.push(ws.tag);
    if (isDefault) metaParts.push('Plain');
    const roleShortcut = ws.via === 'v' ? vShortcut : ws.via === 'a' ? aShortcut : undefined;
    if (roleShortcut) metaParts.push(formatShortcut(roleShortcut));

    btn.appendChild(main);
    if (metaParts.length > 0) {
      const tagBadge = doc.createElement('span');
      tagBadge.className = 'fwmd-dropdown-meta';
      tagBadge.textContent = metaParts.join(' · ');
      btn.appendChild(tagBadge);
    }

    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      if (isDefault) {
        selectDefaultLanguage(view, defaultTag!, overrides);
      } else {
        toggleWritingSystem(ws.via ? { via: ws.via } : { lang: ws.tag })(
          view.state,
          view.dispatch,
          view,
        );
      }
      view.focus();
    });
    container.appendChild(btn);
  }

  const customRow = doc.createElement('div');
  customRow.className = 'fwmd-ws-custom-row';

  const input = doc.createElement('input');
  input.type = 'text';
  input.className = 'fwmd-ws-tag-input';
  input.placeholder = 'BCP 47 tag (e.g. sw)';
  input.setAttribute('aria-label', 'BCP 47 language tag');

  const applyBtn = doc.createElement('button');
  applyBtn.type = 'button';
  applyBtn.className = 'fwmd-ws-tag-apply';
  applyBtn.textContent = 'Apply';

  const errorEl = doc.createElement('div');
  errorEl.className = 'fwmd-ws-picker-error';
  errorEl.setAttribute('role', 'alert');
  errorEl.hidden = true;

  const clearError = () => {
    if (!errorEl.hidden) {
      errorEl.hidden = true;
      errorEl.textContent = '';
      input.removeAttribute('aria-invalid');
    }
  };

  const applyTag = () => {
    const tag = input.value.trim();
    if (!tag || !isValidBcp47Tag(tag)) {
      errorEl.textContent = 'Invalid BCP 47 tag (e.g. sw, zh-Hans)';
      errorEl.hidden = false;
      input.setAttribute('aria-invalid', 'true');
      input.focus();
      return;
    }
    onClose();
    toggleWritingSystem({ lang: tag })(view.state, view.dispatch, view);
    view.focus();
  };

  applyBtn.addEventListener('mousedown', (e) => e.preventDefault());
  applyBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    applyTag();
  });

  input.addEventListener('input', clearError);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      applyTag();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      view.focus();
    }
  });

  customRow.appendChild(input);
  customRow.appendChild(applyBtn);
  container.appendChild(customRow);
  container.appendChild(errorEl);

  if (!defaultTag) {
    const plainBtn = doc.createElement('button');
    plainBtn.type = 'button';
    plainBtn.className = 'fwmd-dropdown-item fwmd-ws-plain-btn';
    plainBtn.textContent = 'Plain (exit span)';
    const shortcut = doc.createElement('span');
    shortcut.className = 'fwmd-dropdown-meta';
    shortcut.textContent = 'Esc';
    plainBtn.appendChild(shortcut);

    plainBtn.addEventListener('mousedown', (e) => e.preventDefault());
    plainBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      exitWritingSystem()(view.state, view.dispatch, view);
      view.focus();
    });
    container.appendChild(plainBtn);
  }
}
