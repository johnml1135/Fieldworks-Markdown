/**
 * Which blocks the `{...}` lines mark (spec R-L1-18 to R-L1-20). The lines stay their own nodes and the blocks
 * below never carry their attributes, so this is only for what the editor shows and reports.
 */
import type { Node as PmNode } from 'prosemirror-model';
import { type AttrPair, type ElementAttrs, elementAttrs, mergeElementAttrs } from './attrs.js';
import { getParser } from './parse.js';

export interface MarkedBlock {
  pos: number;
  node: PmNode;
  attrs: ElementAttrs;
}

const read = new Map<string, ElementAttrs | null>();

/** What a `{...}` line says: all classes, the first id, and the later value of any other key. */
export function lineAttrs(raw: string): ElementAttrs | null {
  let found = read.get(raw);
  if (found === undefined) {
    const pairs: AttrPair[] = getParser().parse(raw, {}).find((t) => t.type === 'fwmd_attr_line')?.meta.pairs ?? [];
    const out = new Map<string, string>();
    for (const [k, v] of pairs) {
      if (k === 'class') out.set(k, out.has(k) ? `${out.get(k)} ${v}` : v);
      else if (k !== 'id' || !out.has(k)) out.set(k, v);
    }
    found = out.size ? elementAttrs([...out]) : null;
    if (read.size > 500) read.clear();
    read.set(raw, found);
  }
  return found;
}

const both = (outer: ElementAttrs | null, inner: ElementAttrs | null): ElementAttrs | null =>
  outer && inner ? mergeElementAttrs(outer, inner) : (outer ?? inner);

export function markedBlocks(doc: PmNode): MarkedBlock[] {
  const out: MarkedBlock[] = [];
  /** `items` marks every block here; `pending` comes from before; what is left over goes on. */
  const walk = (parent: PmNode, start: number, pending: ElementAttrs | null, items: ElementAttrs | null, tight: boolean): ElementAttrs | null => {
    parent.forEach((node, offset) => {
      const pos = start + offset;
      const name = node.type.name;
      if (name === 'attr_line') {
        pending = node.attrs.lost ? null : lineAttrs(String(node.attrs.raw));
        return;
      }
      // An empty paragraph writes nothing, so the file does not have it.
      if (name === 'front_matter' || (name === 'paragraph' && !node.content.size)) return;
      const own = pending;
      pending = null;
      // A definition takes what a line above it says (R-L1-27).
      if (name === 'raw_html_block' || name === 'note_def') return;
      if (name === 'list_item') {
        pending = walk(node, pos + 1, null, own, tight);
        return;
      }
      // The paragraph of a tight list item takes none.
      const attrs = name === 'paragraph' && tight && parent.type.name === 'list_item' ? null : both(items, own);
      if (attrs) out.push({ pos, node, attrs });
      if (name === 'blockquote' || name === 'fenced_div') pending = walk(node, pos + 1, null, null, false);
      else if (name === 'bullet_list' || name === 'ordered_list') pending = walk(node, pos + 1, null, null, node.attrs.tight !== false);
    });
    return pending;
  };
  walk(doc, 0, null, null, false);
  return out;
}
