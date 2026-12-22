import { Fragment, Slice, type Node as PmNode } from 'prosemirror-model';
import { keymap } from 'prosemirror-keymap';
import { redo, undo } from 'prosemirror-history';
import { EditorState, Plugin, TextSelection, type Transaction } from 'prosemirror-state';
import { Decoration, DecorationSet, EditorView, type NodeView } from 'prosemirror-view';
import { toDomFwmdAttrs } from '../attrs.js';
import type { FwmdEditorHost } from '../host.js';
import { parseFwmd } from '../parse.js';
import { markKeyBindings } from '../commands.js';
import { keepAttrsPlugin } from '../plugins/keep-attrs.js';
import { fwmdSchema } from '../schema.js';
import { serializeBlock } from '../serialize.js';

const BRACE = '\uE000';
const EMPTY_CAPTION = 'fwmd-caption-empty';

/** The caption's inline content as an editor document: one paragraph. */
function captionDoc(alt: string): PmNode {
  const schema = fwmdSchema;
  if (alt) {
    const parsed = parseFwmd(alt);
    const para = parsed.ok ? parsed.doc.firstChild : null;
    if (para && parsed.ok && parsed.doc.childCount === 1 && para.type.name === 'paragraph') {
      return schema.topNodeType.create(null, para);
    }
    // Block syntax (a heading, a list): show it as the plain words it is, not as markup.
    return schema.topNodeType.create(null, schema.nodes.paragraph.create(null, schema.text(alt)));
  }
  return schema.topNodeType.create(null, schema.nodes.paragraph.create());
}

