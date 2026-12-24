import { isMacPlatform } from './plugins/shortcut.js';

const inLink = (target: EventTarget | null) => !!(target as Element | null)?.closest?.('a[href]');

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
 * `window`. A click from the keyboard (`detail` 0) on a focused link of a custom block still opens it.
 */
export function holdLinkClick(e: MouseEvent): void {
  if (!inLink(e.target)) return;
  if (e.type === 'auxclick' ? e.button !== 1 : e.detail === 0 || opens(e)) return;
  e.preventDefault();
  e.stopPropagation();
}
