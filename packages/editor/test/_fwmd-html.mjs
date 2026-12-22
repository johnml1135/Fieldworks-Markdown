/** Helpers for the attribute tests: what markdown-it-fwmd renders, and an edit of every block. */
import MarkdownIt from 'markdown-it';
import fwmd from 'markdown-it-fwmd';
import { Transform } from 'prosemirror-transform';

import { fwmdSchema, parseFwmd, serializeFwmd } from '../dist/core.js';

const md = new MarkdownIt({ html: true }).use(fwmd);

/** `[text]{attrs}` as `text {attrs}` when the span is all there is; the attribute text is untouched. */
function endForm(content) {
  if (!content.startsWith('[')) return content;
  let depth = 0;
  for (let i = 0; i < content.length; i++) {
    if (content[i] === '[') depth++;
    if (content[i] === ']' && --depth === 0) {
      const attrs = /^\{[^{}]*\}$/.exec(content.slice(i + 1));
      return attrs ? `${content.slice(1, i)} ${attrs[0]}` : content;
    }
  }
  return content;
}

/**
 * The writer puts a rewritten block's attributes on a span around all of it, which is the same text
 * in the same language. Only that move is forgiven: the attributes are then compared as they are.
 */
function onBlock(source) {
  return source
    .split('\n')
    .map((line) => {
      if (line.startsWith('|')) {
        return line.replace(/(\| *)(\[.*?\]\{[^{}]*\})(?= *\|)/g, (_all, bar, cell) => bar + endForm(cell));
      }
      const [, prefix, content] = /^((?: *(?:[-*>]|\d+\.|#{1,6}) +| *>)* *)(.*)$/.exec(line);
      return prefix + endForm(content);
    })
    .join('\n');
}

/** The rendered HTML with attributes in a fixed order, so only what a reader sees is compared. */
export function html(source) {
  return md
    .render(onBlock(source))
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
