/**
 * Rewrites HTML from Word, Excel, Google Docs and Confluence, before ProseMirror parses it, where its parser would
 * lose what Markdown can say. HTML copied from this editor is returned as it is.
 */
import type { EditorView } from 'prosemirror-view';
import { matchWritingSystem, wsEntries } from 'markdown-it-fwmd/ws';
import { getMetaFromState, wsDecorationsPluginKey } from './plugins/ws-decorations.js';
import { getMetaDefaults } from './ws-resolve.js';

const OWN = /data-fwmd-|class="fwmd-/;
// ProseMirror wraps a bare row or cell in a table itself; parsing it here would drop it.
const TABLE_PART = /^(?:\s|<meta[^>]*>|<!--[\s\S]*?-->)*<(?:thead|tbody|tfoot|caption|colgroup|col|tr|td|th)\b/i;
const HIDDEN = /(?:^|;)\s*(?:display\s*:\s*none|mso-hide\s*:\s*all)\s*(?:!important\s*)?(?:;|$)/i;
const RAISED = /(?:^|;)\s*vertical-align\s*:\s*(super|sub)\b/i;
const BLOCK = /^(P|LI|TD|TH|H[1-6]|DIV|BODY)$/;
const MSO_ITEM = /mso-list:\s*(l\d+)\s+level(\d+)\s+(lfo\d+)/i;
const MSO_MARKER = /mso-list:\s*ignore/i;

const style = (el: Element) => el.getAttribute('style') ?? '';
const all = (root: Element, selector: string) => Array.from(root.querySelectorAll<HTMLElement>(selector));

const isHidden = (el: Element) => HIDDEN.test(style(el));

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
  for (const col of all(table, ':scope > col, :scope > colgroup > col')) {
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

/** The character next to `node` in its block; '' at the block's edge. */
function beside(node: Node, side: 'previousSibling' | 'nextSibling'): string {
  for (let n: Node | null = node; n && !BLOCK.test(n.nodeName); n = n.parentNode) {
    for (let next = n[side]; next; next = next[side]) {
      const text = next.nodeType === 8 /* comment */ ? '' : next.textContent!;
      if (text) return side === 'previousSibling' ? text.slice(-1) : text[0];
    }
  }
  return '';
}

/** `x^2^` and `H~2~O`, where Pandoc reads that back as super- or subscript; otherwise the text stays plain. */
function writeRaised(body: HTMLElement): void {
  const kind = (node: Node | null) => {
    const el = node as Element | null;
    if (!el || el.nodeType !== 1 || !/^(sup|sub|span|font)$/.test(el.localName)) return null;
    const by = el.localName === 'sup' ? 'super' : el.localName === 'sub' ? 'sub' : RAISED.exec(style(el))?.[1].toLowerCase();
    return by === 'super' ? '^' : by === 'sub' ? '~' : null;
  };
  const done = new Set<Node>();
  for (const first of all(body, 'sup, sub, span, font')) {
    const mark = kind(first);
    if (!mark || done.has(first) || first.closest('pre, code, span.code')) continue;
    let outer = first.parentElement;
    while (outer && !kind(outer)) outer = outer.parentElement;
    if (outer) continue;
    // Word splits one superscript into several runs; one element around them leaves each its own formatting.
    let el: Element = first;
    if (kind(first.nextSibling) === mark) {
      el = body.ownerDocument.createElement('span');
      first.before(el);
      el.append(first);
      while (kind(el.nextSibling) === mark) {
        done.add(el.nextSibling!);
        el.append(el.nextSibling!);
      }
    }
    const text = el.textContent!.trim();
    // A space or a second marker ends it; `^[` is a footnote; a struck `~` would make `~~~`.
    if (!text || /[\s^~]/.test(text) || text.startsWith('[') || el.querySelector('a, img, br, p, div')) continue;
    if (mark === '~' && el.closest('s, del, strike')) continue;
    // Carets as the whole text of a link would be written escaped.
    if (el.closest('a')?.textContent!.trim() === text) continue;
    const before = beside(el, 'previousSibling');
    if (before === mark || before === '[' || beside(el, 'nextSibling') === '~') continue;
    // The markers go around the whole element, outside any bold in it, and its outer spaces outside them.
    const [, lead, trail] = /^(\s*)[^]*?(\s*)$/.exec(el.textContent!)!;
    const walker = body.ownerDocument.createTreeWalker(el, 4 /* text */);
    const texts: Text[] = [];
    while (walker.nextNode()) texts.push(walker.currentNode as Text);
    for (const node of texts) if ((node.data = node.data.trimStart())) break;
    for (const node of texts.reverse()) if ((node.data = node.data.trimEnd())) break;
    el.prepend(mark);
    el.append(mark);
    el.before(lead);
    el.after(trail);
  }
}

/** Keeps a `lang` only where the tag is one of the document's writing systems; Word's is its proofing language. */
function filterLanguages(body: HTMLElement, ids: readonly string[]): void {
  for (const el of all(body, '[lang]')) {
    const { reason } = matchWritingSystem(el.getAttribute('lang')!.trim(), ids);
    if ((reason !== 'exact' && reason !== 'implied-script') || !el.textContent!.trim()) el.removeAttribute('lang');
    else if (/\b(Mso|SpellE|GramE)/.test(el.getAttribute('class') ?? '')) el.removeAttribute('class');
  }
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

/**
 * Word's list paragraphs become lists. A numbered heading keeps its number as text, and a bullet on one is dropped.
 * In a table cell, where a GFM table has no lists, the markers stay as text.
 */
function buildLists(body: HTMLElement): void {
  const items: { p: HTMLElement; marker: HTMLElement; level: number; id: string; ordered: boolean; start: number }[] = [];
  for (const block of all(body, 'p, h1, h2, h3, h4, h5, h6')) {
    const item = MSO_ITEM.exec(style(block));
    const marker = item && all(block, '[style]').find((el) => MSO_MARKER.test(style(el)));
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

/** The tags of the writing systems of the document and its host. */
function writingSystems(view: EditorView): string[] {
  const meta = getMetaFromState(view.state);
  const { vernacular, analysis } = getMetaDefaults(meta);
  const host = wsDecorationsPluginKey.getState(view.state)?.hostWs ?? {};
  return [...Object.keys(wsEntries(meta)), ...Object.keys(host), vernacular, analysis].filter((id): id is string => !!id);
}

export function transformPastedHTML(html: string, view: EditorView): string {
  if (OWN.test(html) || TABLE_PART.test(html)) return html;
  const Parser = view.dom.ownerDocument.defaultView!.DOMParser;
  const { body } = new Parser().parseFromString(html, 'text/html');

  for (const table of all(body, 'table')) unspan(table as HTMLTableElement);
  for (const el of all(body, '[style]')) if (isHidden(el)) el.remove();
  for (const img of all(body, 'img')) {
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
  writeRaised(body);
  filterLanguages(body, writingSystems(view));
  buildLists(body);
  return body.innerHTML;
}
