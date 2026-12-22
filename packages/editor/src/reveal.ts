/** How a revealed range is brought on screen, whether or not the editor has the focus. */

/**
 * Scrolls until `rect`, the wanted part of `el`, is in the window and clear of the sticky toolbar.
 * ProseMirror's own scroll does nothing until the editor holds the DOM selection.
 */
export function scrollToReveal(
  el: Element | null | undefined,
  rect: () => { top: number; bottom: number } = () => el!.getBoundingClientRect(),
): void {
  if (!el?.scrollIntoView) return;
  const editor = el.closest('.fwmd-editor');
  // Out of the layout: front matter behind the toolbar, or a block behind its source card.
  if (el.getClientRects().length === 0) {
    if (el.closest('[data-fwmd-front-matter]')) editor?.scrollIntoView({ block: 'start' });
    else editor?.querySelector('.fwmd-current-source-card')?.scrollIntoView({ block: 'nearest' });
    return;
  }
  // This also moves any scrolling box around it, such as a wide table.
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const win = el.ownerDocument.defaultView;
  if (!win) return;
  const top = Math.max(0, editor?.querySelector('.fwmd-toolbar')?.getBoundingClientRect().bottom ?? 0);
  const at = rect();
  if (at.top < top || at.bottom > win.innerHeight) win.scrollBy(0, at.top - (top + win.innerHeight) / 2);
}
