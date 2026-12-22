/** Helpers for the attribute tests: what markdown-it-fwmd renders, and an edit of every block. */
import MarkdownIt from 'markdown-it';
import fwmd from 'markdown-it-fwmd';
import { Transform } from 'prosemirror-transform';

import { fwmdSchema, parseFwmd, serializeFwmd } from '../dist/core.js';

const md = new MarkdownIt({ html: true }).use(fwmd);

/** The rendered HTML with attributes in a fixed order, so only what a reader sees is compared. */
export function html(source) {
  return md
    .render(source)
    .replace(/<(\w+)((?:\s+[^\s=>\/]+(?:="[^"]*")?)+)\s*(\/?)>/g, (_all, tag, attrs, slash) => {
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
