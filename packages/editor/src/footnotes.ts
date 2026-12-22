// Writing a new footnote: the "Insert footnote" command, and `[^a]` and `[^a]:` as they are typed.
import type MarkdownIt from 'markdown-it';
import type { Node as PmNode, ResolvedPos } from 'prosemirror-model';
import { closeHistory } from 'prosemirror-history';
import { InputRule } from 'prosemirror-inputrules';
import { type Command, type EditorState, TextSelection } from 'prosemirror-state';

import { keyOf } from './notes.js';
import { fwmdSchema } from './schema.js';

const LABEL = String.raw`\[\^((?:\\.|[^\\\[\]\n\ufffc])*)\]`;
const REFERENCE = new RegExp(`${LABEL}$`);
const DEFINITION = new RegExp(`^${LABEL}:\\s$`);
const DEFINED = new RegExp(`^${LABEL}:`);

/** Whether the document holds a `[^label]:` definition for `label`, matched as the readers match labels. */
function isDefined(md: MarkdownIt, doc: PmNode, label: string): boolean {
  const key = keyOf(md, label);
  let found = false;
  doc.descendants((node) => {
    if (node.type !== fwmdSchema.nodes.note_def) return !found;
    const own = DEFINED.exec(node.textContent)?.[1];
    found ||= own !== undefined && keyOf(md, own) === key;
    return false;
  });
  return found;
}

/** A footnote reference can stand in text, but not in code, nor in a link's words. */
function takesReference($at: ResolvedPos): boolean {
  const { parent } = $at;
  return (
    parent.isTextblock &&
    !parent.type.spec.code &&
    parent.canReplaceWith($at.index(), $at.index(), fwmdSchema.nodes.note_ref) &&
    !$at.marks().some((mark) => mark.type === fwmdSchema.marks.code || mark.type === fwmdSchema.marks.link)
  );
}

/** The smallest number that no footnote or `[^n]` in the document uses, shown as text or kept as source. */
function freeLabel(doc: PmNode): string {
  const used = new Set<number>();
  const read = (text: string) => {
    for (const match of text.matchAll(/\[\^(\d+)\]/g)) used.add(Number(match[1]));
  };
  read(doc.textBetween(0, doc.content.size, '\n', '\n'));
  doc.descendants((node) => {
    if (typeof node.attrs.raw === 'string') read(node.attrs.raw);
  });
  let next = 1;
  while (used.has(next)) next++;
  return String(next);
}

/** Where a new definition goes: after the block that holds the last one, else at the end. */
function definitionPos(doc: PmNode): number {
  let after = -1;
  doc.forEach((block, pos) => {
    let holds = block.type === fwmdSchema.nodes.note_def;
    block.descendants((node) => {
      holds ||= node.type === fwmdSchema.nodes.note_def;
      return !holds;
    });
    if (holds) after = pos + block.nodeSize;
  });
  if (after >= 0) return after;
  // The empty line at the end stays at the end.
  const last = doc.lastChild!;
  const empty = last.type === fwmdSchema.nodes.paragraph && !last.content.size;
  return doc.content.size - (empty && doc.childCount > 1 ? last.nodeSize : 0);
}

export function canInsertFootnote(state: EditorState): boolean {
  return state.selection instanceof TextSelection && takesReference(state.selection.$to);
}

/**
 * Puts a reference after the selection and an empty definition after the other ones, with the caret in the note.
 * One Undo takes both back.
 */
export const insertFootnote: Command = (state, dispatch) => {
  if (!canInsertFootnote(state)) return false;
  if (!dispatch) return true;
  const label = freeLabel(state.doc);
  const { $to } = state.selection;
  const tr = state.tr.insert(
    $to.pos,
    fwmdSchema.nodes.note_ref.create({ raw: `[^${label}]` }, null, $to.marks()),
  );
  const text = `[^${label}]: `;
  const at = definitionPos(tr.doc);
  tr.insert(at, fwmdSchema.nodes.note_def.create(null, fwmdSchema.text(text)));
  tr.setSelection(TextSelection.create(tr.doc, at + 1 + text.length));
  dispatch(closeHistory(tr).scrollIntoView());
  return true;
};

export function footnoteInputRules(md: MarkdownIt): InputRule[] {
  return [
    // `[^a]` typed where `[^a]:` is defined. With no definition it is text (R-L0-7).
    new InputRule(REFERENCE, (state, match, start, end) => {
      const $start = state.doc.resolve(start);
      const escaped = $start.parent.textBetween(0, $start.parentOffset, '\n', '\n').endsWith('\\');
      if (escaped || !match[1].trim() || !takesReference($start) || !isDefined(md, state.doc, match[1])) return null;
      const ref = fwmdSchema.nodes.note_ref.create({ raw: match[0] }, null, $start.marks());
      return closeHistory(state.tr.replaceWith(start, end, ref));
    }),
    // A line that starts with `[^a]:` is a definition.
    new InputRule(DEFINITION, (state, match, start, end) => {
      const $start = state.doc.resolve(start);
      const { parent } = $start;
      const index = $start.index(-1);
      let plain = true;
      parent.forEach((child) => {
        plain &&= child.isText && !child.marks.length;
      });
      if (
        $start.parentOffset ||
        !match[1].trim() ||
        !plain ||
        parent.type !== fwmdSchema.nodes.paragraph ||
        Object.values(parent.attrs).some((value) => (Array.isArray(value) ? value.length : value)) ||
        !$start.node(-1).canReplaceWith(index, index + 1, fwmdSchema.nodes.note_def)
      ) {
        return null;
      }
      const rest = parent.textContent.slice(end - $start.start());
      const note = fwmdSchema.nodes.note_def.create(null, fwmdSchema.text(match[0] + rest));
      const tr = state.tr.replaceWith($start.before(), $start.after(), note);
      return closeHistory(tr.setSelection(TextSelection.create(tr.doc, start + match[0].length)));
    }),
  ];
}
