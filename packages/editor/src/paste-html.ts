/**
 * FWMD-specific paste rules (Pandoc raised marks and writing-system `lang` filtering), composed with the
 * fixture-capped Office/Docs/Confluence DOM normalizer in `paste-office.ts`. HTML copied from this editor
 * is returned as it is.
 */
import type { EditorView } from 'prosemirror-view';
import { matchWritingSystem, wsEntries } from 'markdown-it-fwmd/ws';
import { beside, buildWordLists, cleanOfficeDom, queryAll, styleOf } from './paste-office.js';
import { getMetaFromState, wsDecorationsPluginKey } from './plugins/ws-decorations.js';
import { getMetaDefaults } from './ws-resolve.js';

const OWN = /data-fwmd-|class="fwmd-/;
// ProseMirror wraps a bare row or cell in a table itself; parsing it here would drop it.
const TABLE_PART = /^(?:\s|<meta[^>]*>|<!--[\s\S]*?-->)*<(?:thead|tbody|tfoot|caption|colgroup|col|tr|td|th)\b/i;
const RAISED = /(?:^|;)\s*vertical-align\s*:\s*(super|sub)\b/i;

/** `x^2^` and `H~2~O`, where Pandoc reads that back as super- or subscript; otherwise the text stays plain. */
function writeRaised(body: HTMLElement): void {
  const kind = (node: Node | null) => {
    const el = node as Element | null;
    if (!el || el.nodeType !== 1 || !/^(sup|sub|span|font)$/.test(el.localName)) return null;
    const by = el.localName === 'sup' ? 'super' : el.localName === 'sub' ? 'sub' : RAISED.exec(styleOf(el))?.[1].toLowerCase();
    return by === 'super' ? '^' : by === 'sub' ? '~' : null;
  };
  const done = new Set<Node>();
  for (const first of queryAll(body, 'sup, sub, span, font')) {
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
  for (const el of queryAll(body, '[lang]')) {
    const { reason } = matchWritingSystem(el.getAttribute('lang')!.trim(), ids);
    if ((reason !== 'exact' && reason !== 'implied-script') || !el.textContent!.trim()) el.removeAttribute('lang');
    else if (/\b(Mso|SpellE|GramE)/.test(el.getAttribute('class') ?? '')) el.removeAttribute('class');
  }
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

  cleanOfficeDom(body);
  writeRaised(body);
  filterLanguages(body, writingSystems(view));
  buildWordLists(body);
  return body.innerHTML;
}
