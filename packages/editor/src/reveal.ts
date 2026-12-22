/** How a revealed range is brought on screen, whether or not the editor has the focus. */

type Rect = { top: number; bottom: number; left: number; right: number };

/** The boxes around `el` that scroll what they hold, innermost first. The window is not one of them. */
function scrollingBoxes(el: Element, win: Window): Element[] {
  const boxes: Element[] = [];
  const { body, documentElement } = el.ownerDocument;
  for (let box = el.parentElement; box && box !== body && box !== documentElement; box = box.parentElement) {
    const style = win.getComputedStyle(box);
    if (/auto|scroll/.test(`${style.overflowX} ${style.overflowY}`)) boxes.push(box);
  }
  return boxes;
}

const above = (at: Rect, r: Rect): boolean => at.top < r.top - 0.5 || at.bottom > r.bottom + 0.5;
const beside = (at: Rect, r: Rect): boolean => at.left < r.left - 0.5 || at.right > r.right + 0.5;

/**
 * Scrolls until `rect`, the wanted part of `el`, is in the window and clear of the sticky toolbar. Nothing
 * moves when it is there already. ProseMirror's own scroll does nothing until the editor holds the DOM selection.
 */
export function scrollToReveal(
  el: Element | null | undefined,
  rect: () => Rect = () => el!.getBoundingClientRect(),
): void {
  if (!el?.scrollIntoView) return;
  const editor = el.closest('.fwmd-editor');
  // Out of the layout: front matter behind the toolbar, or a block behind its source card.
  if (el.getClientRects().length === 0) {
    if (el.closest('[data-fwmd-front-matter]')) editor?.scrollIntoView({ block: 'start' });
    else editor?.querySelector('.fwmd-current-source-card')?.scrollIntoView({ block: 'nearest' });
    return;
  }
  const win = el.ownerDocument.defaultView;
  if (!win) return;
  const boxes = scrollingBoxes(el, win);
  const window = () => ({
    top: Math.max(0, editor?.querySelector('.fwmd-toolbar')?.getBoundingClientRect().bottom ?? 0),
    bottom: win.innerHeight,
    left: 0,
    right: win.innerWidth,
  });
  const at = rect();
  const view = window();
  if (!above(at, view) && !beside(at, view)) {
    const hidden = boxes.some((box) => {
      const r = box.getBoundingClientRect();
      return above(at, r) || beside(at, r);
    });
    if (!hidden) return;
  }
  // This also moves any scrolling box around it, such as a wide table.
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  // A block taller or wider than its box can leave the wanted part outside it.
  for (const box of boxes) {
    const now = rect();
    const r = box.getBoundingClientRect();
    if (above(now, r)) box.scrollTop += now.top - (r.top + r.bottom) / 2;
    if (beside(now, r)) box.scrollLeft += now.left - (r.left + r.right) / 2;
  }
  const now = rect();
  const { top, bottom } = window();
  if (now.top < top || now.bottom > bottom) win.scrollBy(0, now.top - (top + bottom) / 2);
}
