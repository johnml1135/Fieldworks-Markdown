import type { EditorViewState } from './view-state.js';
import type { RewrittenBlock, TextChange } from './serialize.js';
// Shared with the VS Code extension's API, which other extensions import without the editor.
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
  RewrittenBlock,
};

export interface EditorDiagnostic {
  id?: string;
  code?: string;
  severity: 'error' | 'warning' | 'info';
  message: string;
  /** UTF-16 offset in the current Markdown document. */
  from: number;
  /** UTF-16 offset in the current Markdown document. */
  to: number;
  source?: string;
}

export interface EditorHover {
  contents: string;
  range?: { from: number; to: number };
  isHtml?: boolean;
  trusted?: boolean;
}

export interface EditorCodeAction {
  title: string;
  kind?: string;
  edits: TextChange[];
  /** Set when the host has more to do (a command, edits to other files): passed to `runCodeAction`. */
  id?: string;
}

export interface CustomBlockContext {
  info: string;
  language: string;
  body: string;
  editable: boolean;
  updateBody(next: string): void;
}

export interface CustomBlockInstance {
  dom: HTMLElement;
  update?(body: string, editable?: boolean): void;
  destroy?(): void;
}

export type CustomBlockRenderer = (ctx: CustomBlockContext) => CustomBlockInstance | null;

export interface EditorChangeEvent {
  text: string;
  changes: TextChange[];
  version: number;
}

export type ToolbarMode = 'full' | 'compact' | 'none';

export type ControlsMode = 'fewer' | 'more';

export interface AvailableWritingSystem {
  tag: string;
  name?: string;
  via?: 'v' | 'a';
  direction?: 'ltr' | 'rtl';
  font?: string;
  keyboard?: string;
}

export interface ToggleWritingSystemOptions {
  lang?: string;
  via?: 'v' | 'a';
  dir?: 'ltr' | 'rtl';
}

export interface FwmdEditorHost {
  writingSystems?: Record<string, WritingSystemOverride>;
  editable?: boolean;
  spellcheck?: boolean;
  toolbar?: ToolbarMode;
  /** Which formatting controls to show: Google Docs slim default (`'fewer'`) or full toolbar + `/` menu (`'more'`). */
  controls?: ControlsMode;
  onChange?(event: EditorChangeEvent): void;
  onActiveWritingSystemChange?(info: ActiveSpanInfo | null): void;
  getHover?(mdOffset: number): Promise<EditorHover | null> | EditorHover | null;
  onHoverCommand?(commandUri: string): void;
  getCodeActions?(mdFrom: number, mdTo: number): Promise<EditorCodeAction[]> | EditorCodeAction[];
  /**
   * A right-click on an underlined word opens its fixes and keeps the browser's menu away. Off by default. A
   * click or tap on an underlined word opens them whatever this says.
   */
  quickFixOnContextMenu?: boolean;
  /** Called after the action's edits were applied. */
  runCodeAction?(id: string): void;
  /** The caret or selection may have moved; read it with `FwmdEditor.getViewState()`. */
  onViewStateChange?(): void;
  /** May take as long as the user needs: a pick for a morpheme that changed meanwhile is not written. */
  openPicker?(req: PickerRequest): Promise<PickerResult | null>;
  /** The kinds `openPicker` can answer; the others show no button. Absent: all of them. */
  pickerKinds?: readonly PickerKind[];
  /** A picked entry was not written, because the morpheme it was picked for changed or is gone. */
  onPickNotApplied?(message: string): void;
  renderCustomBlock?: CustomBlockRenderer;
  /** Maps a picture path in the text to the URL the host can load (for example a webview URI). */
  resolveImageSrc?(src: string): string;
  /** Reports whether a drawn picture loaded (for hosts that want to know, and for tests). */
  onImageLoad?(info: { src: string; loaded: boolean; naturalWidth: number }): void;
  ignoreDiagnosticSourcesInVernacular?: readonly string[];
  /** An edit could only be written by rewriting a block canonically. Undo gives its text back. */
  onRewrite?(block: RewrittenBlock): void;
  onError?(error: { reason: string; message: string; line?: number }): void;
  onReady?(editor: FwmdEditor): void;
  /** Called when the writer opens a link from the link preview bubble or `Alt+Enter`. */
  onOpenLink?(href: string): void;
  /**
   * Opens the Markdown source in the host's own text editor. Without it there is no Source button: the editor
   * has no source view of its own.
   */
  onRequestNativeSource?(): void;
}

export interface FwmdEditor {
  getText(): string;
  setText(text: string): void;
  setEditable(editable: boolean): void;
  setControls(controls: ControlsMode): void;
  openMenuSearch(): void;
  setFormatRowOpen(open: boolean): void;
  setWritingSystems(ws: Record<string, WritingSystemOverride>): void;
  setIgnoreDiagnosticSourcesInVernacular?(sources: readonly string[]): void;
  /** Replaces `host.pickerKinds`, as when a picker provider registers later. */
  setPickerKinds?(kinds: readonly PickerKind[]): void;
  setDiagnostics(diagnostics: EditorDiagnostic[], version?: number): void;
  /** Replaces inline decorations scoped to `owner` (pass `[]` to clear that owner). */
  setDecorations(owner: string, decorations: readonly ExternalDecoration[]): void;
  /** Selects and scrolls to the range; `focus: false` leaves the keyboard focus where it is. */
  revealRange(mdFrom: number, mdTo?: number, options?: { focus?: boolean }): void;
  /** Null while there is no Rich view, as with a merge conflict in the text. */
  getViewState(): EditorViewState | null;
  /** Moves the caret to a screen point, unless the point is inside the current selection. */
  setCaretAtPoint(clientX: number, clientY: number): void;
  /**
   * The UTF-16 offset in the Markdown source of the text at a screen point, without moving the caret, the focus or
   * the scroll. It is the caret place nearest the point. Null when the point is not on a letter or space of the
   * text, when there is no Rich view, and where the offset cannot be told exactly: the front matter, picture
   * captions, custom blocks, and an example cell that does not show its source as it is written.
   */
  sourceOffsetAtPoint(clientX: number, clientY: number): number | null;
  /** Scrolls until the text at this offset is at the top of the view. The caret does not move. */
  scrollToSource(mdOffset: number): void;
  /** False when the edits could not be applied. */
  applyEdits(edits: TextChange[]): boolean;
  getActiveWritingSystem(): ActiveSpanInfo | null;
  toggleWritingSystem(opts: ToggleWritingSystemOptions): boolean;
  exitWritingSystem(): boolean;
  insertGlossExample(): boolean;
  focus(): void;
  destroy(): void;
}
