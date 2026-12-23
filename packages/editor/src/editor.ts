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
  Selection,
  TextSelection,
  type Transaction,
} from 'prosemirror-state';
import type { MarkType, Node as PmNode, NodeType } from 'prosemirror-model';
import { goToNextCell, tableEditing } from 'prosemirror-tables';
import { EditorView } from 'prosemirror-view';
import {
  exitWritingSystem,
  markKeyBindings,
  insertGlossExample,
  isMarkActive,
  setHeading,
  setParagraph,
  toggleBulletList,
  toggleOrderedList,
  toggleWritingSystem,
} from './commands.js';
import { footnoteInputRules } from './footnotes.js';
import type {
  ActiveSpanInfo,
  EditorDiagnostic,
  EditorMode,
  FwmdEditor,
  FwmdEditorHost,
  PickerKind,
  ToggleWritingSystemOptions,
  ToolbarMode,
  WritingSystemOverride,
} from './host.js';
import { CustomBlockNodeView } from './nodeviews/custom-block-nodeview.js';
import { FrontMatterNodeView } from './nodeviews/front-matter-nodeview.js';
import { ImageNodeView } from './nodeviews/image-nodeview.js';
import { GlossNodeView, getFocusedGlossPosOnView } from './nodeviews/gloss-nodeview.js';
import { highlightFwmd } from './highlight.js';
import {
  createHighlightedTextarea,
  type HighlightedTextareaHandle,
} from './highlighted-textarea.js';
import { pickElementAttrs } from './attrs.js';
import { fwmdParser, parseFwmd, type ParsedDoc } from './parse.js';
import { scrollToReveal } from './reveal.js';
import { edgeBreaksPlugin } from './plugins/edge-breaks.js';
import { headingsOnOneLine, keepLines } from './plugins/keep-lines.js';
import { separateLists } from './plugins/separate-lists.js';
import { attrSpacePlugin } from './plugins/attr-space.js';
import { bubbleMenuPlugin } from './plugins/bubble-menu.js';
import {
  commitCurrentSourceOnView,
  currentSourcePlugin,
  getActiveTopLevelBlock,
  getFirstBodyBlock,
  setCurrentSourceModeMeta,
  focusCurrentSource,
} from './plugins/current-source.js';
import {
  diagnosticsPlugin,
  setDiagnosticsMeta,
  setIgnoreDiagnosticSourcesMeta,
} from './plugins/diagnostics.js';
import { cellsHoldText } from './plugins/cells.js';
import { noteJoinsPlugin } from './plugins/note-joins.js';
import { keepAttrsPlugin } from './plugins/keep-attrs.js';
import { exampleNumbersPlugin } from './plugins/example-numbers.js';
import { slashMenuPlugin } from './plugins/slash-menu.js';
import {
  openMenuSearchOnView,
  setFormatRowOpenOnView,
  syncToolbarOnView,
  toolbarPlugin,
} from './plugins/toolbar.js';
import {
  getActiveWritingSystemFromState,
  setWritingSystemsMeta,
  wsDecorationsPlugin,
} from './plugins/ws-decorations.js';
import { readViewState, selectInSurface, type ViewStateContext,
  currentSourceOffset,
  focusedBlockPos,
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
import { APPLY_EDITS_META, loadCountPlugin, SOURCE_HINTS_META } from './meta.js';
import { afterNode, offLine } from './first-caret.js';
import { replaceDocument } from './replace-document.js';

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function computeMinimalChanges(prev: string, next: string): TextChange[] {
  if (prev === next) return [];
  let start = 0;
  const minLen = Math.min(prev.length, next.length);
  while (start < minLen && prev.charCodeAt(start) === next.charCodeAt(start)) {
    start++;
  }
  if (start > 0 && isLowSurrogate(prev.charCodeAt(start))) {
    start--;
  }
  let prevEnd = prev.length;
  let nextEnd = next.length;
  while (
    prevEnd > start &&
    nextEnd > start &&
    prev.charCodeAt(prevEnd - 1) === next.charCodeAt(nextEnd - 1)
  ) {
    prevEnd--;
    nextEnd--;
  }
  if (prevEnd < prev.length && isHighSurrogate(prev.charCodeAt(prevEnd - 1))) {
    prevEnd++;
    nextEnd++;
  }
  return [{ from: start, to: prevEnd, insert: next.slice(start, nextEnd) }];
}

/**
 * `before` with the change the source box made to it. The box holds LF line endings whatever the text has, so
 * the line endings of everything that was not typed over are those of `before`.
 */
function fromSourceBox(before: string, box: string, eol: '\n' | '\r\n'): string {
  const [change] = computeMinimalChanges(before.replace(/\r\n?/g, '\n'), box);
  if (!change) return before;
  const offset = (at: number): number => {
    let i = 0;
    for (let n = 0; n < at; n++) i += before.startsWith('\r\n', i) ? 2 : 1;
    return i;
  };
  return before.slice(0, offset(change.from)) + change.insert.replace(/\n/g, eol) + before.slice(offset(change.to));
}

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
    const attrs = { ...pickElementAttrs($start.parent.attrs), ...getAttrs(match) };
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
        const gloss = type.create({ ...pickElementAttrs($start.parent.attrs), info: 'gloss' });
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
        const hrNode = fwmdSchema.nodes.horizontal_rule.create(pickElementAttrs($start.parent.attrs));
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

  return keymap({
    'Mod-z': undo,
    'Mod-y': redo,
    'Mod-Shift-z': redo,
    ...markKeyBindings(),
    Escape: (state, dispatch, view) =>
      state.selection.empty ? exitWritingSystem()(state, dispatch, view) : false,
    'Mod-Alt-0': setParagraph(),
    'Mod-Alt-1': setHeading(1),
    'Mod-Alt-2': setHeading(2),
    'Mod-Alt-3': setHeading(3),
    'Mod-Alt-4': setHeading(4),
    'Mod-Shift-8': toggleBulletList(),
    'Mod-Shift-9': toggleOrderedList(),
    Enter: chainCommands(enterInNote, splitListItem(fwmdSchema.nodes.list_item)),
    'Shift-Enter': hardBreakCmd,
    Tab: chainCommands(goToNextCell(1), sinkListItem(fwmdSchema.nodes.list_item)),
    'Shift-Tab': chainCommands(goToNextCell(-1), liftListItem(fwmdSchema.nodes.list_item)),
    'Mod-Shift-g': insertGlossExample(),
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
  toolbar?: ToolbarMode;
  mode?: EditorMode;
  getEditorMode?: () => EditorMode;
  setEditorMode?: (mode: EditorMode) => void;
  onExitCurrentToRich?: () => void;
  openSourceBox?: (blockPos?: number | null) => void;
  withUiPlugins?: boolean;
  ignoreDiagnosticSourcesInVernacular?: readonly string[];
  getHover?: FwmdEditorHost['getHover'];
  onHoverCommand?: FwmdEditorHost['onHoverCommand'];
  getCodeActions?: FwmdEditorHost['getCodeActions'];
  applyEdits?: (edits: TextChange[]) => boolean;
  runCodeAction?: FwmdEditorHost['runCodeAction'];
}

export function createFwmdEditorState(
  docNode: PmNode,
  options: EditorStateOptions = {},
): EditorState {
  const editableFn = options.isEditable ?? (() => true);
  const plugins = [
    history(),
    loadCountPlugin(),
    ...(options.withUiPlugins
      ? [
          slashMenuPlugin({
            isEditable: editableFn,
            subscribeEditable: options.subscribeEditable,
            getHostWs: options.getHostWs,
          }),
        ]
      : []),
    buildFwmdInputRules(),
    attrSpacePlugin(),
    buildFwmdKeymap(),
    keepLines(),
    keymap(baseKeymap),
    dropCursor(),
    gapCursor(),
    tableEditing(),
    noteJoinsPlugin(),
    headingsOnOneLine(),
    separateLists(),
    edgeBreaksPlugin(),
    keepAttrsPlugin(),
    cellsHoldText(),
    wsDecorationsPlugin({
      initialHostWs: options.hostWs,
      onActiveWritingSystemChange: options.onActiveWritingSystemChange,
    }),
    exampleNumbersPlugin(),
    ...(options.withUiPlugins
      ? [
          currentSourcePlugin({
            initialMode: options.getEditorMode?.() ?? options.mode ?? 'rich',
            isEditable: editableFn,
            subscribeEditable: options.subscribeEditable,
            getSerialized: options.getSerialized ?? (() => null),
            onExitToRich: options.onExitCurrentToRich,
            openSourceBox: options.openSourceBox,
          }),
        ]
      : []),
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
    }),
    ...(options.withUiPlugins
      ? [
          toolbarPlugin({
            mode: options.toolbar ?? 'full',
            getEditorMode: options.getEditorMode,
            setEditorMode: options.setEditorMode,
            isEditable: editableFn,
            subscribeEditable: options.subscribeEditable,
            getHostWs: options.getHostWs,
          }),
          bubbleMenuPlugin({
            isEditable: editableFn,
            getEditorMode: options.getEditorMode,
            subscribeEditable: options.subscribeEditable,
            getHostWs: options.getHostWs,
          }),
        ]
      : []),
  ];

  return EditorState.create({
    schema: fwmdSchema,
    doc: docNode,
    selection: offLine(docNode, Selection.atStart(docNode)) ?? undefined,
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
  let lastEmittedText = initialText;
  let pmText = initialText;
  let isEditable = host.editable !== false;
  let mode: EditorMode = host.mode ?? 'rich';
  let hostWs: Record<string, WritingSystemOverride> = { ...(host.writingSystems || {}) };
  let ignoreDiagSources: readonly string[] = [
    ...(host.ignoreDiagnosticSourcesInVernacular || []),
  ];
  let version = 0;
  let destroyed = false;

  let prevSerialize: SerializePrev | null = null;
  let view: EditorView | null = null;
  let wrapperEl: HTMLElement | null = null;
  let fullSourceHandle: HighlightedTextareaHandle | null = null;
  let fullSourceTimer: ReturnType<typeof setTimeout> | null = null;
  let fullSourceDirty = false;
  let errorBannerEl: HTMLElement | null = null;
  const editableListeners = new Set<() => void>();
  let pickerKinds = host.pickerKinds;

  const subscribeEditable = (cb: () => void): (() => void) => {
    editableListeners.add(cb);
    return () => {
      editableListeners.delete(cb);
    };
  };

  const syncWrapperClasses = () => {
    if (!wrapperEl) return;
    const hasToolbar = (host.toolbar ?? 'full') !== 'none' && isEditable;
    wrapperEl.classList.toggle('fwmd-has-toolbar', hasToolbar);
    wrapperEl.classList.toggle('fwmd-readonly', !isEditable);
    wrapperEl.setAttribute('data-fwmd-mode', mode);
  };

  const clearFullSourceTimer = () => {
    if (fullSourceTimer !== null) {
      clearTimeout(fullSourceTimer);
      fullSourceTimer = null;
    }
  };

  /** The text the source box now stands for. */
  const sourceBoxText = (box: string): string => fromSourceBox(lastEmittedText, box, prevSerialize?.eol ?? '\n');

  const flushFullSourceChange = () => {
    clearFullSourceTimer();
    if (!fullSourceHandle) return;
    const nextText = sourceBoxText(fullSourceHandle.getValue());
    currentText = nextText;
    if (nextText !== lastEmittedText) {
      const changes = computeMinimalChanges(lastEmittedText, nextText);
      lastEmittedText = nextText;
      version++;
      host.onChange?.({ text: nextText, changes, version });
    }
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
    hint.textContent = 'Resolve the conflict in plain-text mode before editing visually.';
    banner.appendChild(title);
    banner.appendChild(hint);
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
    clearFullSourceTimer();
    if (fullSourceHandle) {
      fullSourceHandle.destroy();
      fullSourceHandle = null;
    }
    fullSourceDirty = false;
    if (view) {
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

  /** Gives the source box new text, keeping its caret and selection on the same characters. */
  const setSourceText = (text: string) => {
    if (!fullSourceHandle) return;
    const { textarea } = fullSourceHandle;
    const { selectionStart, selectionEnd } = textarea;
    const before = textarea.value;
    fullSourceHandle.setValue(text);
    // The box holds LF line endings, so compare what it holds rather than what it was given.
    const changes = computeMinimalChanges(before, textarea.value);
    const move = (at: number) => {
      let shift = 0;
      for (const c of changes) {
        if (at <= c.from) break;
        if (at < c.to) return c.from + shift + c.insert.length;
        shift += c.insert.length - (c.to - c.from);
      }
      return at + shift;
    };
    textarea.setSelectionRange(move(selectionStart), move(selectionEnd));
  };

  /**
   * What was typed in the source box becomes a step of its own before the text is changed from
   * outside, so that undoing that change does not also undo the typing.
   */
  const takeSourceTyping = (typed: string) => {
    if (!prevSerialize || typed === pmText) return;
    const parsed = parseFwmd(typed);
    if (parsed.ok) load(parsed, true);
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

  const createEditorState = (docNode: PmNode): EditorState =>
    createFwmdEditorState(docNode, {
      hostWs,
      getHostWs: () => hostWs,
      onActiveWritingSystemChange: host.onActiveWritingSystemChange,
      getSourceMap: () => prevSerialize?.sourceMap ?? null,
      getSerialized: () => prevSerialize,
      isEditable: () => isEditable,
      subscribeEditable,
      toolbar: host.toolbar ?? 'full',
      mode,
      getEditorMode: () => mode,
      setEditorMode: (next) => editor.setMode(next),
      onExitCurrentToRich: () => editor.setMode('rich'),
      openSourceBox: (blockPos) => {
        if (view && mode === 'current') dispatchModeSwitch(view, 'current', true, blockPos);
      },
      withUiPlugins: true,
      ignoreDiagnosticSourcesInVernacular: ignoreDiagSources,
      getHover: host.getHover,
      onHoverCommand: host.onHoverCommand,
      getCodeActions: host.getCodeActions,
      applyEdits: (edits) => editor.applyEdits(edits),
      runCodeAction: host.runCodeAction,
    });

  const syncFullSourceDom = () => {
    if (!view || !wrapperEl) return;
    if (mode === 'source') {
      view.dom.style.display = 'none';
      if (!fullSourceHandle) {
        const handle = createHighlightedTextarea({
          doc,
          wrapperClassName: 'fwmd-full-source-wrap',
          className: 'fwmd-full-source',
          readOnly: !isEditable,
          autoResize: false,
          highlight: highlightFwmd,
          onInput(val) {
            fullSourceDirty = true;
            currentText = sourceBoxText(val);
            clearFullSourceTimer();
            fullSourceTimer = setTimeout(() => {
              flushFullSourceChange();
            }, 150);
          },
        });
        handle.setValue(currentText);
        wrapperEl.appendChild(handle.wrapper);
        fullSourceHandle = handle;
        handle.textarea.focus();
        handle.textarea.setSelectionRange(0, 0);
        handle.textarea.scrollTop = 0;
        handle.syncScroll();
      } else {
        fullSourceHandle.setReadOnly(!isEditable);
      }
      return;
    }

    clearFullSourceTimer();
    if (fullSourceHandle) {
      flushFullSourceChange();
      fullSourceHandle.destroy();
      fullSourceHandle = null;
      fullSourceDirty = false;
    }
    view.dom.style.display = '';
  };

  const mountView = (parsed: ParsedDoc) => {
    clearErrorBanner();
    destroyView();
    prevSerialize = parsed;

    const state = createEditorState(parsed.doc);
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
    container.appendChild(wrapperEl);

    view = new EditorView(wrapperEl, {
      state,
      editable: () => isEditable,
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
        code_block: (node, editorView, getPos) =>
          new CustomBlockNodeView(
            node,
            editorView,
            getPos,
            host,
            () => isEditable,
            subscribeEditable,
          ),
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
            const written = serializeFwmd(nextState.doc, prev, tr.getMeta(SOURCE_HINTS_META));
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
          lastEmittedText = text;
          pmText = text;
          if (!reload?.silent) {
            version++;
            host.onChange?.({ text, changes: reload?.changes ?? changes, version });
          }
        }
        if (tr.selectionSet || tr.docChanged) host.onViewStateChange?.();
      },
    });

    if (mode === 'source') {
      syncFullSourceDom();
    }
  };

  const initialParsed = parseFwmd(initialText);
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
          mode,
          text: currentText,
          sourceTextarea: fullSourceHandle?.textarea ?? null,
        }
      : null;

  /**
   * Tells the view its mode. In Current, the block of the caret, the focused cell or caption, or else the one
   * at `blockPos`, shows its source, with the keyboard in it unless `focus` is false.
   */
  const dispatchModeSwitch = (
    editorView: EditorView,
    targetMode: EditorMode,
    focus: boolean,
    blockPos: number | null = null,
  ): void => {
    // Read where the caret is before the focus moves.
    const toSource = targetMode === 'current';
    const ctx = toSource && focus ? viewStateContext() : null;
    let state = ctx ? readViewState(ctx) : null;
    const focusedGlossPos = toSource ? getFocusedGlossPosOnView(editorView) : null;
    const surfacePos = toSource ? focusedBlockPos(editorView) : null;
    // Leaving a cell or caption writes it, so the transaction is made after that.
    if (focus) editorView.focus();
    let tr = editorView.state.tr.setMeta(setCurrentSourceModeMeta, targetMode);
    if (toSource) {
      const activePos = getActiveTopLevelBlock(editorView.state)?.pos;
      // A block with no caret of its own, such as a gloss, is selected whole.
      const selectionAt = (pos: number): Selection =>
        editorView.state.doc.nodeAt(pos)!.isAtom
          ? NodeSelection.create(editorView.state.doc, pos)
          : Selection.near(editorView.state.doc.resolve(pos + 1));
      if (focusedGlossPos !== null) {
        tr = tr.setSelection(selectionAt(focusedGlossPos));
      } else if (surfacePos !== null) {
        tr = tr.setSelection(selectionAt(surfacePos));
      } else if (blockPos !== null && blockPos !== activePos && editorView.state.doc.nodeAt(blockPos)) {
        // A click on a part of a block that takes no caret, such as a gloss's labels.
        tr = tr.setSelection(selectionAt(blockPos));
        state = null;
      } else if (activePos === undefined) {
        const firstBody = getFirstBodyBlock(editorView.state.doc);
        if (firstBody) tr = tr.setSelection(selectionAt(firstBody.pos));
      }
    }
    const wholeNode = tr.selection instanceof NodeSelection;
    editorView.dispatch(tr);
    if (toSource && focus) {
      const after = viewStateContext();
      if (!after || !state) {
        focusCurrentSource(editorView);
        return;
      }
      const from = currentSourceOffset(after, Math.min(state.anchor, state.head));
      const to = wholeNode ? from : currentSourceOffset(after, Math.max(state.anchor, state.head));
      focusCurrentSource(editorView, from, Math.max(from, to));
    }
  };

  /** `focus: false` changes the mode and leaves the keyboard focus alone. */
  const switchMode = (nextMode: EditorMode, focus: boolean): void => {
    if (destroyed || mode === nextMode) return;
    if (nextMode === 'source' && host.onRequestNativeSource) {
      if (mode === 'current' && view && !commitCurrentSourceOnView(view)) {
        return;
      }
      host.onRequestNativeSource();
      return;
    }
    // Back to Rich from the source box: keep the place, and leave no block selected for typing to replace.
    const fromBox =
      focus && mode === 'current' && !!doc.activeElement?.classList.contains('fwmd-current-source-input');
    let back: number | undefined;
    if (mode === 'current' && view) {
      if (!commitCurrentSourceOnView(view, { preserveFocus: fromBox })) return;
      const ctx = fromBox ? viewStateContext() : null;
      back = ctx ? readViewState(ctx)?.head : undefined;
    }
    if (mode === 'source' && fullSourceHandle) {
      flushFullSourceChange();
      const nextText = currentText;
      if (nextText !== pmText) {
        const parsed = parseFwmd(nextText);
        if (!parsed.ok) {
          reportError(parsed);
          if (focus) fullSourceHandle.textarea.focus();
          if (view) syncToolbarOnView(view);
          return;
        }
        clearErrorBanner();
        fullSourceHandle.destroy();
        fullSourceHandle = null;
        fullSourceDirty = false;
        currentText = nextText;
        lastEmittedText = nextText;
        mode = nextMode;
        syncWrapperClasses();
        if (view) {
          view.dom.style.display = '';
          prevSerialize = parsed;
          pmText = nextText;
          view.updateState(createEditorState(parsed.doc));
          dispatchModeSwitch(view, nextMode, focus);
          syncToolbarOnView(view);
        }
        host.onModeChange?.(mode);
        return;
      }
    }
    const prevMode = mode;
    mode = nextMode;
    syncWrapperClasses();
    if (view) {
      if (prevMode === 'source' || nextMode === 'source') {
        syncFullSourceDom();
      }
      if (nextMode !== 'source') {
        dispatchModeSwitch(view, nextMode, focus);
      }
      syncToolbarOnView(view);
      if (prevMode === 'current' && nextMode === 'rich' && focus) {
        if (back !== undefined) editor.revealRange(back, back);
        const { selection } = view.state;
        if (view.hasFocus() && selection instanceof NodeSelection) {
          view.dispatch(view.state.tr.setSelection(afterNode(view.state.doc, selection)));
        }
      }
    }
    host.onModeChange?.(mode);
  };

  /** Read through a call, as `switchMode` changes `mode` where the type checker does not see it. */
  const switchFailed = (): boolean => mode === 'source';

  const editor: FwmdEditor = {
    getText(): string {
      if (!destroyed) {
        if (mode === 'source' && fullSourceHandle) {
          flushFullSourceChange();
        } else if (mode === 'current' && view) {
          commitCurrentSourceOnView(view, { preserveFocus: true });
        }
      }
      return currentText;
    },

    setText(text: string): void {
      if (destroyed || text === currentText) return;
      if (mode === 'source' && fullSourceHandle) takeSourceTyping(currentText);
      clearFullSourceTimer();
      fullSourceDirty = false;
      currentText = text;
      lastEmittedText = text;
      const parsed = parseFwmd(text);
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
      if (mode === 'source' && fullSourceHandle) {
        setSourceText(text);
      }
      // The host's own undo or redo arrives as new text: move through the history, do not add to it.
      if (!followHistory(text)) load(parsed, true);
    },

    setEditable(editable: boolean): void {
      if (destroyed || isEditable === editable) return;
      isEditable = editable;
      syncWrapperClasses();
      if (fullSourceHandle) {
        fullSourceHandle.setReadOnly(!isEditable);
      }
      if (view) {
        view.setProps({ editable: () => isEditable });
      }
      for (const cb of editableListeners) {
        cb();
      }
    },

    getMode(): EditorMode {
      return mode;
    },

    setMode(nextMode: EditorMode): void {
      switchMode(nextMode, true);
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
        }),
      );
    },

    getViewState() {
      const ctx = viewStateContext();
      return ctx ? readViewState(ctx) : null;
    },

    setCaretAtPoint(clientX: number, clientY: number): void {
      if (destroyed || !view || mode !== 'rich') return;
      const hit = view.posAtCoords({ left: clientX, top: clientY });
      if (!hit) return;
      const { from, to, empty } = view.state.selection;
      if (!empty && hit.pos >= from && hit.pos <= to) return;
      view.focus();
      view.dispatch(view.state.tr.setSelection(Selection.near(view.state.doc.resolve(hit.pos))));
    },

    revealRange(mdFrom: number, mdTo?: number, options?: { focus?: boolean }): void {
      if (destroyed || !view || !prevSerialize) return;
      if (mode === 'source') {
        switchMode('rich', options?.focus !== false);
        // Text that cannot be read stays in the source box, with no Rich view to reveal anything in.
        if (switchFailed()) return;
      }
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
      view.dispatch(view.state.tr.setSelection(sel));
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
      if (sel instanceof NodeSelection) {
        scrollToReveal(view.nodeDOM(sel.from) as Element | null);
        return;
      }
      const at = view.domAtPos(sel.from).node;
      scrollToReveal((at.nodeType === 1 ? at : at.parentElement) as Element | null, () => view!.coordsAtPos(sel.from));
    },

    applyEdits(edits: TextChange[]): boolean {
      if (destroyed || !isEditable) return false;
      if (edits.length === 0) return true;
      if (mode === 'source' && fullSourceHandle && view) {
        if (fullSourceDirty) flushFullSourceChange();
        fullSourceDirty = false;
        takeSourceTyping(currentText);
      }
      const nextText = applyTextChanges(currentText, edits);
      if (nextText === currentText) return true;
      const parsed = parseFwmd(nextText);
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
        lastEmittedText = nextText;
        mountView(parsed);
        version++;
        host.onChange?.({ text: nextText, changes: edits, version });
        return true;
      }

      if (mode === 'source' && fullSourceHandle) {
        fullSourceDirty = false;
        clearFullSourceTimer();
        setSourceText(nextText);
      }

      load(parsed, false, edits);
      return true;
    },

    getActiveWritingSystem(): ActiveSpanInfo | null {
      if (!view) return null;
      return getActiveWritingSystemFromState(view.state);
    },

    toggleWritingSystem(opts: ToggleWritingSystemOptions): boolean {
      if (!view || !isEditable || mode === 'source') return false;
      const ok = toggleWritingSystem(opts)(view.state, view.dispatch, view);
      if (ok) view.focus();
      return ok;
    },

    exitWritingSystem(): boolean {
      if (!view || !isEditable || mode === 'source') return false;
      const ok = exitWritingSystem()(view.state, view.dispatch, view);
      if (ok) view.focus();
      return ok;
    },

    insertGlossExample(): boolean {
      if (!view || !isEditable || mode === 'source') return false;
      const ok = insertGlossExample()(view.state, view.dispatch, view);
      if (ok) view.focus();
      return ok;
    },

    focus(): void {
      if (mode === 'source' && fullSourceHandle) {
        fullSourceHandle.textarea.focus();
      } else {
        view?.focus();
      }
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
