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
const MSO_ITEM = /mso-list:\s*(l\d+)\s+level(\d+)\s+(lfo\d+)/i;
const MSO_MARKER = /mso-list:\s*ignore/i;

const style = (el: Element) => el.getAttribute('style') ?? '';
const all = (root: Element, selector: string) => Array.from(root.querySelectorAll<HTMLElement>(selector));

/** A spanned cell becomes one cell and empty ones, so that later cells stay under their own column. */
function unspan(table: HTMLTableElement): void {
  const rows = Array.from(table.rows);
  const taken = rows.map(() => new Set<number>());
  rows.forEach((row, r) => {
    const empty = (tag: string) => row.ownerDocument.createElement(tag);
    let col = 0;
    for (const cell of Array.from(row.cells)) {
      for (; taken[r].has(col); col++) cell.before(empty(cell.localName));
      const wide = cell.colSpan;
      const tall = cell.getAttribute('rowspan') === '0' ? rows.length : cell.rowSpan;
      for (let below = r + 1; below < r + tall && rows[below]?.parentNode === row.parentNode; below++) {
        for (let i = 0; i < wide; i++) taken[below].add(col + i);
      }
      for (let i = 1; i < wide; i++) cell.after(empty(cell.localName));
      cell.removeAttribute('colspan');
      cell.removeAttribute('rowspan');
      col += wide;
    }
    for (const last = Math.max(-1, ...taken[r]); col <= last; col++) row.append(empty(row.cells[0]?.localName ?? 'td'));
  });
}

/** `x^2^` and `H~2~O`, where Pandoc reads that back as super- or subscript; otherwise the text stays plain. */
function writeRaised(body: HTMLElement): void {
  const kind = (node: Node | null) => {
    const el = node as Element | null;
    if (!el || el.nodeType !== 1 || !/^(sup|sub|span|font)$/.test(el.localName)) return null;
    const by = el.localName === 'sup' ? 'super' : el.localName === 'sub' ? 'sub' : RAISED.exec(style(el))?.[1].toLowerCase();
    return by === 'super' ? '^' : by === 'sub' ? '~' : null;
  };
  for (const el of all(body, 'sup, sub, span, font')) {
    const mark = kind(el);
    if (!mark || !el.isConnected || el.closest('pre, code')) continue;
    let outer = el.parentElement;
    while (outer && !kind(outer)) outer = outer.parentElement;
    if (outer) continue;
    // Word splits one superscript into several runs.
    while (kind(el.nextSibling) === mark) {
      el.append(...Array.from(el.nextSibling!.childNodes));
      (el.nextSibling as Element).remove();
    }
    const text = el.textContent!.trim();
    // A space or a second marker ends it; `^[` is a footnote; a struck `~` would make `~~~`.
    if (!text || /[\s^~]/.test(text) || text.startsWith('[') || el.querySelector('a, img, br, p, div')) continue;
    if (mark === '~' && el.closest('s, del, strike')) continue;
    const range = body.ownerDocument.createRange();
    range.setStart(el.closest('p, li, td, th, h1, h2, h3, h4, h5, h6, div') ?? body, 0);
    range.setEndBefore(el);
    const before = range.toString().slice(-1);
    if (before === mark || before === '[' || el.nextSibling?.textContent?.startsWith('~')) continue;
    // The markers go around the whole element, outside any bold in it, and its outer spaces outside them.
    const [, lead, trail] = /^(\s*)[^]*?(\s*)$/.exec(el.textContent!)!;
    const walker = body.ownerDocument.createTreeWalker(el, 4 /* text */);
    const texts: Text[] = [];
    while (walker.nextNode()) if (/\S/.test((walker.currentNode as Text).data)) texts.push(walker.currentNode as Text);
    texts[0].data = texts[0].data.trimStart();
    texts[texts.length - 1].data = texts[texts.length - 1].data.trimEnd();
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
  // Paragraphs that follow one another make one run; anything between them ends it.
  const follows = items.map((item, i) => i > 0 && items[i - 1].p.nextElementSibling === item.p);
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
    const text = doc.createElement('p');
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
  for (const el of all(body, '[style]')) if (HIDDEN.test(style(el))) el.remove();
  for (const img of all(body, 'img')) {
    const alt = (img.getAttribute('alt') ?? '').replace(/\s+/g, ' ').trim();
    if (/^\s*(file|blob):/i.test(img.getAttribute('src') ?? '')) {
      img.replaceWith(alt ? `(picture not pasted: ${alt})` : '(picture not pasted)');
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
