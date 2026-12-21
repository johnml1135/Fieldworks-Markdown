import { DOMSerializer, type Node as PmNode } from 'prosemirror-model';
import { redo, undo } from 'prosemirror-history';
import { TextSelection } from 'prosemirror-state';
import type { EditorView, NodeView } from 'prosemirror-view';
import { toDomFwmdAttrs } from '../attrs.js';
import type { FwmdEditorHost } from '../host.js';
import { parseFwmd } from '../parse.js';
import { fwmdSchema } from '../schema.js';

/**
 * Escapes a `[` or `]` that has no partner, and turns line breaks into spaces,
 * so a typed caption can never break the `![caption](path)` line it lives in.
 * Balanced pairs and already-escaped brackets are left alone.
 */
export function sanitizeCaption(raw: string): string {
  const text = raw.replace(/\s*[\r\n]+\s*/g, ' ');
  const open: number[] = [];
  const bad = new Set<number>();
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') i++;
    else if (ch === '[') open.push(i);
    else if (ch === ']') {
      if (open.length) open.pop();
      else bad.add(i);
    }
  }
  for (const i of open) bad.add(i);
  if (!bad.size) return text;
  let out = '';
  for (let i = 0; i < text.length; i++) out += bad.has(i) ? `\\${text[i]}` : text[i];
  return out;
}

/**
 * Draws a picture as the image plus its caption (the Markdown alt text), so the
 * Writer never has to read `![caption](path){guid=...}`. Pictures without a GUID
 * are valid.
 *
 * The caption is a plain-text contenteditable field inside the atom node view.
 * Each edit dispatches one `setNodeMarkup` that changes only `alt`; src, title,
 * id, classes, guid and extra attributes are copied through untouched, so the
 * serialiser reproduces the line byte for byte apart from the caption. At rest
 * the caption shows its formatting (emphasis, language spans); while focused it
 * shows the raw caption text so formatting survives editing exactly. Edits are
 * dispatched on input outside IME composition and once on compositionend, so
 * Tamil and Arabic composition never sees a re-render mid-composition.
 */
export class ImageNodeView implements NodeView {
  readonly dom: HTMLElement;
  private img: HTMLImageElement;
  private caption: HTMLElement;
  private node: PmNode;
  private composing = false;
  private editing = false;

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
    this.img = doc.createElement('img');
    this.caption = doc.createElement('span');
    this.caption.className = 'fwmd-caption';
    this.caption.setAttribute('contenteditable', 'plaintext-only');
    this.caption.setAttribute('role', 'textbox');
    this.caption.setAttribute('aria-label', 'Caption');
    this.caption.setAttribute('data-placeholder', 'Add a caption');
    this.caption.spellcheck = true;
    this.caption.addEventListener('focus', () => this.onFocus());
    this.caption.addEventListener('blur', () => this.onBlur());
    this.caption.addEventListener('input', () => {
      if (!this.composing) this.commit();
    });
    this.caption.addEventListener('compositionstart', () => {
      this.composing = true;
    });
    this.caption.addEventListener('compositionend', () => {
      this.composing = false;
      this.commit();
    });
    this.caption.addEventListener('keydown', (e) => this.onKeyDown(e));
    this.caption.addEventListener('paste', (e) => {
      e.preventDefault();
      const text = e.clipboardData?.getData('text/plain') ?? '';
      if (text) doc.execCommand('insertText', false, text.replace(/[\r\n]+/g, ' '));
    });
    this.dom.append(this.img, this.caption);
    this.img.addEventListener('load', () => this.report(true));
    this.img.addEventListener('error', () => this.report(false));
    this.sync();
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
    this.syncCaption();
  }

  /** Shows the caption: raw text while editing, formatted at rest. */
  private syncCaption(): void {
    const alt = String(this.node.attrs.alt || '');
    if (this.editing) {
      // Leave the field alone when it already holds this text (the Writer's own keystrokes).
      if ((this.caption.textContent ?? '') !== alt) this.caption.textContent = alt;
    } else {
      this.renderFormatted(alt);
    }
  }

  private renderFormatted(alt: string): void {
    this.caption.textContent = '';
    if (!alt) return;
    const parsed = parseFwmd(alt);
    const para = parsed.ok ? parsed.doc.firstChild : null;
    if (para && parsed.ok && parsed.doc.childCount === 1 && para.type.name === 'paragraph') {
      this.caption.append(DOMSerializer.fromSchema(fwmdSchema).serializeFragment(para.content));
    } else {
      this.caption.textContent = alt;
    }
  }

  private onFocus(): void {
    this.editing = true;
    this.caption.textContent = String(this.node.attrs.alt || '');
  }

  private onBlur(): void {
    if (this.composing) {
      this.composing = false;
    }
    this.commit();
    this.editing = false;
    this.syncCaption();
  }

  private commit(): void {
    const pos = this.getPos();
    if (pos === undefined) return;
    const alt = sanitizeCaption(this.caption.textContent ?? '');
    if (alt === String(this.node.attrs.alt || '')) return;
    this.view.dispatch(this.view.state.tr.setNodeMarkup(pos, undefined, { ...this.node.attrs, alt }));
  }

  private leave(): void {
    this.commit();
    const pos = this.getPos();
    this.view.focus();
    if (pos !== undefined) {
      const after = Math.min(pos + this.node.nodeSize, this.view.state.doc.content.size);
      this.view.dispatch(this.view.state.tr.setSelection(TextSelection.near(this.view.state.doc.resolve(after), -1)));
    }
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (e.key === 'Enter' || e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.leave();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'z' || k === 'y') {
        // Undo and redo belong to the editor history, not the browser's field history.
        e.preventDefault();
        e.stopPropagation();
        this.commit();
        const run = k === 'y' || e.shiftKey ? redo : undo;
        run(this.view.state, this.view.dispatch);
      }
    }
  }

  update(node: PmNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.sync();
    return true;
  }

  stopEvent(event: Event): boolean {
    const t = event.target as globalThis.Node | null;
    if (!t || !this.caption.contains(t)) return false;
    return true;
  }

  ignoreMutation(): boolean {
    return true;
  }
}