/** What the caption stores for an editor document: the paragraph's Markdown, on one line. */
export function docToAlt(doc: PmNode): string {
  // A typed `{` is a letter, not the start of an attribute block; the body serializer leaves it bare.
  const mapText = (frag: Fragment): Fragment => {
    const out: PmNode[] = [];
    frag.forEach((n) => {
      // In a code span a backslash is literal, so a `{` there needs no escape.
      if (n.isText) {
        const code = n.marks.some((m) => m.type.name === 'code');
        out.push(code ? n : fwmdSchema.text((n.text as string).replace(/\{/g, BRACE), n.marks));
      }
      else out.push(n.copy(mapText(n.content)));
    });
    return Fragment.from(out);
  };
  const para = doc.firstChild as PmNode;
  const text = serializeBlock(para.copy(mapText(para.content)));
  return text.replace(/\s*[\r\n]+\s*/g, ' ').replace(new RegExp(BRACE, 'g'), '\\{');
}

/** Pasted content becomes inline content only, joined with spaces, so the caption stays one paragraph. */
function flattenSlice(slice: Slice): Slice {
  const out: PmNode[] = [];
  const walk = (frag: Fragment): void => {
    frag.forEach((n) => {
      if (n.isInline) {
        if (n.type.name !== 'hard_break') out.push(n);
        else out.push(fwmdSchema.text(' '));
      } else {
        if (out.length) out.push(fwmdSchema.text(' '));
        walk(n.content);
      }
    });
  };
  walk(slice.content);
  return new Slice(Fragment.from(out), 0, 0);
}

/**
 * Draws a picture as the image plus its caption (the Markdown alt text), so the
 * Writer never has to read `![caption](path){guid=...}`. Pictures without a GUID
 * are valid.
 *
 * The caption is a small nested ProseMirror editor (one paragraph, the inline schema
 * and marks of the main editor), so emphasis, language spans and the rest stay
 * rendered while the Writer types; no markup is ever shown. The editor is only
 * created from the stored alt; it never writes back until the Writer changes the
 * caption, so an untouched picture line is reproduced byte for byte. Each change
 * dispatches one `setNodeMarkup` on the outer editor that changes only `alt`; src,
 * title, id, classes, guid and extra attributes are copied through untouched.
 * Undo and redo go to the outer editor history, which also covers caption edits.
 * The caption stays a single paragraph (Enter and Escape leave it, pastes are
 * flattened). Block syntax in a stored caption (a heading, a list) shows as plain
 * words rather than markup.
 */
export class ImageNodeView implements NodeView {
  readonly dom: HTMLElement;
  private img: HTMLImageElement;
  private caption: HTMLElement;
  private node: PmNode;
  /** The nested caption editor. */
  readonly captionView: EditorView;
  /** The alt the nested editor currently shows; an outer change to anything else resets it. */
  private shownAlt: string;

  constructor(
    node: PmNode,
    private readonly view: EditorView,
    private readonly getPos: () => number | undefined,
    private readonly host: FwmdEditorHost = {},
  ) {
    this.node = node;
    const doc = view.dom.ownerDocument;
    this.dom = doc.createElement('span');
    this.dom.className = 'fwmd-figure';
    Object.assign(this.dom, { fwmdGetPos: getPos });
    this.img = doc.createElement('img');
    this.caption = doc.createElement('span');
    this.shownAlt = String(node.attrs.alt || '');
    this.captionView = new EditorView(
      { mount: this.caption },
      {
        state: this.captionState(this.shownAlt),
        attributes: {
          class: 'fwmd-caption',
          role: 'textbox',
          'aria-label': 'Caption',
          'aria-multiline': 'false',
        },
        dispatchTransaction: (tr) => this.onCaptionTransaction(tr),
        handleKeyDown: (_v, e) => this.onKeyDown(e),
        transformPasted: flattenSlice,
        clipboardTextParser: (text) =>
          new Slice(Fragment.from(text.replace(/[\r\n]+/g, ' ') ? fwmdSchema.text(text.replace(/[\r\n]+/g, ' ')) : []), 0, 0),
      },
    );
    Object.assign(this.caption, { fwmdCaptionView: this.captionView });
    this.dom.append(this.img, this.caption);
    this.img.addEventListener('load', () => this.report(true));
    this.img.addEventListener('error', () => this.report(false));
    this.sync();
  }

  private captionState(alt: string): EditorState {
    return EditorState.create({
      doc: captionDoc(alt),
      plugins: [
        keymap(markKeyBindings()),
        keepAttrsPlugin(),
        new Plugin({
          props: {
            decorations: (state) =>
              state.doc.textContent === ''
                ? DecorationSet.create(state.doc, [
                    Decoration.node(0, state.doc.firstChild!.nodeSize, {
                      class: EMPTY_CAPTION,
                      'data-placeholder': 'Add a caption',
                    }),
                  ])
                : null,
          },
        }),
      ],
    });
  }

  private report(loaded: boolean): void {
    this.dom.classList.toggle('fwmd-figure-broken', !loaded);
    this.host.onImageLoad?.({
      src: String(this.node.attrs.src || ''),
      loaded,
      naturalWidth: loaded ? this.img.naturalWidth : 0,
    });
  }

  private sync(): void {
    const { attrs } = this.node;
    for (const a of [...this.img.getAttributeNames()]) this.img.removeAttribute(a);
    for (const [k, v] of Object.entries(
      toDomFwmdAttrs({
        id: attrs.id,
        classes: attrs.classes,
        lang: attrs.lang,
        dir: attrs.dir,
        guid: attrs.guid,
        extraAttrs: attrs.extraAttrs,
      }),
    )) {
      this.img.setAttribute(k, v);
    }
    const src = String(attrs.src || '');
    this.img.setAttribute('src', this.host.resolveImageSrc ? this.host.resolveImageSrc(src) : src);
    this.img.setAttribute('alt', String(attrs.alt || ''));
    if (attrs.title) this.img.setAttribute('title', String(attrs.title));
    // The caption changed from outside (undo, redo, a source edit): show it.
    const alt = String(attrs.alt || '');
    if (alt !== this.shownAlt) {
      this.shownAlt = alt;
      const state = this.captionState(alt);
      this.captionView.updateState(state);
      if (this.captionView.hasFocus()) {
        this.captionView.dispatch(
          this.captionView.state.tr.setSelection(TextSelection.atEnd(this.captionView.state.doc)),
        );
      }
    }
  }

  private onCaptionTransaction(tr: Transaction): void {
    const inner = this.captionView;
    if (tr.docChanged && (tr.doc.childCount !== 1 || tr.doc.firstChild!.type.name !== 'paragraph')) return;
    inner.updateState(inner.state.apply(tr));
    if (!tr.docChanged) return;
    const pos = this.getPos();
    if (pos === undefined) return;
    const alt = docToAlt(inner.state.doc);
    if (alt === this.shownAlt) return;
    this.shownAlt = alt;
    this.view.dispatch(this.view.state.tr.setNodeMarkup(pos, undefined, { ...this.node.attrs, alt }));
  }

  private leave(): void {
    const pos = this.getPos();
    this.view.focus();
    if (pos !== undefined) {
      const after = Math.min(pos + this.node.nodeSize, this.view.state.doc.content.size);
      this.view.dispatch(this.view.state.tr.setSelection(TextSelection.near(this.view.state.doc.resolve(after), -1)));
    }
  }

  private onKeyDown(e: KeyboardEvent): boolean {
    // Mid-composition, Enter picks an IME candidate and Ctrl+Z belongs to the IME.
    if (e.isComposing || e.keyCode === 229 || this.captionView.composing) return false;
    if (e.key === 'Enter' || e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.leave();
      return true;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'z' || k === 'y') {
        // Undo and redo belong to the editor history, not the caption's own.
        e.preventDefault();
        e.stopPropagation();
        const run = k === 'y' || e.shiftKey ? redo : undo;
        run(this.view.state, this.view.dispatch);
        return true;
      }
    }
    return false;
  }

  update(node: PmNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.sync();
    return true;
  }

  stopEvent(event: Event): boolean {
    const t = event.target as globalThis.Node | null;
    return !!t && this.caption.contains(t);
  }

  ignoreMutation(): boolean {
    return true;
  }

  destroy(): void {
    this.captionView.destroy();
  }
}
