/**
 * Office, Excel, Google Docs, and Confluence clipboard DOM normalization.
 *
 * Per ADR 0009, ProseMirror `schema.ts` `parseDOM` rules are the primary paste parser.
 * This module is strictly capped to workarounds required by the captured fixtures under
 * `packages/editor/test/fixtures/paste/` (Word, Excel, Google Docs, Confluence) and
 * existing paste-structure tests — do not add speculative vendor quirks here without
 * a real captured fixture that `parseDOM` cannot handle.
 */
const HIDDEN = /(?:^|;)\s*(?:display\s*:\s*none|mso-hide\s*:\s*all)\s*(?:!important\s*)?(?:;|$)/i;
const BLOCK = /^(P|LI|TD|TH|H[1-6]|DIV|BODY)$/;
const MSO_ITEM = /mso-list:\s*(l\d+)\s+level(\d+)\s+(lfo\d+)/i;
const MSO_MARKER = /mso-list:\s*ignore/i;

export const styleOf = (el: Element): string => el.getAttribute('style') ?? '';
export const queryAll = (root: Element, selector: string): HTMLElement[] =>
  Array.from(root.querySelectorAll<HTMLElement>(selector));

const isHidden = (el: Element) => HIDDEN.test(styleOf(el));

/** The character next to `node` in its block; '' at the block's edge. */
export function beside(node: Node, side: 'previousSibling' | 'nextSibling'): string {
  for (let n: Node | null = node; n && !BLOCK.test(n.nodeName); n = n.parentNode) {
    for (let next = n[side]; next; next = next[side]) {
      const text = next.nodeType === 8 /* comment */ ? '' : next.textContent!;
      if (text) return side === 'previousSibling' ? text.slice(-1) : text[0];
    }
  }
  return '';
}

/**
 * A spanned cell becomes one cell and empty ones, and hidden rows and columns go, so that each cell that is left
 * stays under its own column. A column is hidden when no shown cell of one column is in it and a hidden cell or
 * `col` is; a hidden cell in any other column leaves an empty one.
 */
function unspan(table: HTMLTableElement): void {
  const rows = Array.from(table.rows);
  const hiddenRow = rows.map((row) => isHidden(row) || isHidden(row.parentElement!));
  const grid: { cell: HTMLTableCellElement; row: number }[][] = rows.map(() => []);
  const single = new Set<number>();
  const hidden = new Set<number>();
  const spans: { from: number; to: number }[] = [];
  rows.forEach((row, r) => {
    let col = 0;
    for (const cell of Array.from(row.cells)) {
      while (grid[r][col]) col++;
      const wide = cell.colSpan;
      const tall = cell.getAttribute('rowspan') === '0' ? rows.length : cell.rowSpan;
      for (let below = r; below < r + tall && rows[below]?.parentNode === row.parentNode; below++) {
        for (let i = 0; i < wide; i++) grid[below][col + i] = { cell, row: r };
      }
      if (!hiddenRow[r]) {
        if (isHidden(cell)) for (let i = 0; i < wide; i++) hidden.add(col + i);
        else if (wide === 1) single.add(col);
        else spans.push({ from: col, to: col + wide });
      }
      cell.removeAttribute('colspan');
      cell.removeAttribute('rowspan');
      col += wide;
    }
  });
  let at = 0;
  for (const col of queryAll(table, ':scope > col, :scope > colgroup > col')) {
    for (let n = (col as HTMLTableColElement).span; n > 0; n--, at++) if (isHidden(col)) hidden.add(at);
  }
  for (const col of single) hidden.delete(col);
  // A shown cell keeps its text: where it spans only hidden columns, they are not hidden after all.
  for (const { from, to } of spans) {
    const cols = Array.from({ length: to - from }, (_, i) => from + i);
    if (cols.every((col) => hidden.has(col))) for (const col of cols) hidden.delete(col);
  }
  rows.forEach((row, r) => {
    if (hiddenRow[r]) return row.remove();
    const placed = new Set<Element>();
    const cells = Array.from(grid[r], (slot, col) => {
      if (hidden.has(col)) return [];
      if (slot && slot.row === r && !isHidden(slot.cell) && !placed.has(slot.cell)) {
        placed.add(slot.cell);
        return slot.cell;
      }
      return row.ownerDocument.createElement(slot?.cell.localName ?? row.cells[0]?.localName ?? 'td');
    });
    row.replaceChildren(...cells.flat());
  });
}

