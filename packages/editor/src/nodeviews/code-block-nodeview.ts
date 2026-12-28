import type { Node as PmNode } from 'prosemirror-model';
import type { NodeView, ViewMutationRecord } from 'prosemirror-view';

function badgeLabel(node: PmNode): string {
  const info = String(node.attrs.info || '').trim();
  if (info && !info.startsWith('{')) return info.split(/\s+/)[0];
  const classes = (node.attrs.classes as readonly string[] | undefined) ?? [];
  return classes.length > 0 ? classes[0] : info;
}

/** A code block with a subtle header badge naming its language. */
export class CodeBlockNodeView implements NodeView {
  readonly dom: HTMLElement;
  readonly contentDOM: HTMLElement;

  private node: PmNode;
  private badgeEl: HTMLDivElement | null = null;

  constructor(node: PmNode, doc: Document) {
    this.node = node;
    const wrap = doc.createElement('div');
    wrap.className = 'fwmd-code-block-wrap';

    const label = badgeLabel(node);
    if (label) {
      const badge = doc.createElement('div');
      badge.className = 'fwmd-code-badge';
      badge.contentEditable = 'false';
      badge.textContent = label;
      this.badgeEl = badge;
      wrap.appendChild(badge);
    }

    const pre = doc.createElement('pre');
    pre.className = 'fwmd-code-pre';
    const code = doc.createElement('code');
    pre.appendChild(code);
    wrap.appendChild(pre);

    this.dom = wrap;
    this.contentDOM = code;
  }

  update(node: PmNode): boolean {
    if (node.type !== this.node.type) return false;
    if (node.attrs.info !== this.node.attrs.info) return false;
    this.node = node;
    if (this.badgeEl) this.badgeEl.textContent = badgeLabel(node);
    return true;
  }

  ignoreMutation(mutation: ViewMutationRecord): boolean {
    return !!this.badgeEl && (mutation.target === this.badgeEl || this.badgeEl.contains(mutation.target));
  }
}
