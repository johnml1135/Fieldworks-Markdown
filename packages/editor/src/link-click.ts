import type { EditorView } from 'prosemirror-view';
import { CUSTOM_BLOCK_HTML_POLICY, sanitizeUrl } from './html-sanitize.js';
import { isMacPlatform } from './plugins/shortcut.js';

/** A link in text that is edited. What a custom block's renderer draws is its own, and takes clicks as it did. */
function inLink(target: EventTarget | null): boolean {
  const link = (target as Element | null)?.closest?.('a[href]');
  return !!link && !link.closest('.fwmd-custom-block');
}

/** Ctrl+click, or ⌘+click on macOS: the click that opens a link. */
const opens = (e: MouseEvent) => (isMacPlatform() ? e.metaKey : e.ctrlKey);

/**
 * ProseMirror's `handleClick`: Ctrl+click on a link opens it, so it does not also select the block, which the next
 * key typed would replace.
 */
export const opensLink = (e: MouseEvent) => inLink(e.target) && opens(e);

/**
 * For `click` and `auxclick` on their way out of the editor: a link's words are text to edit, so only Ctrl+click opens
 * it. The others are kept from the browser and from a host that opens clicked links, as VS Code's webview does on
 * `window`.
 */
export function holdLinkClick(e: MouseEvent): void {
  if (!inLink(e.target)) return;
  if (e.type === 'auxclick' ? e.button !== 1 : opens(e)) return;
  e.preventDefault();
  e.stopPropagation();
}

/** Finds the editable `<a>` element containing `pos`, if any. */
export function findLinkElementAtPos(view: EditorView, pos: number): HTMLAnchorElement | null {
  try {
    const { node } = view.domAtPos(pos);
    const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
    const anchor = el?.closest?.('a[href]') as HTMLAnchorElement | null | undefined;
    if (!anchor || anchor.closest('.fwmd-custom-block') || !view.dom.contains(anchor)) return null;
    return anchor;
  } catch {
    return null;
  }
}

/**
 * Opens a link URL via the host's `onOpenLink` callback when provided, otherwise dispatches the same
 * Ctrl/⌘+click event on the link's `<a>` element so browser and VS Code webview listeners handle it.
 */
export function openLinkTarget(
  view: EditorView,
  rawHref: string,
  onOpenLink?: (href: string) => void,
  anchorPos?: number,
): boolean {
  const safeHref = sanitizeUrl(rawHref, 'href', CUSTOM_BLOCK_HTML_POLICY);
  if (!safeHref) return false;
  if (onOpenLink) {
    onOpenLink(safeHref);
    return true;
  }
  const doc = view.dom.ownerDocument;
  const win = doc.defaultView;
  if (!win || typeof win.MouseEvent !== 'function') return false;
  const mac = isMacPlatform();
  const existing = anchorPos !== undefined ? findLinkElementAtPos(view, anchorPos) : null;
  if (existing) {
    existing.dispatchEvent(
      new win.MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        ctrlKey: !mac,
        metaKey: mac,
      }),
    );
    return true;
  }
  const temp = doc.createElement('a');
  temp.href = safeHref;
  temp.target = '_blank';
  temp.rel = 'noopener noreferrer';
  temp.style.display = 'none';
  doc.body.appendChild(temp);
  try {
    temp.dispatchEvent(
      new win.MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        ctrlKey: !mac,
        metaKey: mac,
      }),
    );
  } finally {
    temp.remove();
  }
  return true;
}