/** A list marker's kind; null for one that is neither a number, a letter nor a bullet, which stays as text. */
function markerKind(marker: string): { ordered: boolean; start: number } | null {
  const text = marker.replace(/\s+/g, '');
  const number = /^\(?(?:\d+\.)*(\d+)[.)]?$/.exec(text);
  if (number) return { ordered: true, start: Number(number[1]) };
  const letters = /^\(?([a-z]+|[A-Z]+)[.)]$/.exec(text)?.[1].toLowerCase();
  if (letters && /^[ivxlcdm]{2,}$|^[ivx]$/.test(letters)) {
    const values: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };
    const digits = Array.from(letters, (c) => values[c]);
    return { ordered: true, start: digits.reduce((sum, n, i) => sum + (n < (digits[i + 1] ?? 0) ? -n : n), 0) };
  }
  // Past z, Word counts aa, bb, cc.
  if (letters && /^([a-z])\1*$/.test(letters)) return { ordered: true, start: 26 * (letters.length - 1) + letters.charCodeAt(0) - 96 };
  return /^[^\p{L}\p{N}]$|^[onqvØü]$/u.test(text) ? { ordered: false, start: 1 } : null;
}

/** Unspans merged table cells, drops hidden elements, and replaces local-only pictures and Docs checkboxes. */
export function cleanOfficeDom(body: HTMLElement): void {
  for (const table of queryAll(body, 'table')) unspan(table as HTMLTableElement);
  for (const el of queryAll(body, '[style]')) if (isHidden(el)) el.remove();
  for (const img of queryAll(body, 'img')) {
    const alt = (img.getAttribute('alt') ?? '').replace(/\s+/g, ' ').trim();
    if (/^\s*(file|blob):/i.test(img.getAttribute('src') ?? '')) {
      const space = (side: 'previousSibling' | 'nextSibling') => (/[\p{L}\p{M}\p{N}]/u.test(beside(img, side)) ? ' ' : '');
      img.replaceWith(`${space('previousSibling')}(picture not pasted${alt ? `: ${alt}` : ''})${space('nextSibling')}`);
    } else if (img.getAttribute('aria-roledescription') === 'checkbox') {
      // A Google Docs checklist box is a picture.
      const box = alt === 'checked' ? '☒ ' : '☐ ';
      if (img.nextElementSibling?.localName === 'p') img.nextElementSibling.prepend(box);
      else img.before(box);
      img.remove();
    }
  }
}

/**
 * Word's list paragraphs become lists. A numbered heading keeps its number as text, and a bullet on one is dropped.
 * In a table cell, where a GFM table has no lists, the markers stay as text.
 */
export function buildWordLists(body: HTMLElement): void {
  const items: { p: HTMLElement; marker: HTMLElement; level: number; id: string; ordered: boolean; start: number }[] = [];
  for (const block of queryAll(body, 'p, h1, h2, h3, h4, h5, h6')) {
    const item = MSO_ITEM.exec(styleOf(block));
    const marker = item && queryAll(block, '[style]').find((el) => MSO_MARKER.test(styleOf(el)));
    if (!item || !marker || block.closest('td, th')) continue;
    const kind = markerKind(marker.textContent!);
    if (block.localName !== 'p') {
      if (kind && !kind.ordered) marker.remove();
      else marker.textContent = `${marker.textContent!.trim()} `;
      continue;
    }
    if (kind) items.push({ p: block, marker, level: Number(item[2]), id: `${item[1]} ${item[3]}`, ...kind });
  }
  // Paragraphs that follow one another make one run; anything between them, text too, ends it.
  const follows = items.map((item, i) => {
    let above = item.p.previousSibling;
    while (above && (above.nodeType === 8 /* comment */ || (above.nodeType === 3 && !above.textContent!.trim()))) {
      above = above.previousSibling;
    }
    return i > 0 && above === items[i - 1].p;
  });
  let open: { level: number; id: string; ordered: boolean; list: HTMLElement }[] = [];
  items.forEach(({ p, marker, level, id, ordered, start }, i) => {
    const doc = body.ownerDocument;
    if (!follows[i]) open = [];
    let top = open[open.length - 1];
    while (top && (top.level > level || (top.level === level && (top.id !== id || top.ordered !== ordered)))) {
      open.pop();
      top = open[open.length - 1];
    }
    if (!top || top.level < level) {
      const list = doc.createElement(ordered ? 'ol' : 'ul');
      if (ordered && start !== 1) list.setAttribute('start', String(start));
      if (top) top.list.lastElementChild!.append(list);
      else p.before(list);
      top = { level, id, ordered, list };
      open.push(top);
    }
    marker.remove();
    const li = doc.createElement('li');
    const text = p.cloneNode(false) as HTMLElement;
    text.removeAttribute('style');
    text.removeAttribute('class');
    text.append(...Array.from(p.childNodes));
    li.append(text);
    top.list.append(li);
    p.remove();
  });
}
