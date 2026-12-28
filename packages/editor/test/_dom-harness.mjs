import { JSDOM } from 'jsdom';
import { createFwmdEditor, parseFwmd } from '../dist/index.js';

const SAVED_GLOBALS = [
  'window',
  'document',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLTextAreaElement',
  'HTMLInputElement',
  'HTMLButtonElement',
  'SVGElement',
  'Text',
  'DocumentFragment',
  'DOMParser',
  'Range',
  'Selection',
  'Event',
  'CustomEvent',
  'MouseEvent',
  'KeyboardEvent',
  'InputEvent',
  'FocusEvent',
  'ClipboardEvent',
  'MutationObserver',
  'getComputedStyle',
  'ResizeObserver',
  'requestAnimationFrame',
  'cancelAnimationFrame',
];

export const FLOATING_SELECTORS = [
  '.fwmd-tooltip',
  '.fwmd-quickfix-popover',
  '.fwmd-slash-menu',
  '.fwmd-menu-search',
  '.fwmd-link-popover',
  '.fwmd-link-preview',
  '.fwmd-bubble-menu',
  '.fwmd-dropdown',
];

function isElementHidden(el) {
  let cur = el;
  while (cur && cur.nodeType === 1) {
    if (cur.hidden) return true;
    const style = cur.style;
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return true;
    cur = cur.parentElement;
  }
  return false;
}

function makeRect(left, top, width, height) {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON() {
      return { left, top, right: left + width, bottom: top + height, width, height, x: left, y: top };
    },
  };
}

let sharedRealm = null;

export function createRealm() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost/',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  const { document } = window;

  window.HTMLElement.prototype.getBoundingClientRect = function () {
    if (!this.isConnected || isElementHidden(this)) {
      return makeRect(0, 0, 0, 0);
    }
    return makeRect(24, 48, 120, 24);
  };
  window.HTMLElement.prototype.getClientRects = function () {
    const r = this.getBoundingClientRect();
    return r.width === 0 && r.height === 0 ? [] : [r];
  };
  if (window.Range) {
    window.Range.prototype.getBoundingClientRect = function () {
      const container = this.startContainer;
      const el = container && container.nodeType === 1 ? container : container?.parentElement;
      if (el && isElementHidden(el)) return makeRect(0, 0, 0, 0);
      return makeRect(40, 80, 60, 18);
    };
    window.Range.prototype.getClientRects = function () {
      const r = this.getBoundingClientRect();
      return r.width === 0 && r.height === 0 ? [] : [r];
    };
  }
  if (!document.elementFromPoint) {
    document.elementFromPoint = () => document.querySelector('.fwmd-pm') || document.body;
  }
  window.scrollTo = () => {};
  window.scrollBy = () => {};
  if (!window.HTMLElement.prototype.scrollIntoView) {
    window.HTMLElement.prototype.scrollIntoView = () => {};
  }
  if (window.HTMLCanvasElement) {
    window.HTMLCanvasElement.prototype.getContext = () => null;
  }

  const resizeCallbacks = new Set();
  class MockResizeObserver {
    constructor(cb) {
      this._cb = cb;
      this._targets = new Set();
    }
    observe(el) {
      this._targets.add(el);
      resizeCallbacks.add(this);
    }
    unobserve(el) {
      this._targets.delete(el);
    }
    disconnect() {
      this._targets.clear();
      resizeCallbacks.delete(this);
    }
    _trigger(width = 600, height = 40) {
      const entries = [...this._targets].map((target) => ({
        target,
        contentRect: makeRect(0, 0, width, height),
      }));
      if (entries.length > 0) this._cb(entries, this);
    }
  }
  window.ResizeObserver = MockResizeObserver;

  let rafId = 0;
  const rafQueue = new Map();
  window.requestAnimationFrame = (cb) => {
    const id = ++rafId;
    rafQueue.set(id, cb);
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    rafQueue.delete(id);
  };

  return { dom, window, document, resizeCallbacks, rafQueue };
}

export function installGlobals(window) {
  const prevGlobals = new Map();
  for (const key of SAVED_GLOBALS) {
    prevGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    if (key in window) {
      Object.defineProperty(globalThis, key, {
        value: window[key],
        configurable: true,
        writable: true,
      });
    }
  }
  return prevGlobals;
}

export function restoreGlobals(prevGlobals) {
  for (const [key, desc] of prevGlobals.entries()) {
    if (desc) {
      Object.defineProperty(globalThis, key, desc);
    } else {
      delete globalThis[key];
    }
  }
}

