import type { Node as PmNode } from 'prosemirror-model';
import type { EditorView, NodeView } from 'prosemirror-view';
import {
  createFrontMatterPanel,
  type FrontMatterPanelHandle,
} from '../front-matter-panel.js';

export class FrontMatterNodeView implements NodeView {
  readonly dom: HTMLElement;
  private readonly toggleBtn: HTMLButtonElement;
  private readonly editorWrap: HTMLDivElement;
  private readonly panel: FrontMatterPanelHandle;

  private node: PmNode;
  private expanded = false;
  private lastEditable: boolean;
  private unsubscribeEditable?: () => void;

  constructor(
    node: PmNode,
    view: EditorView,
    getPos: () => number | undefined,
    private readonly isEditable: () => boolean,
    subscribeEditable?: (cb: () => void) => () => void,
  ) {
    this.node = node;
    this.lastEditable = isEditable();
    this.unsubscribeEditable = subscribeEditable?.(() => {
      if (this.isEditable() !== this.lastEditable) {
        this.syncExpanded();
      }
    });

    const doc = view.dom.ownerDocument;
    this.dom = doc.createElement('div');
    this.dom.className = 'fwmd-fm-card fwmd-frontmatter';
    this.dom.setAttribute('data-fwmd-front-matter', 'true');

    this.toggleBtn = doc.createElement('button');
    this.toggleBtn.type = 'button';
    this.toggleBtn.className = 'fwmd-fm-toggle';

    this.editorWrap = doc.createElement('div');
    this.editorWrap.className = 'fwmd-fm-editor';
    this.editorWrap.hidden = true;

    this.panel = createFrontMatterPanel({
      doc,
      view,
      isEditable,
      headerClassName: 'fwmd-fm-strip',
      summaryClassName: 'fwmd-fm-summary',
      textareaClassName: 'fwmd-fm-textarea',
      getPos,
      headerTrailingEl: this.toggleBtn,
      onHeaderClick: () => {
        this.expanded = !this.expanded;
        this.syncExpanded();
      },
    });
    this.panel.sync(String(node.attrs.raw || ''));

    this.editorWrap.appendChild(this.panel.textarea);
    this.dom.appendChild(this.panel.headerEl);
    this.dom.appendChild(this.editorWrap);

    this.syncExpanded();
  }

  private syncExpanded(): void {
    const editable = this.isEditable();
    this.lastEditable = editable;
    this.panel.setReadOnly(!editable);
    this.editorWrap.hidden = !this.expanded;
    this.dom.classList.toggle('is-expanded', this.expanded);
    const label = editable ? 'Edit metadata' : 'View metadata';
    this.toggleBtn.textContent = `${label} ${this.expanded ? '▴' : '▾'}`;
  }

  update(node: PmNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.panel.sync(String(node.attrs.raw || ''));
    if (this.isEditable() !== this.lastEditable) {
      this.syncExpanded();
    }
    return true;
  }

  stopEvent(event: Event): boolean {
    if (
      event.type === 'keydown' &&
      event instanceof KeyboardEvent &&
      (event.ctrlKey || event.metaKey) &&
      (event.key === 'z' || event.key === 'y' || event.key === 'Z')
    ) {
      return false;
    }
    return true;
  }

  ignoreMutation(): boolean {
    return true;
  }

  destroy(): void {
    this.panel.destroy();
    this.unsubscribeEditable?.();
    this.unsubscribeEditable = undefined;
  }
}
