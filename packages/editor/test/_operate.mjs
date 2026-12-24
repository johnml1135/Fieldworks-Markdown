/** The real editor, and random changes to it, for the tests. */
import { TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { mountTestEditor } from './_dom-harness.mjs';
import { randomWord, textEdit } from './_random.mjs';

/** Mounts the real editor and also hands out its ProseMirror view. */
export function open(text, host = {}) {
  let view = null;
  const update = EditorView.prototype.updateState;
  EditorView.prototype.updateState = function (state) {
    if (this.dom.classList.contains('fwmd-pm')) view = this;
    return update.call(this, state);
  };
  const rewrites = [];
  const h = mountTestEditor(text, { freshDom: true, onRewrite: (block) => rewrites.push(block), ...host });
  view ??= (h.editor.setWritingSystems({}), view);
  return {
    ...h,
    rewrites,
    get view() {
      return view;
    },
    text: () => h.editor.getText(),
    destroy() {
      EditorView.prototype.updateState = update;
      h.destroy();
    },
  };
}

/** One random change to the document, by any of the ways it can change. */
export function operate(r, h) {
  const { view } = h;
  const { doc, schema } = view.state;
  const textPositions = [];
  doc.descendants((node, pos) => {
    if (node.isText) for (let i = 0; i <= node.nodeSize; i += 1 + r.int(5)) textPositions.push(pos + i);
  });
  const at = textPositions.length ? r.pick(textPositions) : 1;
  const select = (from, to = from) => view.dispatch(view.state.tr.setSelection(TextSelection.between(view.state.doc.resolve(from), view.state.doc.resolve(to))));
  const key = (name, opts) => {
    select(at);
    h.pressKey(h.pmEl(), name, opts);
  };
  const ops = {
    type: () => view.dispatch(view.state.tr.insertText(randomWord(r), at)),
    delete: () => view.dispatch(view.state.tr.delete(at, Math.min(doc.content.size, at + 1 + r.int(3)))),
    split: () => key('Enter'),
    break: () => key('Enter', { shiftKey: true }),
    join: () => key('Backspace'),
    heading: () => key(String(1 + r.int(3)), { ctrlKey: true, altKey: true, code: 'Digit1' }),
    bold: () => {
      const mark = schema.marks[r.pick(['strong', 'em', 'strike'])];
      view.dispatch(view.state.tr.addMark(at, Math.min(doc.content.size, at + 1 + r.int(6)), mark.create()));
    },
    removeBlock: () => {
      if (doc.childCount < 2) return;
      let pos = 0;
      const k = r.int(doc.childCount);
      for (let i = 0; i < k; i++) pos += doc.child(i).nodeSize;
      if (doc.child(k).type.name !== 'front_matter') view.dispatch(view.state.tr.delete(pos, pos + doc.child(k).nodeSize));
    },
    /** A `{...}` line added onto a block, or one taken away. */
    attrLine: () => {
      const blocks = [];
      doc.forEach((node, pos) => {
        if (node.isBlock && node.type.name !== 'front_matter' && 'lineAbove' in node.attrs) blocks.push([pos, node]);
      });
      if (!blocks.length) return;
      const [pos, node] = r.pick(blocks);
      if (node.attrs.lineAbove && r.next() < 0.4) {
        view.dispatch(
          view.state.tr.setNodeMarkup(pos, undefined, {
            ...node.attrs,
            id: null,
            classes: node.type.name === 'gloss_block' ? ['gloss'] : [],
            lang: null,
            dir: null,
            extraAttrs: [],
            lineAbove: false,
          }),
        );
      } else if (!node.attrs.lang) {
        view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, lang: `e${r.int(100)}`, lineAbove: true }));
      }
    },
    quickFix: () => h.editor.applyEdits([textEdit(r, h.text())]),
    outside: () => {
      const text = h.text();
      const change = textEdit(r, text);
      h.editor.setText(
        r.next() < 0.3 ? text.replace(/(\p{L}+)/u, '_$1_') : text.slice(0, change.from) + change.insert + text.slice(change.to),
      );
    },
  };
  const name = r.pick(Object.keys(ops));
  ops[name]();
  return name;
}

