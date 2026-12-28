import { loadedSince } from '../meta.js';
import { type Command, type EditorState, Plugin, PluginKey } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { ACTIONS, type CommandAction, type EditorAction, tooltipOf } from '../actions.js';
import {
  type ActiveBlockType,
  getActiveBlockType,
  isInTable,
  isMarkAllowedAtSelection,
} from '../commands.js';
import { afterBlock, fieldAt, isBlocked, setBlocked } from '../field.js';
import { createFrontMatterPanel } from '../front-matter-panel.js';
import type { ControlsMode, ToolbarMode, WritingSystemOverride } from '../host.js';
import { getMetaDefaults } from '../ws-resolve.js';
import { createFloatingOverlay } from './floating-overlay.js';
import { type LinkPopoverHandle, openLinkPopover } from './link-popover.js';
import { buildMenuActions, getMenuGroupActions, type MenuGroup } from './menu-actions.js';
import { createMenuSearchController, type MenuSearchController } from './menu-search.js';
import { formatShortcut } from './shortcut.js';
import { getMetaFromState } from './ws-decorations.js';
import { buildWsPickerDropdownContent, createWsDropdownButton } from './ws-picker.js';

export const toolbarPluginKey = new PluginKey('fwmd-toolbar');

export interface ToolbarPluginOptions {
  mode: ToolbarMode;
  getControls?: () => ControlsMode;
  subscribeControls?: (cb: () => void) => () => void;
  /** Opens the source in the host's text editor; absent, there is no Source button. */
  onRequestNativeSource?: () => void;
  isEditable: () => boolean;
  subscribeEditable?: (cb: () => void) => () => void;
  getHostWs?: () => Record<string, WritingSystemOverride>;
}

interface ToolbarController {
  openMenuSearch: () => void;
  setFormatRowOpen: (open: boolean) => void;
  toggleMetaDrawer: () => void;
}

const toolbarControllers = new WeakMap<EditorView, ToolbarController>();

export function openMenuSearchOnView(view: EditorView): void {
  toolbarControllers.get(view)?.openMenuSearch();
}

export function setFormatRowOpenOnView(view: EditorView, open: boolean): void {
  toolbarControllers.get(view)?.setFormatRowOpen(open);
}

const BLOCK_LABELS: Record<ActiveBlockType, string> = {
  paragraph: 'Paragraph',
  heading1: 'H1',
  heading2: 'H2',
  heading3: 'H3',
  heading4: 'H4',
  heading5: 'H5',
  heading6: 'H6',
  blockquote: 'Quote',
  code_block: 'Code',
};

const GROUP_MENUS: Record<MenuGroup, { label: string; title: string; ariaLabel: string }> = {
  block: { label: 'Paragraph ▾', title: 'Block type', ariaLabel: 'Block type' },
  table: { label: 'Table ▾', title: 'Table commands', ariaLabel: 'Table' },
  section: { label: 'Section ▾', title: 'Insert example group or language section', ariaLabel: 'Section' },
};

const INLINE_FORMAT_ACTIONS = [ACTIONS.bold, ACTIONS.italic, ACTIONS.strike, ACTIONS.code] as const;
const FULL_BLOCK_FORMAT_ACTIONS = [ACTIONS.ordered, ACTIONS.quote, ACTIONS.divider] as const;

type SvgSpec = { tag: string; attrs: Record<string, string> };

function createSvgIcon(
  doc: Document,
  svgAttrs: Record<string, string>,
  children: readonly SvgSpec[],
  fallbackText: string,
): SVGSVGElement | HTMLElement {
  if (typeof doc.createElementNS !== 'function') {
    const span = doc.createElement('span');
    span.textContent = fallbackText;
    return span;
  }
  const ns = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(ns, 'svg');
  for (const [k, v] of Object.entries(svgAttrs)) svg.setAttribute(k, v);
  for (const child of children) {
    const el = doc.createElementNS(ns, child.tag);
    for (const [k, v] of Object.entries(child.attrs)) el.setAttribute(k, v);
    svg.appendChild(el);
  }
  return svg;
}

