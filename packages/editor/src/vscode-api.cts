// The types of the FieldWorks Markdown VS Code extension's API (`johnml1135.fwmd`), for extensions that use it:
// `import type { FwmdApi } from '@fwmd/editor/vscode-api'`. Types only, with no runtime code; needs `@types/vscode`.
// Other extensions depend on these names: see packages/vscode/test/public-names.test.mjs before changing one.
// A .cts file, so that CommonJS and ES module projects can both import it. It imports only `vscode` and
// `markdown-it`: a consumer must not need the editor's own types, which need the DOM.
// @types/markdown-it declares MarkdownIt once for `require` and once for `import`, and the two do not match.
import type MarkdownItCjs from 'markdown-it' with { 'resolution-mode': 'require' };
import type MarkdownItEsm from 'markdown-it' with { 'resolution-mode': 'import' };
import type * as vscode from 'vscode';
import type {
  ActiveSpanInfo,
  ExternalDecoration,
  ExternalDecorationStyle,
  PickerKind,
  PickerRequest,
  PickerResult,
  WritingSystemOverride,
} from './shared-types.cjs';

export type {
  ActiveSpanInfo,
  ExternalDecoration,
  ExternalDecorationStyle,
  PickerKind,
  PickerRequest,
  PickerResult,
  WritingSystemOverride,
};

export type WritingSystemMap = Record<string, WritingSystemOverride>;

export interface WritingSystemProvider {
  /**
   * Synchronously returns writing-system overrides keyed by BCP 47 tag
   * (matched case-insensitively). `documentUri` is provided when known.
   */
  getWritingSystems(documentUri?: string): WritingSystemMap | undefined;
  /** Optional change notification hook when the provider's overrides update. */
  onDidChange?(listener: () => void): { dispose(): void };
}

export interface PickerContext {
  documentUri: string;
}

export type PickerProvider = (
  request: PickerRequest,
  context: PickerContext,
) => Promise<PickerResult | null | undefined> | PickerResult | null | undefined;

export interface CustomBlockRenderRequest {
  language: string;
  info: string;
  body: string;
  editable: boolean;
  documentUri: string;
}

export type CustomBlockRenderer = (
  request: CustomBlockRenderRequest,
) => Promise<CustomBlockRenderResult | null | undefined> | CustomBlockRenderResult | null | undefined;

export interface CustomBlockRenderResult {
  text?: string;
  html?: string;
}

/**
 * One Rich editor panel, shaped like `vscode.TextEditor`. An immutable snapshot: a later change makes a new
 * object. Positions always fit the current text of `document`.
 */
export interface LiveEditor {
  readonly document: vscode.TextDocument;
  /** The `TextDocument.version` the positions below fit. */
  readonly documentVersion: number;
  /** `active` is the caret. A caret in a gloss cell or picture caption maps to its place in the source. */
  readonly selection: vscode.Selection;
  /** The lines of the blocks on screen; empty while the panel is hidden. */
  readonly visibleRanges: readonly vscode.Range[];
  readonly viewColumn: vscode.ViewColumn | undefined;
}

export interface RevealRangeOptions {
  /** Scroll and select without taking the keyboard focus. */
  readonly preserveFocus?: boolean;
}

export interface LiveDecorationRange {
  readonly range: vscode.Range;
  readonly style: ExternalDecorationStyle;
  /** VS Code ThemeColor id (e.g. 'charts.blue', mapped to var(--vscode-charts-blue)) or CSS hex color. */
  readonly color?: string;
  readonly hoverMessage?: string;
}

export interface FwmdApi {
  readonly apiVersion: 1;
  /** Adds FWMD to `md`, a markdown-it instance, and returns it. */
  extendMarkdownIt<T extends MarkdownItCjs | MarkdownItEsm>(md: T): T;
  registerWritingSystems(provider: WritingSystemProvider): vscode.Disposable;
  readonly onDidChangeWritingSystems: vscode.Event<void>;
  hasFwmdMarker(text: string): boolean;
  registerPicker(kind: PickerKind, provider: PickerProvider): vscode.Disposable;
  registerCustomBlockRenderer(language: string, renderer: CustomBlockRenderer): vscode.Disposable;
  getActiveWritingSystem(): ActiveSpanInfo | null;
  readonly onDidChangeActiveWritingSystem: vscode.Event<ActiveSpanInfo | null>;
  getVisibleLiveDocuments(): readonly vscode.TextDocument[];
  readonly onDidChangeVisibleLiveDocuments: vscode.Event<readonly vscode.TextDocument[]>;
  /**
   * The visible Rich editor panels that have reported a caret. One document in two panels gives two entries.
   */
  readonly visibleLiveEditors: readonly LiveEditor[];
  /** Fires when the set of visible Rich editors changes, not when a caret moves or a panel scrolls. */
  readonly onDidChangeVisibleLiveEditors: vscode.Event<readonly LiveEditor[]>;
  /**
   * The active Rich editor, following `vscode.window.activeTextEditor`: it stays active while focus is in the
   * sidebar or bottom panel, and is undefined once another editor tab takes over (or before the panel has
   * reported a caret).
   */
  getActiveLiveEditor(): LiveEditor | undefined;
  /** Fires when another panel (or none) becomes the active Rich editor, not when its caret moves. */
  readonly onDidChangeActiveLiveEditor: vscode.Event<LiveEditor | undefined>;
  /**
   * Fires for any visible Rich editor panel, active or not, when its caret or selection changes, and after typing or another edit of
   * the document. Held until the document has the text the caret was measured on, and throttled.
   */
  readonly onDidChangeLiveEditorSelection: vscode.Event<LiveEditor>;
  /** Fires for any visible Rich editor panel, active or not, when its visible ranges change. Throttled. */
  readonly onDidChangeLiveEditorVisibleRanges: vscode.Event<LiveEditor>;
  /**
   * Selects and scrolls to `range` in the active (or most recently active) Rich editor showing `uri`, waiting
   * a few seconds for a panel that is still loading. False when no Rich editor shows this file. Resolves once
   * the editor has reported the new selection, so `getActiveLiveEditor()` shows it, and, without
   * `preserveFocus`, once it has the keyboard or half a second has passed without; after a second without a
   * report it resolves anyway.
   */
  revealRange(uri: vscode.Uri, range: vscode.Range, options?: RevealRangeOptions): Promise<boolean>;
  /**
   * Sets inline decorations in any Rich editor showing `uri`, scoped to `owner` (e.g. `'vern.marks'`, `'vern.lens'`).
   * Replaces only that owner's decorations; pass `[]` to clear. Auto-cleared when the document closes.
   */
  setDecorations(
    uri: vscode.Uri | string,
    owner: string,
    ranges: readonly LiveDecorationRange[],
  ): void;
}
