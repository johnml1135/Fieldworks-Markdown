import type {
  ActiveSpanInfo,
  PickerKind,
  PickerRequest,
  PickerResult,
} from '@fwmd/editor';
import type MarkdownIt from 'markdown-it';
import type * as vscode from 'vscode';
import type {
  CustomBlockRenderRequest,
  CustomBlockRenderer,
  PickerContext,
  PickerProvider,
} from './live-registries.js';
import type { CustomBlockRenderResult } from './webview-protocol.js';
import type {
  WritingSystemMap,
  WritingSystemOverride,
  WritingSystemProvider,
} from './ws-registry.js';

export type {
  ActiveSpanInfo,
  CustomBlockRenderRequest,
  CustomBlockRenderResult,
  CustomBlockRenderer,
  PickerContext,
  PickerKind,
  PickerProvider,
  PickerRequest,
  PickerResult,
  WritingSystemMap,
  WritingSystemOverride,
  WritingSystemProvider,
};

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

export interface FwmdApi {
  readonly apiVersion: 1;
  extendMarkdownIt(md: MarkdownIt): MarkdownIt;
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
}