const INSERT_DROPDOWN_ORDER = [
  'ins-table',
  'ins-gloss',
  'ins-footnote',
  'ins-example-group',
  'ins-section-v',
  'ins-section-a',
] as const;

const createSearchIconSvg = (doc: Document) =>
  createSvgIcon(
    doc,
    { viewBox: '0 0 16 16', width: '13', height: '13', 'aria-hidden': 'true', class: 'fwmd-search-icon' },
    [
      { tag: 'circle', attrs: { cx: '7', cy: '7', r: '4.5', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5' } },
      { tag: 'line', attrs: { x1: '10.5', y1: '10.5', x2: '14', y2: '14', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round' } },
    ],
    '⌕',
  );

function appendAll(parent: HTMLElement, nodes: readonly (Node | null | undefined)[]): void {
  for (const node of nodes) {
    if (node) parent.appendChild(node);
  }
}

export function toolbarPlugin(options: ToolbarPluginOptions): Plugin {
  if (options.mode === 'none') {
    return new Plugin({ key: toolbarPluginKey });
  }

  return new Plugin({
    key: toolbarPluginKey,
    view(editorView) {
      const doc = editorView.dom.ownerDocument;
      if (!doc || typeof doc.createElement !== 'function') {
        return {};
      }

      const isCompact = options.mode === 'compact';
      const isFewer = () => !isCompact && (options.getControls?.() ?? 'fewer') === 'fewer';
      const el = <K extends 'div' | 'span' | 'button' | 'kbd'>(tag: K, className?: string): HTMLElementTagNameMap[K] => {
        const node = doc.createElement(tag);
        if (className) node.className = className;
        return node;
      };

      const toolbarEl = el('div', isCompact ? 'fwmd-toolbar is-compact' : 'fwmd-toolbar');
      toolbarEl.setAttribute('role', 'toolbar');
      toolbarEl.setAttribute('aria-label', 'Formatting');

      const mainRow = el('div', 'fwmd-toolbar-main');
      const leftGroup = el('div', 'fwmd-toolbar-left');
      const rightGroup = el('div', 'fwmd-toolbar-right');
      mainRow.appendChild(leftGroup);
      if (!isCompact) mainRow.appendChild(rightGroup);

      const formatRow = el('div', 'fwmd-toolbar-format-row');
      formatRow.hidden = true;
      const formatInlineGroup = el('div', 'fwmd-toolbar-format-inline');
      const narrowToolsRow = el('div', 'fwmd-toolbar-narrow-tools');
      narrowToolsRow.hidden = true;
      formatRow.appendChild(formatInlineGroup);
      if (!isCompact) formatRow.appendChild(narrowToolsRow);

      const metaDrawer = el('div', 'fwmd-toolbar-meta-drawer');
      metaDrawer.hidden = true;
      appendAll(toolbarEl, [mainRow, formatRow, isCompact ? null : metaDrawer]);

      const dropdownEl = el('div', 'fwmd-dropdown');
      dropdownEl.setAttribute('role', 'menu');
      doc.body.appendChild(dropdownEl);

      let activeDropdown: string | null = null;
      let formatRowOpen = false;
      let narrowToolsOpen = false;
      let metaDrawerOpen = false;
      let linkPopover: LinkPopoverHandle | null = null;

      const dropdownOverlay = createFloatingOverlay({
        doc,
        el: dropdownEl,
        ignoredOutsideEls: () => [toolbarEl],
        onClose: (reason) => {
          activeDropdown = null;
          if (reason === 'escape') editorView.focus();
        },
      });
      const closeDropdown = () => dropdownOverlay.close('programmatic');

      const runCmd = (cmd: Command) => {
        if (!options.isEditable()) return;
        closeDropdown();
        cmd(editorView.state, editorView.dispatch, editorView);
        editorView.focus();
      };

      const allButtons: HTMLButtonElement[] = [];
      const toggles: [HTMLButtonElement, (state: EditorState) => boolean][] = [];

      const makeBtn = (opts: {
        label?: string;
        title: string;
        ariaLabel: string;
        className?: string;
        onClick: (btn: HTMLButtonElement) => void;
      }): HTMLButtonElement => {
        const btn = el('button', opts.className ? `fwmd-tb-btn ${opts.className}` : 'fwmd-tb-btn');
        btn.type = 'button';
        if (opts.label !== undefined) btn.textContent = opts.label;
        btn.title = formatShortcut(opts.title);
        btn.setAttribute('aria-label', opts.ariaLabel);
        btn.addEventListener('mousedown', (e) => e.preventDefault());
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!options.isEditable() || isBlocked(btn)) return;
          opts.onClick(btn);
        });
        allButtons.push(btn);
        return btn;
      };

      const makeSep = (desktopOnly = false) => {
        const sep = el('span', desktopOnly ? 'fwmd-tb-sep fwmd-tb-desktop-only' : 'fwmd-tb-sep');
        sep.setAttribute('aria-hidden', 'true');
        return sep;
      };

      const actionBtn = (
        action: EditorAction & { button: { label: string; aria?: string } },
        onClick: (btn: HTMLButtonElement) => void,
        className?: string,
      ) => {
        const btn = makeBtn({
          label: action.button.label,
          title: tooltipOf(action),
          ariaLabel: action.button.aria ?? action.title,
          className,
          onClick,
        });
        if (action.isActive) toggles.push([btn, action.isActive]);
        return btn;
      };

      const commandBtn = (
        action: CommandAction & { button: { label: string; className?: string } },
        className?: string,
      ) => actionBtn(action, () => runCmd(action.run), className ?? action.button.className);

      /** A button that adds a block: after the one whose field has the keyboard, if any. */
      const insertingBtn = (
        action: CommandAction & { button: { label: string; className?: string } },
        className?: string,
      ) =>
        actionBtn(action, () => {
          const field = fieldAt(editorView);
          runCmd(field ? afterBlock(field.block, action.run) : action.run);
        }, className ?? action.button.className);

      const getMenuActionContext = () => ({
        fieldBlock: fieldAt(editorView)?.block,
        hostWs: options.getHostWs?.(),
        openSource: options.onRequestNativeSource,
        toggleFormatRow: isFewer()
          ? undefined
          : () => {
              formatRowOpen = !formatRowOpen;
              syncState(editorView);
            },
        toggleMetaDrawer: () => {
          metaDrawerOpen = !metaDrawerOpen;
          syncState(editorView);
        },
        openLink: () => {
          if (!options.isEditable()) return;
          const linkType = editorView.state.schema.marks.link;
          if (!linkType || !isMarkAllowedAtSelection(editorView.state, linkType)) return;
          const hasBox = (node: HTMLElement | null): node is HTMLElement => {
            if (!node) return false;
            const r = node.getBoundingClientRect();
            return r.width > 0 || r.height > 0;
          };
          const anchorEl = hasBox(linkBtn)
            ? linkBtn
            : hasBox(moreToolsBtn)
              ? moreToolsBtn
              : hasBox(aaBtn)
                ? aaBtn
                : toolbarEl;
          linkPopover = openLinkPopover({ view: editorView, anchorEl });
        },
      });

      const openDropdown = (key: string, anchor: HTMLElement, fill: () => void) => {
        if (!options.isEditable()) return;
        if (activeDropdown === key && dropdownOverlay.isOpen()) {
          closeDropdown();
          return;
        }
        activeDropdown = key;
        fill();
        dropdownOverlay.open(anchor);
      };

      const renderMenuItems = (actions: ReturnType<typeof buildMenuActions>) => {
        dropdownEl.textContent = '';
        for (const action of actions) {
          const item = el('button', action.active ? 'fwmd-dropdown-item is-active' : 'fwmd-dropdown-item');
          item.type = 'button';
          setBlocked(item, Boolean(action.blocked));
          // Keeps the keyboard where it is, for an item that does nothing too.
          const lSpan = el('span');
          lSpan.textContent = action.title;
          item.appendChild(lSpan);
          if (action.shortcut) {
            const sSpan = el('span', 'fwmd-dropdown-meta');
            sSpan.textContent = formatShortcut(action.shortcut);
            item.appendChild(sSpan);
          }
          item.addEventListener('mousedown', (e) => e.preventDefault());
          item.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (action.blocked) return;
            closeDropdown();
            if (!options.isEditable()) return;
            action.run();
            editorView.focus();
          });
          dropdownEl.appendChild(item);
        }
      };

      const openGroupMenu = (group: MenuGroup, anchor: HTMLElement) =>
        openDropdown(group, anchor, () => {
          const actions = getMenuGroupActions(
            { ...getMenuActionContext(), state: editorView.state, dispatch: editorView.dispatch, view: editorView },
            group,
          );
          renderMenuItems(actions);
        });

      const openInsertMenu = (anchor: HTMLElement) =>
        openDropdown('insert', anchor, () => {
          const all = buildMenuActions({
            ...getMenuActionContext(),
            state: editorView.state,
            dispatch: editorView.dispatch,
            view: editorView,
          }).filter((a) => (a.category === 'Insert' || a.menuGroup === 'table') && a.enabled !== false);
          const rank = (id: string) => {
            const idx = (INSERT_DROPDOWN_ORDER as readonly string[]).indexOf(id);
            if (idx >= 0) return idx;
            if (id.startsWith('tbl-')) return 0.5;
            return INSERT_DROPDOWN_ORDER.length;
          };
          all.sort((a, b) => rank(a.id) - rank(b.id));
          renderMenuItems(all);
        });

      const openWsMenu = (anchor: HTMLElement) =>
        openDropdown('ws', anchor, () =>
          buildWsPickerDropdownContent({
            doc,
            view: editorView,
            hostWs: options.getHostWs?.(),
            container: dropdownEl,
            onClose: closeDropdown,
          }),
        );

      // Menu search pill (Full mode)
      let searchBtn: HTMLButtonElement | null = null;
      let menuSearch: MenuSearchController | null = null;
      if (!isCompact) {
        searchBtn = makeBtn({
          title: 'Search menus (Alt+/)',
          ariaLabel: 'Search menus',
          className: 'fwmd-menu-search-trigger',
          onClick: (btn) => {
            closeDropdown();
            menuSearch?.open(btn);
          },
        });
        const lbl = el('span', 'fwmd-menus-label');
        lbl.textContent = 'Menus';
        const kbd = el('kbd', 'fwmd-kbd');
        kbd.textContent = 'Alt+/';
        appendAll(searchBtn, [createSearchIconSvg(doc), lbl, kbd]);
      }

      // Primary row buttons
      const undoBtn = commandBtn(ACTIONS.undo, 'fwmd-tb-desktop-only');
      const redoBtn = commandBtn(ACTIONS.redo, 'fwmd-tb-desktop-only');
      const aaBtn = makeBtn({
        label: 'Aa',
        title: 'Formatting options',
        ariaLabel: 'Formatting options',
        className: isCompact ? 'fwmd-tb-aa' : 'fwmd-tb-aa fwmd-tb-more-only',
        onClick: () => {
          closeDropdown();
          formatRowOpen = !formatRowOpen;
          syncState(editorView);
        },
      });
      aaBtn.setAttribute('aria-expanded', 'false');

      const moreToolsBtn = isCompact
        ? null
        : makeBtn({
            label: '⋯',
            title: 'More formatting tools',
            ariaLabel: 'More formatting tools',
            className: 'fwmd-tb-narrow-more fwmd-tb-fewer-only',
            onClick: () => {
              closeDropdown();
              narrowToolsOpen = !narrowToolsOpen;
              syncState(editorView);
            },
          });
      moreToolsBtn?.setAttribute('aria-expanded', 'false');

      const groupBtn = (group: MenuGroup, extraClass = '') =>
        isCompact
          ? null
          : makeBtn({
              ...GROUP_MENUS[group],
              className: `fwmd-tb-dropdown-btn fwmd-tb-desktop-only${extraClass ? ` ${extraClass}` : ''}`,
              onClick: (btn) => openGroupMenu(group, btn),
            });

      const blockBtn = groupBtn('block');
      const tableBtn = groupBtn('table', 'fwmd-tb-more-only');
      const sectionBtn = groupBtn('section', 'fwmd-tb-more-only');
      const vBtn = commandBtn(ACTIONS.vernacular, isCompact ? undefined : 'fwmd-tb-more-only');
      const aBtn = commandBtn(ACTIONS.analysis, isCompact ? undefined : 'fwmd-tb-more-only');
      const glossBtn = insertingBtn(ACTIONS.gloss, isCompact ? undefined : 'fwmd-tb-desktop-only fwmd-tb-more-only');
      const insertBtn = isCompact
        ? null
        : makeBtn({
            label: 'Insert ▾',
            title: 'Insert table, interlinear example, footnote, or section',
            ariaLabel: 'Insert',
            className: 'fwmd-tb-dropdown-btn fwmd-tb-fewer-only',
            onClick: (btn) => openInsertMenu(btn),
          });

      const wsControl = createWsDropdownButton({
        doc,
        onClick: (btn) => openWsMenu(btn),
      });
      const langBtn = wsControl.button;
      allButtons.push(langBtn);

      // Secondary formatting row buttons (projected from ACTIONS)
      const linkBtn = actionBtn(ACTIONS.link, (btn) => {
        closeDropdown();
        const linkType = editorView.state.schema.marks.link;
        if (!linkType || !isMarkAllowedAtSelection(editorView.state, linkType)) return;
        linkPopover = openLinkPopover({ view: editorView, anchorEl: btn });
      });
      const inlineBtns = INLINE_FORMAT_ACTIONS.map((a) => commandBtn(a));
      const [boldBtn, italicBtn] = inlineBtns;
      const bulletBtn = commandBtn(ACTIONS.bullet);
      const fullBlockBtns = isCompact
        ? []
        : FULL_BLOCK_FORMAT_ACTIONS.map((a) => (a === ACTIONS.divider ? insertingBtn(a) : commandBtn(a)));
      const [orderedBtn = null, quoteBtn = null] = fullBlockBtns;
      const plainBtn = isCompact ? null : commandBtn(ACTIONS.exitSpan);

      // Document settings & Edit Markdown buttons (Full mode)
      const openSource = options.onRequestNativeSource;
      const sourceBtn =
        !isCompact && openSource
          ? makeBtn({
              label: 'Edit Markdown',
              title: 'Edit Markdown in the text editor',
              ariaLabel: 'Edit Markdown',
              className: 'fwmd-tb-source',
              onClick: () => {
                closeDropdown();
                openSource();
              },
            })
          : null;
      const metaBtn = !isCompact
        ? makeBtn({
            label: 'Document settings',
            title: 'Document settings',
            ariaLabel: 'Document settings',
            className: 'fwmd-tb-meta',
            onClick: () => {
              closeDropdown();
              metaDrawerOpen = !metaDrawerOpen;
              syncState(editorView);
            },
          })
        : null;
      metaBtn?.setAttribute('aria-expanded', 'false');

      const metaPanel = createFrontMatterPanel({
        doc,
        view: editorView,
        isEditable: options.isEditable,
        headerClassName: 'fwmd-meta-header',
        summaryClassName: 'fwmd-meta-summary',
        textareaClassName: 'fwmd-meta-textarea',
        placeholder: '---\nfwmd: 1\nvernacular: \nanalysis: \n---',
        onSummaryChange: ({ vernacular, analysis }) => {
          if (metaBtn) metaBtn.title = `Document settings · Vernacular: ${vernacular} · Analysis: ${analysis}`;
        },
      });
      appendAll(metaDrawer, [metaPanel.headerEl, metaPanel.textarea]);

      // Desktop slots for responsive & controls-mode relocation (no duplicated button instances)
      const desktopHistorySlot = el('span', 'fwmd-tb-slot');
      const desktopBlockSlot = el('span', 'fwmd-tb-slot');
      const desktopInsertSlot = el('span', 'fwmd-tb-slot');
      const fewerFormatSlot = el('span', 'fwmd-tb-slot fwmd-tb-fewer-only');
      const fewerFormatSep = makeSep(true);
      fewerFormatSep.classList.add('fwmd-tb-fewer-only');
      const fewerInsertSep = makeSep(true);
      fewerInsertSep.classList.add('fwmd-tb-fewer-only');
      const moreInsertSep = makeSep(true);
      moreInsertSep.classList.add('fwmd-tb-more-only');
      const formatSep1 = makeSep();
      const formatSep2 = makeSep();
      const narrowSep1 = makeSep(false);
      const narrowSep2 = makeSep(false);
      let isNarrowLayout = false;
      let appliedControls: ControlsMode | null = null;

      const fewerFormatBtns = [boldBtn, italicBtn, linkBtn, bulletBtn, orderedBtn].filter(
        (b): b is HTMLButtonElement => Boolean(b),
      );

      const syncSlotPlacement = (narrow: boolean) => {
        if (isCompact) return;
        if (moreToolsBtn) moreToolsBtn.hidden = !isFewer() || !narrow;
        if (narrow) {
          narrowToolsRow.textContent = '';
          if (isFewer()) {
            appendAll(narrowToolsRow, [
              undoBtn, redoBtn,
              ...(blockBtn ? [narrowSep1, blockBtn] : []),
              narrowSep2, ...fewerFormatBtns,
            ]);
          } else {
            appendAll(narrowToolsRow, [
              undoBtn, redoBtn,
              ...(blockBtn ? [narrowSep1, blockBtn] : []),
              narrowSep2, tableBtn, glossBtn, sectionBtn,
            ]);
          }
          narrowToolsRow.hidden = false;
        } else {
          narrowToolsOpen = false;
          narrowToolsRow.hidden = true;
          appendAll(desktopHistorySlot, [undoBtn, redoBtn]);
          appendAll(desktopBlockSlot, [blockBtn]);
          if (isFewer()) {
            appendAll(fewerFormatSlot, fewerFormatBtns);
          } else {
            appendAll(desktopInsertSlot, [tableBtn, glossBtn, sectionBtn]);
          }
        }
      };

      /** What acts on the text's caret, so not while a field has the keyboard. */
      const textBtns = [
        ...inlineBtns, linkBtn, bulletBtn, orderedBtn, quoteBtn, plainBtn, vBtn, aBtn, langBtn,
      ].filter((b): b is HTMLButtonElement => Boolean(b));

      const applyResponsivePlacement = (narrow: boolean, sync = true) => {
        if (isCompact || narrow === isNarrowLayout) return;
        isNarrowLayout = narrow;
        syncSlotPlacement(narrow);
        if (sync) syncState(editorView);
      };

      const applyControlsPlacement = () => {
        if (isCompact) return;
        const mode: ControlsMode = isFewer() ? 'fewer' : 'more';
        const fewer = mode === 'fewer';
        toolbarEl.classList.toggle('fwmd-controls-fewer', fewer);
        toolbarEl.classList.toggle('fwmd-controls-more', !fewer);

        aaBtn.hidden = fewer;
        vBtn.hidden = fewer;
        aBtn.hidden = fewer;
        if (tableBtn) tableBtn.hidden = fewer;
        if (glossBtn) glossBtn.hidden = fewer;
        if (sectionBtn) sectionBtn.hidden = fewer;
        moreInsertSep.hidden = fewer;
        if (insertBtn) insertBtn.hidden = !fewer;
        fewerFormatSlot.hidden = !fewer;
        fewerFormatSep.hidden = !fewer;
        fewerInsertSep.hidden = !fewer;

        syncSlotPlacement(isNarrowLayout);

        if (appliedControls === mode) return;
        appliedControls = mode;

        if (fewer) {
          formatRowOpen = false;
          formatInlineGroup.hidden = true;
          for (const b of fewerFormatBtns) b.classList.add('fwmd-tb-desktop-only');
          if (!isNarrowLayout) appendAll(fewerFormatSlot, fewerFormatBtns);
        } else {
          narrowToolsOpen = false;
          formatInlineGroup.hidden = false;
          for (const b of fewerFormatBtns) b.classList.remove('fwmd-tb-desktop-only');
          appendAll(formatInlineGroup, [
            ...inlineBtns, linkBtn, formatSep1, bulletBtn, ...fullBlockBtns,
            ...(plainBtn ? [formatSep2, plainBtn] : []),
          ]);
        }
      };

      // Assemble primary & secondary rows
      if (isCompact) {
        appendAll(leftGroup, [aaBtn, makeSep(), vBtn, aBtn, langBtn, makeSep(), glossBtn, makeSep(), undoBtn, redoBtn]);
        appendAll(formatInlineGroup, [...inlineBtns, linkBtn, formatSep1, bulletBtn]);
      } else {
        if (searchBtn) appendAll(leftGroup, [searchBtn, makeSep(true)]);
        appendAll(desktopHistorySlot, [undoBtn, redoBtn]);
        appendAll(desktopBlockSlot, [blockBtn]);
        appendAll(desktopInsertSlot, [tableBtn, glossBtn, sectionBtn]);
        appendAll(leftGroup, [
          desktopHistorySlot, makeSep(true), aaBtn, moreToolsBtn, desktopBlockSlot,
          vBtn, aBtn, langBtn,
          fewerFormatSep, fewerFormatSlot,
          fewerInsertSep, insertBtn,
          moreInsertSep, desktopInsertSlot,
        ]);
        appendAll(rightGroup, [metaBtn, sourceBtn]);
        applyControlsPlacement();
      }

      const parent = editorView.dom.parentNode as HTMLElement | null;
      if (parent) parent.insertBefore(toolbarEl, editorView.dom);

      let resizeObserver: ResizeObserver | null = null;
      if (!isCompact && parent && typeof ResizeObserver === 'function') {
        const initialW = parent.getBoundingClientRect?.().width ?? 0;
        if (initialW > 0) applyResponsivePlacement(initialW <= 680, false);
        resizeObserver = new ResizeObserver((entries) => {
          for (const entry of entries) {
            if (entry.contentRect.width > 0) applyResponsivePlacement(entry.contentRect.width <= 680);
          }
        });
        resizeObserver.observe(parent);
      }

      const setPressed = (btn: HTMLButtonElement | null, active: boolean) => {
        if (!btn) return;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      };

      const syncState = (view: EditorView) => {
        const editable = options.isEditable();
        toolbarEl.hidden = !editable;
        metaPanel.setReadOnly(!editable);
        for (const b of allButtons) b.disabled = !editable;
        if (!editable) {
          closeDropdown();
          linkPopover?.close();
          menuSearch?.close();
          return;
        }

        const fewerNow = isFewer();
        formatRow.hidden = fewerNow ? !(isNarrowLayout && narrowToolsOpen) : !formatRowOpen;
        aaBtn.classList.toggle('is-active', formatRowOpen);
        aaBtn.setAttribute('aria-expanded', formatRowOpen ? 'true' : 'false');
        if (moreToolsBtn) {
          moreToolsBtn.hidden = !fewerNow || !isNarrowLayout;
          moreToolsBtn.classList.toggle('is-active', narrowToolsOpen);
          moreToolsBtn.setAttribute('aria-expanded', narrowToolsOpen ? 'true' : 'false');
        }
        if (!isCompact) {
          metaDrawer.hidden = !metaDrawerOpen;
          metaBtn?.classList.toggle('is-active', metaDrawerOpen);
          metaBtn?.setAttribute('aria-expanded', metaDrawerOpen ? 'true' : 'false');
        }

        const state = view.state;
        const fmNode = state.doc.childCount > 0 && state.doc.child(0).type.name === 'front_matter' ? state.doc.child(0) : null;
        metaPanel.sync(fmNode ? String(fmNode.attrs.raw || '') : '', { autoSize: !metaDrawer.hidden });

        const inField = fieldAt(view) !== null;
        if (blockBtn) blockBtn.textContent = `${inField ? 'Paragraph' : BLOCK_LABELS[getActiveBlockType(state)]} ▾`;
        for (const [btn, isActive] of toggles) setPressed(btn, !inField && isActive(state));
        for (const btn of textBtns) setBlocked(btn, inField);

        const defaults = getMetaDefaults(getMetaFromState(state));
        const spanTip = (action: EditorAction, cls: string, tag: string | undefined) =>
          formatShortcut(tooltipOf(action, tag ? `${action.title} (.${cls}: ${tag})` : undefined));
        vBtn.title = spanTip(ACTIONS.vernacular, 'v', defaults.vernacular);
        aBtn.title = spanTip(ACTIONS.analysis, 'a', defaults.analysis);

        wsControl.sync(state, options.getHostWs?.());

        setPressed(tableBtn, !inField && isInTable(state));
        setPressed(insertBtn, !inField && isInTable(state));
        undoBtn.disabled = !ACTIONS.undo.run(state);
        redoBtn.disabled = !ACTIONS.redo.run(state);
      };

      if (!isCompact) {
        menuSearch = createMenuSearchController({
          doc,
          view: editorView,
          getDefaultAnchor: () => searchBtn,
          getContext: getMenuActionContext,
        });
      }

      toolbarControllers.set(editorView, {
        openMenuSearch: () => {
          closeDropdown();
          menuSearch?.open(searchBtn ?? undefined);
        },
        setFormatRowOpen: (open: boolean) => {
          if (isFewer()) return;
          formatRowOpen = open;
          syncState(editorView);
        },
        toggleMetaDrawer: () => {
          metaDrawerOpen = !metaDrawerOpen;
          syncState(editorView);
        },
      });

      // Moving into a cell or a caption changes nothing in the document, so no update comes of it.
      const onFocus = () => syncState(editorView);
      const host = editorView.dom.closest('.fwmd-editor') ?? editorView.dom;
      host.addEventListener('focusin', onFocus);

      const unsubEditable = options.subscribeEditable?.(() => syncState(editorView));
      const unsubControls = options.subscribeControls?.(() => {
        closeDropdown();
        applyControlsPlacement();
        syncState(editorView);
      });
      syncState(editorView);

      return {
        update(view, prevState) {
          if (loadedSince(view.state, prevState)) {
            closeDropdown();
            linkPopover?.close();
            menuSearch?.close();
          }
          syncState(view);
        },
        destroy() {
          resizeObserver?.disconnect();
          host.removeEventListener('focusin', onFocus);
          toolbarControllers.delete(editorView);
          unsubEditable?.();
          unsubControls?.();
          dropdownOverlay.destroy();
          linkPopover?.destroy();
          menuSearch?.destroy();
          metaPanel.destroy();
          toolbarEl.remove();
        },
      };
    },
  });
}