export function makePasteEvent(win, text, html = '') {
  const ev = new win.Event('paste', { bubbles: true, cancelable: true });
  ev.clipboardData = {
    getData(type) {
      if (type === 'text/plain') return text;
      if (type === 'text/html') return html;
      return '';
    },
  };
  return ev;
}

/**
 * Mounts a real `createFwmdEditor()` instance in a fast shared per-process JSDOM
 * (or a fresh JSDOM realm when `hostOverrides.freshDom === true`) with full
 * interaction helpers and clean teardown on `destroy()`.
 */
export function mountTestEditor(initialText, hostOverrides = {}) {
  const { freshDom = false, ...restOverrides } = hostOverrides;
  let realm;
  let prevGlobals = null;
  let ownsRealm = false;

  if (freshDom) {
    realm = createRealm();
    prevGlobals = installGlobals(realm.window);
    ownsRealm = true;
  } else {
    if (!sharedRealm) {
      sharedRealm = createRealm();
      installGlobals(sharedRealm.window);
    }
    realm = sharedRealm;
    realm.rafQueue.clear();
    realm.resizeCallbacks.clear();
    realm.document.body.innerHTML = '<div id="root"></div>';
    realm.window.getSelection()?.removeAllRanges();
  }

  const { dom, window, document, resizeCallbacks, rafQueue } = realm;

  const uncaughtErrors = [];
  const onError = (e) => {
    uncaughtErrors.push(e.error || e.message);
  };
  const onUnhandledRejection = (e) => {
    uncaughtErrors.push(e.reason || 'unhandledrejection');
  };
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onUnhandledRejection);

  const container = document.getElementById('root');
  const changes = [];
  const errors = [];
  const wsEvents = [];
  const hoverCommands = [];

  const host = {
    editable: true,
    toolbar: 'full',
    onChange(ev) {
      changes.push(ev);
    },
    onError(err) {
      errors.push(err);
    },
    onActiveWritingSystemChange(info) {
      wsEvents.push(info);
    },
    onHoverCommand(uri) {
      hoverCommands.push(uri);
    },
    ...restOverrides,
  };

  const editor = createFwmdEditor(container, initialText, host);

  function flushRaf() {
    const callbacks = [...rafQueue.values()];
    rafQueue.clear();
    for (const cb of callbacks) cb(Date.now());
  }

  function pmEl() {
    return container.querySelector('.fwmd-pm');
  }

  function clickButton(btn) {
    if (!btn) throw new Error('clickButton: button not found');
    const md = new window.MouseEvent('mousedown', { bubbles: true, cancelable: true });
    btn.dispatchEvent(md);
    const mu = new window.MouseEvent('mouseup', { bubbles: true, cancelable: true });
    btn.dispatchEvent(mu);
    const clk = new window.MouseEvent('click', { bubbles: true, cancelable: true });
    btn.dispatchEvent(clk);
    flushRaf();
  }

  function findToolbarButton(matcher) {
    const buttons = [...container.querySelectorAll('.fwmd-toolbar button')];
    return buttons.find((b) => {
      const label = (b.getAttribute('aria-label') || '').trim();
      const title = (b.title || '').trim();
      const text = (b.textContent || '').trim();
      if (typeof matcher === 'string') {
        return label === matcher || title === matcher || text === matcher || title.startsWith(matcher);
      }
      return matcher.test(label) || matcher.test(title) || matcher.test(text);
    });
  }

  function clickToolbar(matcher) {
    const btn = findToolbarButton(matcher);
    if (!btn) {
      const avail = [...container.querySelectorAll('.fwmd-toolbar button')].map(
        (b) => `${b.getAttribute('aria-label') || ''}|${b.textContent?.trim() || ''}|${b.title || ''}`,
      );
      throw new Error(`Toolbar button not found for ${String(matcher)}. Available: ${avail.join(', ')}`);
    }
    clickButton(btn);
    return btn;
  }

  function findBubbleButton(matcher) {
    const menu = document.querySelector('.fwmd-bubble-menu');
    if (!menu) return null;
    const buttons = [...menu.querySelectorAll('button')];
    return (
      buttons.find((b) => {
        const label = (b.getAttribute('aria-label') || '').trim();
        const title = (b.title || '').trim();
        const text = (b.textContent || '').trim();
        if (typeof matcher === 'string') {
          return label === matcher || title === matcher || text === matcher || title.startsWith(matcher);
        }
        return matcher.test(label) || matcher.test(title) || matcher.test(text);
      }) || null
    );
  }

  function clickBubble(matcher) {
    const btn = findBubbleButton(matcher);
    if (!btn) throw new Error(`Bubble button not found for ${String(matcher)}`);
    clickButton(btn);
    return btn;
  }

  function clickDropdownItem(labelOrRegex) {
    const items = [...document.querySelectorAll('.fwmd-dropdown-item')].filter((el) => !isElementHidden(el));
    const item = items.find((el) => {
      const txt = el.textContent?.trim() || '';
      return typeof labelOrRegex === 'string'
        ? txt === labelOrRegex || txt.startsWith(labelOrRegex)
        : labelOrRegex.test(txt);
    });
    if (!item) {
      throw new Error(
        `Dropdown item not found for ${String(labelOrRegex)}. Available: ${items.map((i) => i.textContent?.trim()).join(', ')}`,
      );
    }
    clickButton(item);
    return item;
  }

  function selectText(needle, occurrence = 0) {
    const text = editor.getText();
    let idx = -1;
    let from = 0;
    for (let n = 0; n <= occurrence; n++) {
      idx = text.indexOf(needle, from);
      if (idx === -1) {
        throw new Error(`selectText: "${needle}" (occurrence ${occurrence}) not found in:\n${text}`);
      }
      from = idx + 1;
    }
    editor.revealRange(idx, idx + needle.length);
    flushRaf();
    return { from: idx, to: idx + needle.length };
  }

  function setCursorAt(needle, offsetInside = 0, occurrence = 0) {
    const text = editor.getText();
    let idx = -1;
    let from = 0;
    for (let n = 0; n <= occurrence; n++) {
      idx = text.indexOf(needle, from);
      if (idx === -1) {
        throw new Error(`setCursorAt: "${needle}" (occurrence ${occurrence}) not found in:\n${text}`);
      }
      from = idx + 1;
    }
    const pos = idx + offsetInside;
    editor.revealRange(pos, pos);
    flushRaf();
    return pos;
  }

  function pressKey(target, key, opts = {}) {
    const el = target || pmEl();
    const ev = new window.KeyboardEvent('keydown', {
      key,
      code: opts.code || (key === '/' ? 'Slash' : key.length === 1 ? `Key${key.toUpperCase()}` : key),
      ctrlKey: !!opts.ctrlKey,
      metaKey: !!opts.metaKey,
      altKey: !!opts.altKey,
      shiftKey: !!opts.shiftKey,
      bubbles: true,
      cancelable: true,
    });
    el.dispatchEvent(ev);
    flushRaf();
    return ev;
  }

  function typeIn(inputEl, nextValue) {
    inputEl.focus();
    inputEl.value = nextValue;
    inputEl.dispatchEvent(new window.Event('input', { bubbles: true }));
    flushRaf();
  }

  function pasteText(target, text, html = '') {
    const el = target || pmEl();
    const ev = makePasteEvent(window, text, html);
    el.dispatchEvent(ev);
    flushRaf();
    return ev;
  }

  function hoverAt(clientX = 48, clientY = 84, target = null) {
    const el = target || pmEl();
    const ev = new window.MouseEvent('mousemove', { bubbles: true, clientX, clientY });
    el.dispatchEvent(ev);
    flushRaf();
    return ev;
  }

  function assertValidMarkdown(label = '') {
    const md = editor.getText();
    const parsed = parseFwmd(md);
    if (!parsed.ok) {
      throw new Error(`Invalid serialized markdown${label ? ` (${label})` : ''}: ${parsed.message}\n---\n${md}`);
    }
    return { md, parsed };
  }

  function assertNoLeftoverFloating(label = '') {
    for (const sel of FLOATING_SELECTORS) {
      const count = document.body.querySelectorAll(sel).length;
      if (count !== 0) {
        throw new Error(`Leftover floating element "${sel}" (${count})${label ? ` (${label})` : ''}`);
      }
    }
  }

  function triggerResize(width = 480, height = 60) {
    for (const ro of resizeCallbacks) {
      ro._trigger(width, height);
    }
    flushRaf();
  }

  function destroy() {
    editor.destroy();
    flushRaf();
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onUnhandledRejection);
    if (ownsRealm) {
      dom.window.close();
      restoreGlobals(prevGlobals);
    } else {
      rafQueue.clear();
      resizeCallbacks.clear();
      container.innerHTML = '';
    }
  }

  return {
    editor,
    dom,
    window,
    document,
    container,
    pmEl,
    changes,
    errors,
    wsEvents,
    hoverCommands,
    uncaughtErrors,
    clickButton,
    findToolbarButton,
    clickToolbar,
    findBubbleButton,
    clickBubble,
    clickDropdownItem,
    selectText,
    setCursorAt,
    pressKey,
    typeIn,
    pasteText,
    hoverAt,
    flushRaf,
    triggerResize,
    assertValidMarkdown,
    assertNoLeftoverFloating,
    destroy,
  };
}
