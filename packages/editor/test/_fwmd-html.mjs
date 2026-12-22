/** Helpers for the attribute tests: what markdown-it-fwmd renders, and an edit of every block. */
import MarkdownIt from 'markdown-it';
import fwmd from 'markdown-it-fwmd';
import { Transform } from 'prosemirror-transform';

import { fwmdSchema, parseFwmd, serializeFwmd } from '../dist/core.js';

const md = new MarkdownIt({ html: true }).use(fwmd);

const ATTRIBUTE = /[^\s=>\/]+(?:="[^"]*")?/g;

/**
 * Attributes on a block and a span around all its text say the same, so they compare as the same:
 * the span is moved onto its block. A span also resolves `.v` and `.a` to the front matter's
 * language and takes a direction and font from it, which a block does not, so those are evened out.
 */
function onBlock(rendered, source) {
  const role = (name) => new RegExp(`^${name}: (\\S+)$`, 'm').exec(source)?.[1];
  const roles = { v: role('vernacular'), a: role('analysis') };
  const unwrapped = rendered
    // A loose item's attributes are its paragraph's.
    .replace(/<li((?: [^<>]*)+)>\n<p>/g, '<li>\n<p$1>')
    .replace(
      /<(p|li|td|th)((?: [^<>]*)?)><span ((?:[^<>"]|"[^"]*")*)>((?:(?!<\/?(?:p|li|td|th)[ >]).)*?)<\/span><\/\1>/g,
      (all, tag, own, span, inner) => {
        let depth = 0;
        for (const [piece] of inner.matchAll(/<\/?span\b/g)) if ((depth += piece === '<span' ? 1 : -1) < 0) return all;
        const list = [...(own.match(ATTRIBUTE) ?? []), ...span.match(ATTRIBUTE)];
        return `<${tag} ${[...new Set(list)].join(' ')}>${inner}</${tag}>`;
      },
    );
  return unwrapped.replace(/<(p|li|td|th) ([^<>]*)>/g, (_all, tag, text) => {
    // A span writes `guid` and attributes of no HTML meaning as `data-` ones.
    let list = text.match(ATTRIBUTE).map((a) => a.replace(/^data-/, '').replace(/^class="([va])"$/, (c, r) => (roles[r] ? `lang="${roles[r]}"` : c)));
    const rtl = list.includes('lang="ar"');
    list = list.filter((a) => !a.startsWith('style="font-family') && a !== 'dir="ltr"' && !(rtl && a === 'dir="rtl"'));
    return list.length ? `<${tag} ${[...new Set(list)].join(' ')}>` : `<${tag}>`;
  });
}

/** The rendered HTML with attributes in a fixed order, so only what a reader sees is compared. */
export function html(source) {
  return onBlock(md.render(source), source).replace(/<(\w+)((?:\s+[^\s=>\/]+(?:="[^"]*")?)+)\s*(\/?)>/g, (_all, tag, attrs, slash) => {
      const list = attrs.match(/[^\s=>\/]+(?:="[^"]*")?/g).map((a) =>
        a.startsWith('class="') ? `class="${a.slice(7, -1).split(' ').sort().join(' ')}"` : a,
      );
      return `<${tag} ${list.sort().join(' ')}${slash}>`;
    });
}

export function parse(source) {
  const parsed = parseFwmd(source);
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed;
}

/** A copy of the document made of new nodes, so that serialising rewrites every block. */
export const fresh = (doc) => fwmdSchema.nodeFromJSON(doc.toJSON());

/** Serialises with every block rewritten, after typing `Z` at the end of every textblock. */
export function editEveryBlock(source) {
  const parsed = parse(source);
  let doc = fresh(parsed.doc);
  const ends = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock && node.content.size > 0) ends.push(pos + node.nodeSize - 1);
  });
  const tr = new Transform(doc);
  for (const end of ends.reverse()) tr.insert(end, fwmdSchema.text('Z'));
  doc = tr.doc;
  return serializeFwmd(doc, parsed).markdown;
}
