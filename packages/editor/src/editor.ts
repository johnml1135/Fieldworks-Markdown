import { baseKeymap, chainCommands, exitCode } from 'prosemirror-commands';
import { dropCursor } from 'prosemirror-dropcursor';
import { gapCursor } from 'prosemirror-gapcursor';
import { closeHistory, history, isHistoryTransaction, redo, undo } from 'prosemirror-history';
import {
  InputRule,
  inputRules,
  wrappingInputRule,
} from 'prosemirror-inputrules';
import { keymap } from 'prosemirror-keymap';
import { liftListItem, sinkListItem, splitListItem } from 'prosemirror-schema-list';
import {
  type Command,
  EditorState,
  NodeSelection,
  Plugin,
  Selection,
  TextSelection,
  type Transaction,
} from 'prosemirror-state';
import type { MarkType, Node as PmNode, NodeType } from 'prosemirror-model';
import { goToNextCell, tableEditing } from 'prosemirror-tables';
import { EditorView } from 'prosemirror-view';
import {
  exitWritingSystem,
  insertGlossExample,
  isMarkActive,
  toggleWritingSystem,
} from './commands.js';
import { ACTIONS, type EditorAction, isShortcut, keyBindings, keys } from './actions.js';
import { linkPopoverPlugin } from './plugins/link-popover.js';
import { afterBlock, fieldAt } from './field.js';
import { footnoteInputRules } from './footnotes.js';
import { holdLinkClick, opensLink } from './link-click.js';
import type {
  ActiveSpanInfo,
  ControlsMode,
  EditorDiagnostic,
  ExternalDecoration,
  FwmdEditor,
  FwmdEditorHost,
  PickerKind,
  ToggleWritingSystemOptions,
  ToolbarMode,
  WritingSystemOverride,
} from './host.js';
import { CodeBlockNodeView } from './nodeviews/code-block-nodeview.js';
import { FrontMatterNodeView } from './nodeviews/front-matter-nodeview.js';
import { ImageNodeView } from './nodeviews/image-nodeview.js';
import { GlossNodeView } from './nodeviews/gloss-nodeview.js';
import { pickElementAttrs } from './attrs.js';
import { fwmdParser, parseFwmd, type ParsedDoc } from './parse.js';
import { scrollToReveal, scrollToTop } from './reveal.js';
import { edgeBreaksPlugin } from './plugins/edge-breaks.js';
import { caretBlock } from './plugins/caret-block.js';
import { headingsOnOneLine, keepLines } from './plugins/keep-lines.js';
import { separateLists } from './plugins/separate-lists.js';
import { attrSpacePlugin } from './plugins/attr-space.js';
import { bubbleMenuPlugin } from './plugins/bubble-menu.js';
import {
  diagnosticsPlugin,
  setDiagnosticsMeta,
  setIgnoreDiagnosticSourcesMeta,
} from './plugins/diagnostics.js';
import {
  externalDecorationsPlugin,
  setExternalDecorationsMeta,
} from './plugins/external-decorations.js';
import { cellsHoldText } from './plugins/cells.js';
import { noteJoinsPlugin } from './plugins/note-joins.js';
import { keepAttrsPlugin } from './plugins/keep-attrs.js';
import { clipboardPlugin } from './plugins/clipboard.js';
import { exampleNumbersPlugin } from './plugins/example-numbers.js';
import { quietSourcePlugin } from './plugins/quiet-source.js';
import { closeSlashMenuOnView, slashMenuPlugin } from './plugins/slash-menu.js';
import { fontNoticePlugin } from './plugins/font-notice.js';
import {
  openMenuSearchOnView,
  setFormatRowOpenOnView,
  toolbarPlugin,
} from './plugins/toolbar.js';
import {
  getActiveWritingSystemFromState,
  setWritingSystemsMeta,
  wsDecorationsPlugin,
} from './plugins/ws-decorations.js';
import {
  focusDroppedSurface,
  forgetSurface,
  readViewState,
  selectInSurface,
  holdRevealed,
  sourceOffsetAtPoint,
  type ViewStateContext,
} from './view-state.js';
import { fwmdSchema } from './schema.js';
import {
  assembleDoc,
  serializeFwmd,
  textStateOf,
  type SerializePrev,
  type TextChange,
} from './serialize.js';
import { SourceStep } from './history-source.js';
import { APPLY_EDITS_META, loadCountPlugin } from './meta.js';
import { offLine, openingCaret } from './first-caret.js';
import { replaceDocument } from './replace-document.js';
import { computeMinimalChanges } from './text-change.js';

function markInputRule(regexp: RegExp, markType: MarkType): InputRule {
  return new InputRule(regexp, (state, match, start, end) => {
    const $start = state.doc.resolve(start);
    if ($start.parent.type.spec.code) return null;
    const codeType = fwmdSchema.marks.code;
    if (
      codeType &&
      (isMarkActive(state, codeType) || state.doc.rangeHasMark(start, end, codeType))
    ) {
      return null;
    }
    const prefix = match[1] ?? '';
    const inner = match[3];
    if (!inner) return null;
    const from = start + prefix.length;
    const open = (match[2].length - inner.length) / 2;
    const to = from + open + inner.length;
    if (to > end) return null;
    // Only the delimiters go, so the text between them keeps its marks and their attributes.
    return state.tr
      .delete(to, end)
      .delete(from, from + open)
      .addMark(from, from + inner.length, markType.create())
      .removeStoredMark(markType);
  });
}

