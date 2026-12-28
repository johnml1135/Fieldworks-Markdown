import type { CustomBlockRenderResult } from '@fwmd/editor/vscode-api';
import type {
  ActiveSpanInfo,
  ControlsMode,
  EditorCodeAction,
  EditorDiagnostic,
  EditorHover,
  ExternalDecoration,
  PickerKind,
  PickerRequest,
  PickerResult,
  TextChange,
  WritingSystemOverride,
} from '@fwmd/editor';

export type LiveEditorCommand =
  | 'toggleVernacular'
  | 'toggleAnalysis'
  | 'exitSpan'
  | 'insertGloss';

export type { CustomBlockRenderResult };

export type HostToWebview =
  | {
      type: 'init';
      /** Numbers the text; the webview sends it back with what it makes of that text. */
      rev?: number;
      text: string;
      editable: boolean;
      writingSystems: Record<string, WritingSystemOverride>;
      diagnostics: EditorDiagnostic[];
      diagnosticsVersion: number;
      customBlockLanguages?: string[];
      /** The picker kinds with a registered provider. */
      pickerKinds?: PickerKind[];
      ignoreDiagnosticSourcesInVernacular?: string[];
      controls?: ControlsMode;
    }
  | { type: 'tooLarge'; byteLength: number; limitBytes: number; fileName: string }
  | { type: 'setText'; text: string; editable?: boolean; rev?: number }
  | { type: 'setEditable'; editable: boolean }
  | { type: 'setControls'; controls: ControlsMode }
  | { type: 'setWritingSystems'; writingSystems: Record<string, WritingSystemOverride> }
  | { type: 'setIgnoreDiagnosticSources'; sources: string[] }
  | { type: 'setDiagnostics'; diagnostics: EditorDiagnostic[]; version: number }
  | { type: 'setDecorations'; owner: string; decorations: ExternalDecoration[] }
  /** `top`: an offset to scroll to the top of the view, when that is not where the range is. */
  | { type: 'revealRange'; from: number; to: number; focus?: boolean; id?: number; top?: number }
  /** One user gesture for the smoke test, which cannot reach into the webview. */
  | { type: 'testDrive'; step: TestDriveStep }
  | { type: 'command'; command: LiveEditorCommand }
  | { type: 'hoverReply'; id: number; hover: EditorHover | null }
  /** `actions` is null when they could not be loaded. */
  | { type: 'codeActionsReply'; id: number; actions: EditorCodeAction[] | null }
  | { type: 'pickerReply'; id: number; result: PickerResult | null }
  | { type: 'customBlockReply'; id: number; rendered: CustomBlockRenderResult | null }
  | { type: 'setCustomBlockLanguages'; languages: string[] }
  | { type: 'setPickerKinds'; kinds: PickerKind[] }
  | { type: 'flushRequest'; id: number };

export type WebviewToHost =
  | { type: 'ready' }
  | { type: 'change'; text: string; changes: TextChange[]; version: number; rev?: number }
  | { type: 'activeWs'; info: ActiveSpanInfo | null }
  | { type: 'hoverRequest'; id: number; offset: number }
  | { type: 'hoverCommand'; uri: string }
  | { type: 'codeActionsRequest'; id: number; menu: number; from: number; to: number }
  | { type: 'pickerRequest'; id: number; request: PickerRequest }
  | {
      type: 'customBlockRequest';
      id: number;
      language: string;
      info: string;
      body: string;
      editable: boolean;
    }
  | { type: 'openAsText' }
  | { type: 'openLink'; href: string }
  | { type: 'openAnyway' }
  | { type: 'pickNotApplied'; message: string }
  | { type: 'rewritten'; block: string; line: number; before: string; after: string; message: string }
  | { type: 'pictureStatus'; src: string; loaded: boolean; naturalWidth: number }
  | { type: 'error'; reason: string; message: string; line?: number }
  | { type: 'flushDone'; id: number; text: string; rev?: number }
  | { type: 'versionSync'; version: number; remounted?: boolean }
  /** Offsets measured on the webview text of `version`; `flush` asks to apply that text at once. */
  | {
      type: 'viewState';
      version: number;
      rev?: number;
      anchor: number;
      head: number;
      visible: { from: number; to: number }[];
      flush?: boolean;
      /** The `id` of the `revealRange` this is the first report after. */
      revealed?: number;
    }
  | { type: 'runCodeAction'; id: string };

export type TestDriveStep =
  | { caretAfter: string }
  | { type: string }
  | { quickFix: string }
  | { contextMenuOn: string }
  | { sourceButton: true };
