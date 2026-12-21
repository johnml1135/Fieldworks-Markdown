import type { Node as PmNode } from 'prosemirror-model';
import type { EditorView, NodeView } from 'prosemirror-view';
import { toDomFwmdAttrs } from '../attrs.js';
import type { FwmdEditorHost } from '../host.js';

/**
 * Draws a picture as the image plus its caption (the Markdown alt text), so the
 * Writer never has to read `![caption](path){guid=...}`. The node's attrs stay
 * untouched, so serialising is unchanged. Pictures without a GUID are valid.
 */
export class ImageNodeView implements NodeView {
  readonly dom: HTMLElement;
  private img: HTMLImageElement;
  private caption: HTMLElement;
  private node: PmNode;

  constructor(
    node: PmNode,
    view: EditorView,
    private readonly host: FwmdEditorHost = {},
  ) {
    this.node = node;
    const doc = view.dom.ownerDocument;
    this.dom = doc.createElement('span');
    this.dom.className = 'fwmd-figure';
    this.img = doc.createElement('img');
    this.caption = doc.createElement('span');
    this.caption.className = 'fwmd-caption';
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
    this.caption.textContent = String(attrs.alt || '');
    this.caption.hidden = !attrs.alt;
  }

  update(node: PmNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.sync();
    return true;
  }

  ignoreMutation(): boolean {
    return true;
  }
}