/** As `textblockTypeInputRule`, but the block keeps its attributes. */
function blockTypeInputRule(
  regexp: RegExp,
  type: NodeType,
  getAttrs: (match: RegExpMatchArray) => Record<string, unknown>,
): InputRule {
  return new InputRule(regexp, (state, match, start, end) => {
    const $start = state.doc.resolve(start);
    if (!$start.node(-1).canReplaceWith($start.index(-1), $start.indexAfter(-1), type)) return null;
    const attrs = {
      ...pickElementAttrs($start.parent.attrs),
      lineAbove: Boolean($start.parent.attrs.lineAbove),
      ...getAttrs(match),
    };
    return state.tr.delete(start, end).setBlockType(start, start, type, attrs);
  });
}

function buildFwmdInputRules() {
  return inputRules({
    rules: [
      blockTypeInputRule(/^(#{1,6})\s$/, fwmdSchema.nodes.heading, (match) => ({
        level: match[1].length,
      })),
      wrappingInputRule(/^\s*>\s$/, fwmdSchema.nodes.blockquote),
      wrappingInputRule(/^\s*([-+*])\s$/, fwmdSchema.nodes.bullet_list, (match) => ({
        bullet: match[1],
      })),
      wrappingInputRule(
        /^(\d+)\.\s$/,
        fwmdSchema.nodes.ordered_list,
        (match) => ({ order: +match[1] }),
        (match, node) => node.childCount + node.attrs.order === +match[1],
      ),
      // ```gloss makes a gloss, as the file does when it is opened again.
      new InputRule(/^```gloss\s$/, (state, _match, start, end) => {
        const $start = state.doc.resolve(start);
        const type = fwmdSchema.nodes.gloss_block;
        if ($start.parent.content.size !== end - start) return null;
        if (!$start.node(-1).canReplaceWith($start.index(-1), $start.indexAfter(-1), type)) return null;
        const gloss = type.create({
          ...pickElementAttrs($start.parent.attrs),
          lineAbove: Boolean($start.parent.attrs.lineAbove),
          info: 'gloss',
        });
        const tr = state.tr.replaceWith($start.before(), $start.after(), gloss);
        return tr.setSelection(NodeSelection.create(tr.doc, $start.before()));
      }),
      blockTypeInputRule(/^```([a-zA-Z0-9_-]*)\s$/, fwmdSchema.nodes.code_block, (match) => ({
        info: match[1] || '',
        fence: '```',
      })),
      new InputRule(/^(?:---|\*\*\*)\s$/, (state, _match, start, end) => {
        const $start = state.doc.resolve(start);
        if ($start.parent.type.name !== 'paragraph') return null;
        if ($start.parent.content.size !== end - start) return null;
        const hrNode = fwmdSchema.nodes.horizontal_rule.create({
          ...pickElementAttrs($start.parent.attrs),
          lineAbove: Boolean($start.parent.attrs.lineAbove),
        });
        const para = fwmdSchema.nodes.paragraph.create();
        const bFrom = $start.before($start.depth);
        const bTo = $start.after($start.depth);
        const tr = state.tr.replaceWith(bFrom, bTo, [hrNode, para]);
        const caretPos = bFrom + hrNode.nodeSize + 1;
        return tr.setSelection(TextSelection.create(tr.doc, caretPos));
      }),
      markInputRule(/(^|[^*])(\*\*([^*]+)\*\*)$/, fwmdSchema.marks.strong),
      markInputRule(/(^|[^*])(\*([^*]+)\*)$/, fwmdSchema.marks.em),
      markInputRule(/(^|[^`])(`([^`]+)`)$/, fwmdSchema.marks.code),
      markInputRule(/(^|[^~])(~~([^~]+)~~)$/, fwmdSchema.marks.strike),
      ...footnoteInputRules(fwmdParser()),
    ],
  });
}

/**
 * Enter in a footnote definition, which is edited as its source: the new line starts with the note's indent, so
 * that what the screen shows in the note is in it in the file. Enter on an empty last line leaves the note.
 */
const enterInNote: Command = (state, dispatch) => {
  const { $from, $to, empty } = state.selection;
  if ($from.parent.type !== fwmdSchema.nodes.note_def || !$from.sameParent($to)) return false;
  const text = $from.parent.textContent;
  const marker = /^\[\^(?:\\.|[^\\\]\n])*\]:/.exec(text)?.[0].length ?? 0;
  const kept = text.replace(/(\n[ \t]*)+$/, '');
  const leaving = empty && $from.parentOffset === text.length && kept !== text;
  let tr = state.tr;
  if (leaving || $from.parentOffset < marker) {
    // Before the `[^label]:` that opens it there is room for a paragraph above; inside it, for nothing.
    if (!leaving && (!empty || $from.parentOffset)) return true;
    const paragraph = fwmdSchema.nodes.paragraph.create();
    if (leaving) {
      tr = tr.delete($from.start() + kept.length, $from.end());
      const after = tr.mapping.map($from.after());
      tr = tr.insert(after, paragraph).setSelection(TextSelection.create(tr.doc, after + 1));
    } else {
      tr = tr.insert($from.before(), paragraph);
    }
  } else {
    const lead = /^[ \t]*/.exec(text.slice(0, $from.parentOffset).split('\n').pop()!)![0];
    tr = tr.insertText('\n' + (/^(?:\t| {4})/.test(lead) ? lead : '    '));
  }
  dispatch?.(tr.scrollIntoView());
  return true;
};

function buildFwmdKeymap() {
  const enter = chainCommands(splitListItem(fwmdSchema.nodes.list_item), baseKeymap.Enter);
  // A `#` heading is one line, so there Shift+Enter does what Enter does.
  const inHeading: Command = (state, dispatch, view) =>
    state.selection.$from.parent.type.name === 'heading' && enter(state, dispatch, view);
  // So is a table cell, where Enter would make a second paragraph: nothing to do.
  const inCell: Command = (state) => /^table_(cell|header)$/.test(state.selection.$from.node(-1)?.type.name ?? '');
  const hardBreakCmd = chainCommands(exitCode, inHeading, inCell, (state, dispatch) => {
    const hb = fwmdSchema.nodes.hard_break;
    if (!hb) return false;
    if (dispatch) {
      dispatch(state.tr.replaceSelectionWith(hb.create()).scrollIntoView());
    }
    return true;
  });

  return keys({
    ...keyBindings(),
    Escape: (state, dispatch, view) =>
      state.selection.empty ? exitWritingSystem()(state, dispatch, view) : false,
    Enter: chainCommands(enterInNote, splitListItem(fwmdSchema.nodes.list_item)),
    'Shift-Enter': hardBreakCmd,
    Tab: chainCommands(goToNextCell(1), sinkListItem(fwmdSchema.nodes.list_item)),
    'Shift-Tab': chainCommands(goToNextCell(-1), liftListItem(fwmdSchema.nodes.list_item)),
  });
}

const GLOSS_INPUT_SELECTOR = '.fwmd-flex-cell-input, textarea.fwmd-gloss-raw';

function hasBlockAtomSelection(state: EditorState): boolean {
  const { selection } = state;
  return selection instanceof NodeSelection && selection.node.isBlock && selection.node.isAtom;
}

/**
 * Keeps Chromium from snapping a block-atom NodeSelection to the start of the document
 * when a preceding gloss block has selectable text or contenteditable cells (#264).
 */
function selectedBlockGuard(
  isEditable: () => boolean,
  subscribeEditable?: (cb: () => void) => () => void,
): Plugin {
  return new Plugin({
    view(editorView) {
      const dom = editorView.dom;
      const doc = dom.ownerDocument;
      let locked = false;
      let dropped = false;
      let pendingMouseUnlock = false;
      let pendingOutsideSync = false;

      const isGlossInput = (node: EventTarget | null): boolean => {
        const el = node as Element | null;
        return Boolean(el && typeof el.closest === 'function' && el.closest(GLOSS_INPUT_SELECTOR) && dom.contains(el));
      };

      const apply = (next: boolean) => {
        if (next === locked) return;
        locked = next;
        dom.classList.toggle('fwmd-block-selected', next);
        if (!next && !isEditable()) return;
        for (const cell of dom.querySelectorAll<HTMLElement>('.fwmd-gloss .fwmd-flex-cell-input')) {
          cell.contentEditable = next ? 'false' : 'true';
        }
      };

      const sync = () => {
        const blockSelected = hasBlockAtomSelection(editorView.state);
        if (!blockSelected) dropped = false;
        const shouldLock =
          isEditable() && blockSelected && !isGlossInput(doc.activeElement) && !dropped;
        if (shouldLock && !locked) {
          const nodeDom = editorView.nodeDOM(editorView.state.selection.from) as Element | null;
          if (nodeDom && typeof nodeDom.classList?.add === 'function') {
            nodeDom.classList.add('ProseMirror-selectednode');
          }
        }
        apply(shouldLock);
      };

      const unlockForInput = () => {
        if (!locked) return;
        apply(false);
        for (const el of dom.querySelectorAll('.ProseMirror-selectednode')) {
          el.classList.remove('ProseMirror-selectednode');
        }
      };

      const onMouseDown = (event: MouseEvent) => {
        if (event.button !== 0 || !isEditable()) return;
        if (isGlossInput(event.target)) {
          if (locked) {
            dropped = false;
            pendingMouseUnlock = true;
            unlockForInput();
          }
        } else {
          dropped = false;
          pendingOutsideSync = true;
        }
      };

      const onMouseUp = () => {
        const shouldSync = pendingMouseUnlock || pendingOutsideSync;
        pendingMouseUnlock = false;
        pendingOutsideSync = false;
        if (shouldSync && !isGlossInput(doc.activeElement)) {
          sync();
        }
      };

      const onFocusIn = (event: Event) => {
        dropped = false;
        if (locked && isEditable() && isGlossInput(event.target)) {
          unlockForInput();
        }
      };

      const onFocusOut = (event: FocusEvent) => {
        if (!isGlossInput(event.target) || isGlossInput(event.relatedTarget)) return;
        // Focus leaving the frame (e.g. command palette, sidebar, window switch) keeps the cell
        // editable so view-state.ts droppedSurface can restore the caret when focus returns.
        if (!event.relatedTarget) {
          dropped = true;
          return;
        }
        dropped = false;
        sync();
      };

      dom.addEventListener('mousedown', onMouseDown, true);
      doc.addEventListener('mouseup', onMouseUp, true);
      dom.addEventListener('focusin', onFocusIn, true);
      dom.addEventListener('focusout', onFocusOut, true);
      const unsubscribe = subscribeEditable?.(sync);
      sync();

      return {
        update: sync,
        destroy() {
          unsubscribe?.();
          dom.removeEventListener('mousedown', onMouseDown, true);
          doc.removeEventListener('mouseup', onMouseUp, true);
          dom.removeEventListener('focusin', onFocusIn, true);
          dom.removeEventListener('focusout', onFocusOut, true);
          apply(false);
        },
      };
    },
  });
}

/**
 * prosemirror-view prevents Enter, Escape, Mod-B and Mod-I even when nothing uses them. This plugin comes last,
 * so it sees only keys that no handler took, and marks them for a host that asks whether the editor used a key.
 * In a code block it marks every shortcut of the editor, so that the host does not act on a formatting key.
 */
function unusedKeys(): Plugin {
  const inCode = Object.values<EditorAction>(ACTIONS).filter((action) => !action.listOnly);
  return new Plugin({
    props: {
      handleKeyDown(view, event) {
        const code = view.state.selection.$from.parent.type.spec.code;
        if ([13, 27, 66, 73].includes(event.keyCode) || (code && isShortcut(event, inCode))) {
          Object.assign(event, { fwmdUnused: true });
        }
        return false;
      },
    },
  });
}

interface Reload {
  parsed?: ParsedDoc;
  silent: boolean;
  changes?: TextChange[];
}

function applyTextChanges(src: string, changes: readonly TextChange[]): string {
  const sorted = [...changes].sort((a, b) => b.from - a.from);
  let out = src;
  for (const c of sorted) {
    out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  }
  return out;
}

export interface EditorStateOptions {
  hostWs?: Record<string, WritingSystemOverride>;
  getHostWs?: () => Record<string, WritingSystemOverride>;
  onActiveWritingSystemChange?: (info: ActiveSpanInfo | null) => void;
  getSourceMap?: () => import('./source-map.js').SourceMap | null;
  getSerialized?: () => SerializePrev | null;
  isEditable?: () => boolean;
  subscribeEditable?: (cb: () => void) => () => void;
  controls?: ControlsMode;
  getControls?: () => ControlsMode;
  subscribeControls?: (cb: () => void) => () => void;
  toolbar?: ToolbarMode;
  /** Opens a link URL from the link preview bubble or `Alt+Enter`. */
  onOpenLink?: FwmdEditorHost['onOpenLink'];
  /** Opens a picker (used by the link popover for `kind: 'link'`). */
  openPicker?: FwmdEditorHost['openPicker'];
  hasPicker?: (kind: PickerKind) => boolean;
  subscribePickerKinds?: (cb: () => void) => () => void;
  onPickNotApplied?: FwmdEditorHost['onPickNotApplied'];
  /** Shows the Source button, which calls this. */
  onRequestNativeSource?: () => void;
  withUiPlugins?: boolean;
  ignoreDiagnosticSourcesInVernacular?: readonly string[];
  checkFont?: (font: string, sample: string) => boolean;
  getHover?: FwmdEditorHost['getHover'];
  onHoverCommand?: FwmdEditorHost['onHoverCommand'];
  getCodeActions?: FwmdEditorHost['getCodeActions'];
  applyEdits?: (edits: TextChange[]) => boolean;
  runCodeAction?: FwmdEditorHost['runCodeAction'];
  quickFixOnContextMenu?: boolean;
}

export function createFwmdEditorState(
  docNode: PmNode,
  options: EditorStateOptions = {},
): EditorState {
  const editableFn = options.isEditable ?? (() => true);
  const controlsFn = options.getControls ?? (() => options.controls ?? 'fewer');
  const plugins = [
    history(),
    loadCountPlugin(),
    ...(options.withUiPlugins
      ? [
          slashMenuPlugin({
            isEditable: editableFn,
            isEnabled: () => controlsFn() === 'more',
            subscribeEditable: options.subscribeEditable,
            getHostWs: options.getHostWs,
          }),
        ]
      : []),
    buildFwmdInputRules(),
    attrSpacePlugin(),
    buildFwmdKeymap(),
    keepLines(),
    caretBlock(),
    selectedBlockGuard(editableFn, options.subscribeEditable),
    keymap(baseKeymap),
    dropCursor(),
    gapCursor(),
    tableEditing(),
    noteJoinsPlugin(),
    headingsOnOneLine(),
    separateLists(),
    edgeBreaksPlugin(),
    keepAttrsPlugin(),
    clipboardPlugin(),
    cellsHoldText(),
    wsDecorationsPlugin({
      initialHostWs: options.hostWs,
      onActiveWritingSystemChange: options.onActiveWritingSystemChange,
    }),
    exampleNumbersPlugin(),
    quietSourcePlugin(),
    diagnosticsPlugin({
      getSourceMap: options.getSourceMap,
      getHostWs: options.getHostWs,
      ignoreDiagnosticSourcesInVernacular: options.ignoreDiagnosticSourcesInVernacular,
      isEditable: editableFn,
      getHover: options.getHover,
      onHoverCommand: options.onHoverCommand,
      getCodeActions: options.getCodeActions,
      applyEdits: options.applyEdits,
      runCodeAction: options.runCodeAction,
      quickFixOnContextMenu: options.quickFixOnContextMenu,
    }),
    externalDecorationsPlugin({
      getSourceMap: options.getSourceMap,
    }),
    ...(options.withUiPlugins
      ? [
          linkPopoverPlugin({
            isEditable: editableFn,
            subscribeEditable: options.subscribeEditable,
            onOpenLink: options.onOpenLink,
            openPicker: options.openPicker,
            hasPicker: options.hasPicker,
            subscribePickerKinds: options.subscribePickerKinds,
            onPickNotApplied: options.onPickNotApplied,
          }),
          toolbarPlugin({
            mode: options.toolbar ?? 'full',
            getControls: controlsFn,
            subscribeControls: options.subscribeControls,
            onRequestNativeSource: options.onRequestNativeSource,
            isEditable: editableFn,
            subscribeEditable: options.subscribeEditable,
            getHostWs: options.getHostWs,
          }),
          fontNoticePlugin({
            getHostWs: options.getHostWs,
            checkFont: options.checkFont,
          }),
          bubbleMenuPlugin({
            isEditable: editableFn,
            subscribeEditable: options.subscribeEditable,
            getControls: controlsFn,
            subscribeControls: options.subscribeControls,
            getHostWs: options.getHostWs,
          }),
        ]
      : []),
    unusedKeys(),
  ];

  return EditorState.create({
    schema: fwmdSchema,
    doc: docNode,
    selection: openingCaret(docNode),
    plugins,
  });
}

export function createFwmdEditor(
  container: HTMLElement,
  initialText: string,
  host: FwmdEditorHost = {},
): FwmdEditor {
  const doc = container.ownerDocument;
  let currentText = initialText;
  let isEditable = host.editable !== false;
  let controls: ControlsMode = host.controls ?? 'fewer';
  let hostWs: Record<string, WritingSystemOverride> = { ...(host.writingSystems || {}) };
  let ignoreDiagSources: readonly string[] = [
    ...(host.ignoreDiagnosticSourcesInVernacular || []),
  ];
  let version = 0;
  let destroyed = false;

  let prevSerialize: SerializePrev | null = null;
  let view: EditorView | null = null;
  let wrapperEl: HTMLElement | null = null;
  let errorBannerEl: HTMLElement | null = null;
  const editableListeners = new Set<() => void>();
  const controlsListeners = new Set<() => void>();
  let pickerKinds = host.pickerKinds;

  const subscribeEditable = (cb: () => void): (() => void) => {
    editableListeners.add(cb);
    return () => {
      editableListeners.delete(cb);
    };
  };

  const subscribeControls = (cb: () => void): (() => void) => {
    controlsListeners.add(cb);
    return () => {
      controlsListeners.delete(cb);
    };
  };

  const syncWrapperClasses = () => {
    if (!wrapperEl) return;
    const hasToolbar = (host.toolbar ?? 'full') !== 'none' && isEditable;
    wrapperEl.classList.toggle('fwmd-has-toolbar', hasToolbar);
    wrapperEl.classList.toggle('fwmd-readonly', !isEditable);
    wrapperEl.classList.toggle('fwmd-controls-fewer', controls === 'fewer');
    wrapperEl.classList.toggle('fwmd-controls-more', controls === 'more');
  };

  const clearErrorBanner = () => {
    if (errorBannerEl) {
      errorBannerEl.remove();
      errorBannerEl = null;
    }
  };

  const showErrorBanner = (message: string) => {
    clearErrorBanner();
    const banner = doc.createElement('div');
    banner.className = 'fwmd-error-banner';
    const title = doc.createElement('strong');
    title.textContent = message;
    const hint = doc.createElement('p');
    hint.textContent = 'Resolve the conflict in a text editor before editing visually.';
    banner.appendChild(title);
    banner.appendChild(hint);
    // Nothing else is shown, so this is the way to the text where the host has an editor for it.
    const openSource = host.onRequestNativeSource;
    if (openSource) {
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'fwmd-tb-btn';
      button.textContent = 'Edit Markdown';
      button.addEventListener('click', () => openSource());
      banner.appendChild(button);
    }
    container.appendChild(banner);
    errorBannerEl = banner;
  };

  const reportError = (parsed: { reason: string; message: string; line?: number }) => {
    if (host.onError) {
      clearErrorBanner();
      host.onError({
        reason: parsed.reason,
        message: parsed.message,
        line: parsed.line,
      });
    } else {
      showErrorBanner(parsed.message);
    }
  };

  const destroyView = () => {
    if (view) {
      forgetSurface(view);
      view.destroy();
      view = null;
    }
    if (wrapperEl) {
      wrapperEl.remove();
      wrapperEl = null;
    }
  };

  /**
   * Replaces the document with `parsed` as one step of the history, touching only the blocks that
   * differ, so that marks elsewhere and the caret stay. The host is told unless the change is its own.
   */
  const load = (parsed: ParsedDoc, silent: boolean, changes?: TextChange[]) => {
    if (!view || !prevSerialize) return;
    const tr = replaceDocument(view.state, parsed.doc).setMeta(APPLY_EDITS_META, {
      parsed,
      silent,
      changes,
    } satisfies Reload);
    const step = tr.steps.length === 0 ? SourceStep.between(textStateOf(prevSerialize), textStateOf(parsed)) : null;
    if (step) tr.step(step);
    if (tr.steps.length === 0) return;
    view.dispatch(closeHistory(tr));
    view.dispatch(closeHistory(view.state.tr));
  };

  /** Undoes or redoes one step if that gives exactly `text`. */
  const followHistory = (text: string): boolean => {
    if (!view || !prevSerialize) return false;
    for (const command of [undo, redo]) {
      let found: Transaction | null = null;
      command(view.state, (tr) => {
        found = tr;
      });
      const tr = found as Transaction | null;
      if (!tr) continue;
      let state = textStateOf(prevSerialize);
      for (const step of tr.steps) if (step instanceof SourceStep) state = step.applyTo(state);
      if (assembleDoc(tr.doc, state, prevSerialize).markdown !== text) continue;
      // `currentText` already holds `text`, so the host is not told of its own change.
      view.dispatch(tr.setMeta(APPLY_EDITS_META, { silent: true }));
      return true;
    }
    return false;
  };

  const mountView = (parsed: ParsedDoc) => {
    clearErrorBanner();
    destroyView();
    prevSerialize = parsed;

    const state = createFwmdEditorState(parsed.doc, {
      hostWs,
      getHostWs: () => hostWs,
      onActiveWritingSystemChange: host.onActiveWritingSystemChange,
      getSourceMap: () => prevSerialize?.sourceMap ?? null,
      isEditable: () => isEditable,
      subscribeEditable,
      controls,
      getControls: () => controls,
      subscribeControls,
      toolbar: host.toolbar ?? 'full',
      onOpenLink: host.onOpenLink,
      openPicker: host.openPicker,
      hasPicker: (kind) => pickerKinds?.includes(kind) ?? true,
      subscribePickerKinds: subscribeEditable,
      onPickNotApplied: host.onPickNotApplied,
      onRequestNativeSource: host.onRequestNativeSource,
      withUiPlugins: true,
      ignoreDiagnosticSourcesInVernacular: ignoreDiagSources,
      getHover: host.getHover,
      onHoverCommand: host.onHoverCommand,
      getCodeActions: host.getCodeActions,
      applyEdits: (edits) => editor.applyEdits(edits),
      runCodeAction: host.runCodeAction,
      quickFixOnContextMenu: host.quickFixOnContextMenu,
    });
    wrapperEl = doc.createElement('div');
    wrapperEl.className = 'fwmd-editor';
    syncWrapperClasses();
    wrapperEl.addEventListener(
      'keydown',
      (e) => {
        if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === '/' || e.code === 'Slash')) {
          if (!isEditable || (host.toolbar ?? 'full') === 'none') return;
          e.preventDefault();
          e.stopPropagation();
          editor.openMenuSearch();
        }
      },
      true,
    );
    wrapperEl.addEventListener('click', holdLinkClick);
    wrapperEl.addEventListener('auxclick', holdLinkClick);
    container.appendChild(wrapperEl);

    view = new EditorView(wrapperEl, {
      state,
      editable: () => isEditable,
      handleClick: (_view, _pos, event) => opensLink(event),
      // A letter would replace a selected block that holds no text, so there it does nothing.
      handleTextInput: ({ state: { selection } }) =>
        selection instanceof NodeSelection && selection.node.isBlock && selection.node.isAtom,
      attributes: {
        class: 'fwmd-pm',
        spellcheck: host.spellcheck ? 'true' : 'false',
      },
      nodeViews: {
        image: (node, editorView, getPos) => new ImageNodeView(node, editorView, getPos, host),
        gloss_block: (node, editorView, getPos, decorations) =>
          new GlossNodeView(
            node,
            editorView,
            getPos,
            host,
            () => isEditable,
            decorations,
            subscribeEditable,
            (kind) => pickerKinds?.includes(kind) ?? true,
          ),
        front_matter: (node, editorView, getPos) =>
          new FrontMatterNodeView(node, editorView, getPos, () => isEditable, subscribeEditable),
        code_block: (node, editorView) => new CodeBlockNodeView(node, editorView.dom.ownerDocument),
      },
      dispatchTransaction(tr: Transaction) {
        if (!view || destroyed) return;
        const reload = tr.getMeta(APPLY_EDITS_META) as Reload | undefined;
        if (!isEditable && tr.docChanged && !reload) {
          return;
        }
        const applied = view.state.applyTransaction(tr);
        let nextState = applied.state;
        const changed = applied.transactions.some((t) => t.docChanged);
        const prev = prevSerialize;
        let serialized: ReturnType<typeof assembleDoc> | null = null;

        if (changed && prev) {
          if (isHistoryTransaction(tr)) {
            let state = textStateOf(prev);
            for (const step of tr.steps) if (step instanceof SourceStep) state = step.applyTo(state);
            if (state.blocks.length === nextState.doc.childCount) {
              serialized = assembleDoc(nextState.doc, state, prev);
            }
          }
          if (reload?.parsed) {
            serialized = assembleDoc(nextState.doc, textStateOf(reload.parsed), prev);
          } else if (!serialized) {
            const written = serializeFwmd(nextState.doc, prev);
            serialized = written;
            for (const block of written.rewritten) host.onRewrite?.(block);
          }
          const recorded = isHistoryTransaction(tr) || tr.steps.some((s) => s instanceof SourceStep);
          const step = recorded ? null : SourceStep.between(textStateOf(prev), textStateOf(serialized));
          // Part of the same transaction, so that the history keeps it in the same event.
          if (step) nextState = view.state.applyTransaction(tr.step(step)).state;
          prevSerialize = serialized;
        }

        view.updateState(nextState);

        if (changed && serialized) {
          const text = serialized.markdown;
          const changes = isHistoryTransaction(tr) ? computeMinimalChanges(currentText, text) : serialized.blockChanges;
          currentText = text;
          if (!reload?.silent) {
            version++;
            host.onChange?.({ text, changes: reload?.changes ?? changes, version });
          }
        }
        if (tr.selectionSet || tr.docChanged) host.onViewStateChange?.();
      },
    });
  };

  const parseOptions = host.eol ? { eol: host.eol } : undefined;
  const initialParsed = parseFwmd(initialText, undefined, parseOptions);
  if (!initialParsed.ok) {
    reportError(initialParsed);
  } else {
    mountView(initialParsed);
  }

  const viewStateContext = (): ViewStateContext | null =>
    !destroyed && view && prevSerialize
      ? {
          view,
          serialized: prevSerialize,
        }
      : null;

  const editor: FwmdEditor = {
    getText(): string {
      return currentText;
    },

    setText(text: string): void {
      if (destroyed || text === currentText) return;
      currentText = text;
      const parsed = parseFwmd(text, undefined, parseOptions);
      if (!parsed.ok) {
        destroyView();
        prevSerialize = null;
        reportError(parsed);
        return;
      }

      if (!view) {
        mountView(parsed);
        version++;
        return;
      }

      version++;
      // The host's own undo or redo arrives as new text: move through the history, do not add to it.
      if (!followHistory(text)) load(parsed, true);
    },

    setEditable(editable: boolean): void {
      if (destroyed || isEditable === editable) return;
      isEditable = editable;
      syncWrapperClasses();
      if (view) {
        view.setProps({ editable: () => isEditable });
      }
      for (const cb of editableListeners) {
        cb();
      }
    },

    setControls(next: ControlsMode): void {
      if (destroyed || controls === next) return;
      controls = next;
      syncWrapperClasses();
      if (view && next === 'fewer') {
        closeSlashMenuOnView(view);
      }
      for (const cb of controlsListeners) {
        cb();
      }
    },

    openMenuSearch(): void {
      if (destroyed || !view || !isEditable) return;
      openMenuSearchOnView(view);
    },

    setFormatRowOpen(open: boolean): void {
      if (destroyed || !view) return;
      setFormatRowOpenOnView(view, open);
    },

    setPickerKinds(kinds: readonly PickerKind[]): void {
      if (destroyed) return;
      pickerKinds = [...kinds];
      // The gloss blocks listen here and show or hide their buttons.
      for (const cb of editableListeners) {
        cb();
      }
    },

    setWritingSystems(ws: Record<string, WritingSystemOverride>): void {
      if (destroyed) return;
      hostWs = { ...ws };
      if (view) {
        view.dispatch(view.state.tr.setMeta(setWritingSystemsMeta, hostWs));
      }
    },

    setIgnoreDiagnosticSourcesInVernacular(sources: readonly string[]): void {
      if (destroyed) return;
      ignoreDiagSources = [...sources];
      if (view) {
        view.dispatch(view.state.tr.setMeta(setIgnoreDiagnosticSourcesMeta, ignoreDiagSources));
      }
    },

    setDiagnostics(diagnostics: EditorDiagnostic[], diagVersion?: number): void {
      if (destroyed || !view || !prevSerialize) return;
      if (diagVersion !== undefined && diagVersion < version) return;
      view.dispatch(
        view.state.tr.setMeta(setDiagnosticsMeta, {
          diagnostics,
          version: diagVersion ?? version,
          sourceMap: prevSerialize.sourceMap,
          glossCells: true,
        }),
      );
    },

    setDecorations(owner: string, decorations: readonly ExternalDecoration[]): void {
      if (destroyed || typeof owner !== 'string' || !owner) return;
      if (!view || !prevSerialize) return;
      view.dispatch(
        view.state.tr.setMeta(setExternalDecorationsMeta, {
          owner,
          decorations,
          sourceMap: prevSerialize.sourceMap,
        }),
      );
    },

    getViewState() {
      const ctx = viewStateContext();
      return ctx ? readViewState(ctx) : null;
    },

    setCaretAtPoint(clientX: number, clientY: number): void {
      if (destroyed || !view) return;
      const hit = view.posAtCoords({ left: clientX, top: clientY });
      if (!hit) return;
      const { from, to, empty } = view.state.selection;
      if (!empty && hit.pos >= from && hit.pos <= to) return;
      view.focus();
      view.dispatch(view.state.tr.setSelection(Selection.near(view.state.doc.resolve(hit.pos))));
    },

    sourceOffsetAtPoint(clientX: number, clientY: number): number | null {
      const ctx = viewStateContext();
      return ctx ? sourceOffsetAtPoint(ctx, clientX, clientY) : null;
    },

    revealRange(mdFrom: number, mdTo?: number, options?: { focus?: boolean }): void {
      if (destroyed || !view || !prevSerialize) return;
      const range = prevSerialize.sourceMap.mdRangeToPm(mdFrom, mdTo ?? mdFrom);
      const max = view.state.doc.content.size;
      const from = Math.max(0, Math.min(max, range.from));
      const to = Math.max(from, Math.min(max, range.to));

      const $from = view.state.doc.resolve(from);
      const $to = view.state.doc.resolve(to);
      let sel: Selection;
      const nodeAfter = $from.nodeAfter;
      if (
        nodeAfter &&
        nodeAfter.isAtom &&
        !nodeAfter.isInline &&
        to <= from + nodeAfter.nodeSize
      ) {
        sel = NodeSelection.create(view.state.doc, from);
      } else if (from < to) {
        const selFrom = $from.parent.isTextblock ? from : Selection.near($from, 1).from;
        const selTo = $to.parent.isTextblock ? to : Selection.near($to, -1).to;
        if (
          selFrom < selTo &&
          view.state.doc.resolve(selFrom).parent.isTextblock &&
          view.state.doc.resolve(selTo).parent.isTextblock
        ) {
          sel = TextSelection.create(view.state.doc, selFrom, selTo);
        } else {
          sel = Selection.near($from);
        }
      } else {
        sel = Selection.near($from);
      }
      forgetSurface(view);
      // A jump does not select a block that holds no text: the next key would act on it.
      const off = offLine(view.state.doc, sel);
      view.dispatch(view.state.tr.setSelection(off ?? sel));
      const focus = options?.focus !== false;
      if (focus) {
        view.focus();
      } else {
        // A cell or textarea left focused would go on being reported as the caret.
        const focused = doc.activeElement as HTMLElement | null;
        if (focused && focused !== view.dom && view.dom.contains(focused)) focused.blur();
      }
      const ctx = viewStateContext();
      if (ctx && selectInSurface(ctx, mdFrom, mdTo ?? mdFrom, { focus })) return;
      // With the caret moved off the block, the host still hears of the range it asked for.
      if (off) holdRevealed(view, { anchor: mdFrom, head: mdTo ?? mdFrom });
      if (sel instanceof NodeSelection) {
        scrollToReveal(view.nodeDOM(sel.from) as Element | null);
        return;
      }
      const at = view.domAtPos(sel.from).node;
      scrollToReveal((at.nodeType === 1 ? at : at.parentElement) as Element | null, () => view!.coordsAtPos(sel.from));
    },

    scrollToSource(mdOffset: number): void {
      if (destroyed || !view || !prevSerialize) return;
      const { from } = prevSerialize.sourceMap.mdRangeToPm(mdOffset, mdOffset);
      const pos = Math.max(0, Math.min(view.state.doc.content.size, from));
      const at = view.domAtPos(pos).node;
      const el = (at.nodeType === 1 ? at : at.parentElement) as Element | null;
      if (el?.scrollIntoView) scrollToTop(el, () => view!.coordsAtPos(pos));
    },

    applyEdits(edits: TextChange[]): boolean {
      if (destroyed || !isEditable) return false;
      if (edits.length === 0) return true;
      const nextText = applyTextChanges(currentText, edits);
      if (nextText === currentText) return true;
      const parsed = parseFwmd(nextText, undefined, parseOptions);
      if (!parsed.ok) {
        host.onError?.({
          reason: parsed.reason,
          message: parsed.message,
          line: parsed.line,
        });
        return false;
      }

      if (!view) {
        currentText = nextText;
        mountView(parsed);
        version++;
        host.onChange?.({ text: nextText, changes: edits, version });
        return true;
      }

      load(parsed, false, edits);
      return true;
    },

    getActiveWritingSystem(): ActiveSpanInfo | null {
      if (!view) return null;
      return getActiveWritingSystemFromState(view.state);
    },

    toggleWritingSystem(opts: ToggleWritingSystemOptions): boolean {
      if (!view || !isEditable) return false;
      if (fieldAt(view)) {
        host.onCommandNotApplied?.(
          'Move the cursor into the document text to change writing systems.',
        );
        return false;
      }
      const ok = toggleWritingSystem(opts)(view.state, view.dispatch, view);
      if (ok) view.focus();
      return ok;
    },

    exitWritingSystem(): boolean {
      if (!view || !isEditable) return false;
      if (fieldAt(view)) {
        host.onCommandNotApplied?.(
          'Move the cursor into the document text to leave a writing system span.',
        );
        return false;
      }
      const ok = exitWritingSystem()(view.state, view.dispatch, view);
      if (ok) view.focus();
      return ok;
    },

    insertGlossExample(): boolean {
      if (!view || !isEditable) return false;
      const field = fieldAt(view);
      const command = field ? afterBlock(field.block, insertGlossExample()) : insertGlossExample();
      const ok = command(view.state, view.dispatch, view);
      if (ok) view.focus();
      return ok;
    },

    focus(): void {
      // Back to the cell or caption: on the whole block, typing would replace it.
      if (view && !focusDroppedSurface(view)) view.focus();
    },

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      editableListeners.clear();
      destroyView();
      clearErrorBanner();
    },
  };

  host.onReady?.(editor);
  return editor;
}
