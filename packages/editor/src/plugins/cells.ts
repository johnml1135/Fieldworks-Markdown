/**
 * A table cell is written as one line of text. Blocks can still get into one, by paste, drop or a command,
 * and whatever of them is not text would be left out of the file. They are made paragraphs of their text.
 */
import { isHistoryTransaction } from 'prosemirror-history';
import type { Node as PmNode } from 'prosemirror-model';
import { Plugin } from 'prosemirror-state';
import { type ElementAttrs, languageOf, pickElementAttrs } from '../attrs.js';
import { lineAttrs } from '../line-attrs.js';
import { APPLY_EDITS_META } from '../meta.js';
import { fwmdSchema } from '../schema.js';
import { addSpan } from './keep-attrs.js';

interface Paragraph {
  content: PmNode[];
  /** What the blocks it came out of say of its text, outermost first. */
  said: ElementAttrs[];
}

const oneLine = (text: string): string =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' ');

/** Of `attrs` only what says the language of the text: not the block's id, or a class such as `gloss`. */
function language(attrs: ElementAttrs | null): ElementAttrs[] {
  if (!attrs || !languageOf({ ...attrs })) return [];
  return [{ ...attrs, id: null, classes: attrs.classes.filter((c) => c === 'v' || c === 'a'), extraAttrs: [] }];
}

function paragraphsOf(node: PmNode, said: ElementAttrs[], out: Paragraph[]): void {
  const own = [...said, ...language(pickElementAttrs(node.attrs))];
  if (node.isTextblock) {
    const content: PmNode[] = [];
    node.forEach((child) => {
      content.push(child.isText ? fwmdSchema.text(child.text!.replace(/\n/g, ' '), child.marks) : child);
    });
    out.push({ content, said: own });
  } else if (node.isAtom) {
    // a gloss, raw HTML or front matter is its source; a rule has only its mark
    const text = node.type.name === 'horizontal_rule' ? '---' : oneLine(String(node.attrs.raw ?? ''));
    if (text) out.push({ content: [fwmdSchema.text(text)], said: own });
  } else {
    let line: ElementAttrs | null = null;
    node.forEach((child) => {
      if (child.type.name === 'attr_line') {
        line = lineAttrs(String(child.attrs.raw));
        return;
      }
      paragraphsOf(child, [...own, ...language(line)], out);
      line = null;
    });
  }
}

export function cellsHoldText(): Plugin {
  return new Plugin({
    appendTransaction(trs, _before, state) {
      if (!trs.some((t) => t.docChanged) || trs.some((t) => isHistoryTransaction(t) || t.getMeta(APPLY_EDITS_META))) return null;
      const cells = new Set<number>();
      trs.forEach((t, i) => {
        t.mapping.maps.forEach((map, step) => {
          map.forEach((_from, _to, a, b) => {
            const onward = (pos: number, side: -1 | 1) =>
              trs.slice(i + 1).reduce((at, next) => next.mapping.map(at, side), t.mapping.slice(step + 1).map(pos, side));
            state.doc.nodesBetween(onward(a, -1), onward(b, 1), (node, pos) => {
              if (!/^table_(cell|header)$/.test(node.type.name)) return !node.isTextblock;
              // a line straight in a cell is made a span by keepAttrs
              let other = false;
              node.forEach((child) => (other ||= child.type.name !== 'paragraph' && child.type.name !== 'attr_line'));
              if (other) cells.add(pos);
              return false;
            });
          });
        });
      });
      if (!cells.size) return null;
      const tr = state.tr;
      // from the end, so the positions before stay good
      for (const pos of [...cells].sort((a, b) => b - a)) {
        const cell = state.doc.nodeAt(pos)!;
        const out: Paragraph[] = [];
        paragraphsOf(cell, [], out);
        const paragraphs = out.map((p) => fwmdSchema.nodes.paragraph.create(null, p.content));
        if (!paragraphs.length) paragraphs.push(fwmdSchema.nodes.paragraph.create());
        tr.replaceWith(pos + 1, pos + cell.nodeSize - 1, paragraphs);
        let at = pos + 1;
        paragraphs.forEach((p, i) => {
          // innermost first, so that each one outside goes around it and the inner language wins
          if (p.content.size) for (const attrs of [...(out[i]?.said ?? [])].reverse()) addSpan(tr, at + 1, at + p.nodeSize - 1, attrs);
          at += p.nodeSize;
        });
      }
      return tr;
    },
  });
}
