import type { EditorViewState } from './view-state.js';
import type { RewrittenBlock, TextChange } from './serialize.js';
export type { RewrittenBlock };

export interface WritingSystemOverride {
  name?: string;
  font?: string;
  direction?: 'ltr' | 'rtl';
  fontSizeScale?: number;
  keyboard?: string;
}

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

export type PickerKind = 'link' | 'morpheme' | 'gloss' | 'picture';

export interface PickerRequest {
  kind: PickerKind;
  /** The language of the cell the pick is for. */
  lang?: string;
  /**
   * The language of the example's `\mb` line, or else of its `\tx` line, defaults applied: which dictionary the
   * example belongs to, also when `lang` is the gloss's language. Sent for `gloss` and `morpheme`.
   */
  exampleLang?: string;
  word?: string;
  morpheme?: string;
  query?: string;
  currentHref?: string;
  /** For `gloss` and `morpheme`: the sense the morpheme's `\sn` token records. Absent for `*` or no `\sn`. */
  currentGuid?: string;
}

/**
 * What a picker returns. Give `text`, `gloss` and `pos` as the dictionary has them: the editor writes each as one
 * morpheme, so `some people` becomes `some.people` and `mother-in-law` becomes `mother.in.law` (spec R-L2-13).
 */
export interface PickerResult {
  text?: string;
  gloss?: string;
  pos?: string;
  href?: string;
  /**
   * For `link` and `picture`: the target object's GUID. For `gloss` and `morpheme`: the picked sense's GUID, which
   * the editor writes to that morpheme's `\sn` tier. A missing or malformed GUID writes `*` (no sense).
   */
  guid?: string;
  alt?: string;
  title?: string;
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

export interface ActiveSpanInfo {
  lang: string | null;
  via: 'v' | 'a' | null;
  dir: 'ltr' | 'rtl' | null;
  name?: string;
  font?: string;
  keyboard?: string;
}

export interface EditorChangeEvent {
  text: string;
  changes: TextChange[];
  version: number;
}

export type ToolbarMode = 'full' | 'compact' | 'none';
export type EditorMode = 'rich' | 'current' | 'source';

export interface AvailableWritingSystem {
  tag: string;
  name?: string;
  via?: 'v' | 'a';
  direction?: 'ltr' | 'rtl';
  font?: string;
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
  mode?: EditorMode;
  onChange?(event: EditorChangeEvent): void;
  onModeChange?(mode: EditorMode): void;
  onActiveWritingSystemChange?(info: ActiveSpanInfo | null): void;
  getHover?(mdOffset: number): Promise<EditorHover | null> | EditorHover | null;
  onHoverCommand?(commandUri: string): void;
  getCodeActions?(mdFrom: number, mdTo: number): Promise<EditorCodeAction[]> | EditorCodeAction[];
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
  onRequestNativeSource?(): void;
}

export interface FwmdEditor {
  getText(): string;
  setText(text: string): void;
  setEditable(editable: boolean): void;
  getMode(): EditorMode;
  setMode(mode: EditorMode): void;
  openMenuSearch(): void;
  setFormatRowOpen(open: boolean): void;
  setWritingSystems(ws: Record<string, WritingSystemOverride>): void;
  setIgnoreDiagnosticSourcesInVernacular?(sources: readonly string[]): void;
  /** Replaces `host.pickerKinds`, as when a picker provider registers later. */
  setPickerKinds?(kinds: readonly PickerKind[]): void;
  setDiagnostics(diagnostics: EditorDiagnostic[], version?: number): void;
  /** Selects and scrolls to the range; `focus: false` leaves the keyboard focus where it is. */
  revealRange(mdFrom: number, mdTo?: number, options?: { focus?: boolean }): void;
  /** Null while the caret has no position in `getText()` (uncommitted source typing). */
  getViewState(): EditorViewState | null;
  /** Moves the caret to a screen point, unless the point is inside the current selection. */
  setCaretAtPoint(clientX: number, clientY: number): void;
  /** False when the edits could not be applied. */
  applyEdits(edits: TextChange[]): boolean;
  getActiveWritingSystem(): ActiveSpanInfo | null;
  toggleWritingSystem(opts: ToggleWritingSystemOptions): boolean;
  exitWritingSystem(): boolean;
  insertGlossExample(): boolean;
  focus(): void;
  destroy(): void;
}
