import { loadedSince } from '../meta.js';
import { type Command, type EditorState, Plugin, PluginKey, TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { ACTIONS, type EditorAction, tooltipOf } from '../actions.js';
import { getActiveBlockType } from '../commands.js';
import type { WritingSystemOverride } from '../host.js';
import { createFloatingOverlay } from './floating-overlay.js';
import { type LinkPopoverHandle, openLinkPopover } from './link-popover.js';
import { formatShortcut } from './shortcut.js';
import { isSlashMenuOpen } from './slash-menu.js';
import { getActiveWritingSystemFromState } from './ws-decorations.js';
import { buildWsPickerDropdownContent } from './ws-picker.js';

export const bubbleMenuPluginKey = new PluginKey('fwmd-bubble-menu');

export interface BubbleMenuPluginOptions {
  isEditable: () => boolean;
  subscribeEditable?: (cb: () => void) => () => void;
  getHostWs?: () => Record<string, WritingSystemOverride>;
}

export function bubbleMenuPlugin(options: BubbleMenuPluginOptions): Plugin {
  return new Plugin({
    key: bubbleMenuPluginKey,
    view(editorView) {
      const doc = editorView.dom.ownerDocument;
      if (!doc || typeof doc.createElement !== 'function') {
        return {};
      }

      const menuEl = doc.createElement('div');
      menuEl.className = 'fwmd-bubble-menu';
      menuEl.setAttribute('role', 'toolbar');
      menuEl.setAttribute('aria-label', 'Selection formatting');
      doc.body.appendChild(menuEl);

      const wsDropdownEl = doc.createElement('div');
      wsDropdownEl.className = 'fwmd-dropdown';
      wsDropdownEl.setAttribute('role', 'menu');
      doc.body.appendChild(wsDropdownEl);

      let linkPopover: LinkPopoverHandle | null = null;
      let suppressed = false;
      // The menu stands over the line above the selection, where it would take a drop.
      let dragging = false;

      const wsOverlay = createFloatingOverlay({
        doc,
        el: wsDropdownEl,
        estimatedSize: { width: 250, height: 280 },
        ignoredOutsideEls: () => [menuEl],
        onClose: (reason) => {
          if (reason === 'escape') suppressed = true;
        },
      });

      const menuOverlay = createFloatingOverlay({
        doc,
        el: menuEl,
        estimatedSize: { width: 330, height: 36 },
        placement: 'above',
        align: 'center',
        gap: 6,
        dismissOnOutsideClick: false,
        onClose: (reason) => {
          if (reason === 'escape') suppressed = true;
          wsOverlay.close('programmatic');
        },
      });

      const closeWsDropdown = () => {
        wsOverlay.close('programmatic');
      };

      const hide = () => {
        menuOverlay.close('programmatic');
      };

      const runCmd = (cmd: Command) => {
        closeWsDropdown();
        cmd(editorView.state, editorView.dispatch, editorView);
        editorView.focus();
      };

      const makeBtn = (
        { label, className }: { label: string; className?: string },
        title: string,
        onClick: (btn: HTMLButtonElement) => void,
      ): HTMLButtonElement => {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = className ? `fwmd-tb-btn ${className}` : 'fwmd-tb-btn';
        btn.textContent = label;
        btn.title = title;
        btn.setAttribute('aria-label', title);
        btn.addEventListener('mousedown', (e) => e.preventDefault());
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          onClick(btn);
        });
        return btn;
      };

      /** The buttons that show as pressed while their action is on. */
      const toggles: [HTMLButtonElement, (state: EditorState) => boolean][] = [];
      const actionBtn = (
        action: EditorAction & { button: { label: string; className?: string } },
        title: string,
        onClick: (btn: HTMLButtonElement) => void,
      ) => {
        const btn = makeBtn(action.button, title, onClick);
        if (action.isActive) toggles.push([btn, action.isActive]);
        return btn;
      };
      const { bold, italic, strike, code, link, vernacular, analysis } = ACTIONS;

      const [boldBtn, italicBtn, strikeBtn, codeBtn] = [bold, italic, strike, code].map((action) =>
        actionBtn(action, formatShortcut(tooltipOf(action)), () => runCmd(action.run)),
      );
      const linkBtn = actionBtn(link, formatShortcut(tooltipOf(link, link.title)), (btn) => {
        closeWsDropdown();
        linkPopover = openLinkPopover({ view: editorView, anchorEl: btn });
      });

      const sep = doc.createElement('span');
      sep.className = 'fwmd-tb-sep';

      const vBtn = actionBtn(vernacular, formatShortcut(tooltipOf(vernacular, 'Vernacular (.v)')), () => runCmd(vernacular.run));
      const aBtn = actionBtn(analysis, formatShortcut(tooltipOf(analysis, 'Analysis (.a)')), () => runCmd(analysis.run));
      const langBtn = makeBtn({ label: 'Lang ▾', className: 'fwmd-tb-dropdown-btn' }, 'Choose writing system', (btn) => {
        if (wsOverlay.isOpen()) {
          closeWsDropdown();
          return;
        }
        buildWsPickerDropdownContent({
          doc,
          view: editorView,
          hostWs: options.getHostWs?.(),
          container: wsDropdownEl,
          onClose: closeWsDropdown,
        });
        wsOverlay.open(btn);
      });

      menuEl.appendChild(boldBtn);
      menuEl.appendChild(italicBtn);
      menuEl.appendChild(strikeBtn);
      menuEl.appendChild(codeBtn);
      menuEl.appendChild(linkBtn);
      menuEl.appendChild(sep);
      menuEl.appendChild(vBtn);
      menuEl.appendChild(aBtn);
      menuEl.appendChild(langBtn);

      const setPressed = (btn: HTMLButtonElement, active: boolean) => {
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      };

      const updateView = (view: EditorView) => {
        const state = view.state;
        const sel = state.selection;
        const shouldShow =
          !suppressed &&
          !dragging &&
          options.isEditable() &&
          !sel.empty &&
          sel instanceof TextSelection &&
          getActiveBlockType(state) !== 'code_block' &&
          !isSlashMenuOpen(state);

        if (!shouldShow) {
          hide();
          return;
        }

        for (const [btn, isActive] of toggles) setPressed(btn, isActive(state));

        const activeWs = getActiveWritingSystemFromState(state);
        setPressed(langBtn, !!(activeWs && !activeWs.via));
        langBtn.textContent = activeWs?.lang && !activeWs.via ? `${activeWs.lang} ▾` : 'Lang ▾';

        const start = view.coordsAtPos(sel.from);
        const end = view.coordsAtPos(sel.to);
        menuOverlay.open({
          left: start.left,
          right: end.right,
          top: start.top,
          bottom: start.bottom,
        });
      };

      const onBlur = (e: FocusEvent) => {
        const next = e.relatedTarget as Node | null;
        if (next && (menuEl.contains(next) || wsDropdownEl.contains(next))) return;
        menuOverlay.close('blur');
      };

      editorView.dom.addEventListener('blur', onBlur);

      const onDragStart = () => {
        dragging = true;
        hide();
      };
      const onDragDone = () => {
        dragging = false;
      };
      editorView.dom.addEventListener('dragstart', onDragStart);
      // on the document, as a move takes away the node the drag started on
      doc.addEventListener('dragend', onDragDone, true);
      doc.addEventListener('drop', onDragDone, true);

      const unsubEditable = options.subscribeEditable?.(() => {
        if (!options.isEditable()) hide();
      });

      return {
        update(view, prevState) {
          if (loadedSince(view.state, prevState)) linkPopover?.close();
          if (!view.state.selection.eq(prevState.selection)) {
            suppressed = false;
          }
          updateView(view);
        },
        destroy() {
          unsubEditable?.();
          linkPopover?.destroy();
          editorView.dom.removeEventListener('blur', onBlur);
          editorView.dom.removeEventListener('dragstart', onDragStart);
          doc.removeEventListener('dragend', onDragDone, true);
          doc.removeEventListener('drop', onDragDone, true);
          wsOverlay.destroy();
          menuOverlay.destroy();
        },
      };
    },
  });
}
