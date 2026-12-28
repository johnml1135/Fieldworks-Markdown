import { randomBytes } from 'node:crypto';
import { basename } from 'node:path';
import type {
  ActiveSpanInfo,
  ControlsMode,
  EditorCodeAction,
  EditorDiagnostic,
  EditorHover,
  ExternalDecoration,
  PickerResult,
  TextChange,
  WritingSystemOverride,
} from '@fwmd/editor';
import * as vscode from 'vscode';
import { notify } from './notify.js';
import type { LiveDecorationRange, LiveEditor, RevealRangeOptions } from './api.js';
import {
  FWMD_LIVE_MARKDOWN_VIEW_TYPE,
  FWMD_LIVE_VIEW_TYPE,
  type CustomBlockRegistry,
  type PickerRegistry,
  getCustomTabUri,
  isDiagnosticRevealSelection,
  isFwmdCustomViewType,
  pickLiveViewType,
} from './live-registries.js';
import { LiveSessionSync } from './live-session-sync.js';
import { buildWebviewHtml } from './webview-html.js';
import { extractHoverInfo } from './hover-extract.js';
import type {
  TestDriveStep, HostToWebview, LiveEditorCommand, WebviewToHost } from './webview-protocol.js';

export { FWMD_LIVE_MARKDOWN_VIEW_TYPE, FWMD_LIVE_VIEW_TYPE, isFwmdCustomViewType, pickLiveViewType };

export const DEFAULT_MAX_RICH_EDITOR_FILE_SIZE_KB = 2048;

function fileSizeLimitBytes(getMaxKB?: () => number): number {
  const kb = getMaxKB?.() ?? DEFAULT_MAX_RICH_EDITOR_FILE_SIZE_KB;
  if (!Number.isFinite(kb) || kb <= 0) return 0;
  return Math.floor(kb * 1024);
}

function documentFileName(document: vscode.TextDocument): string {
  const rawPath = document.uri.path || document.uri.fsPath || '';
  return basename(rawPath) || rawPath || 'document';
}

const DEBOUNCE_MS = 250;
const SAVE_FLUSH_TIMEOUT_MS = 1_000;
const REVEAL_READY_TIMEOUT_MS = 5_000;
const CODE_ACTION_RESOLVE_COUNT = 50;
const REVEAL_REPORT_TIMEOUT_MS = 1_000;

function toEditorSeverity(severity: vscode.DiagnosticSeverity): EditorDiagnostic['severity'] {
  switch (severity) {
    case vscode.DiagnosticSeverity.Error:
      return 'error';
    case vscode.DiagnosticSeverity.Warning:
      return 'warning';
    default:
      return 'info';
  }
}

/** Where a diagnostic published with `range` is now. */
interface MovedRange {
  range: vscode.Range;
  from: number;
  to: number;
}

/**
 * The document's diagnostics in offsets of its text. VS Code goes on giving a diagnostic the range it was
 * published with after the text has moved, so `moved` holds where each one is until it gets a new range.
 */
function mapDiagnostics(
  document: vscode.TextDocument,
  moved: Map<vscode.Diagnostic, MovedRange>,
): EditorDiagnostic[] {
  const current = vscode.languages.getDiagnostics(document.uri);
  const before = new Map(moved);
  moved.clear();
  return current.map((d) => {
    let at = before.get(d);
    if (!at?.range.isEqual(d.range)) {
      at = { range: d.range, from: document.offsetAt(d.range.start), to: document.offsetAt(d.range.end) };
    }
    moved.set(d, at);
    return {
      code:
        d.code !== undefined
          ? String(typeof d.code === 'object' ? d.code.value : d.code)
          : undefined,
      severity: toEditorSeverity(d.severity),
      message: d.message,
      from: at.from,
      to: at.to,
      source: d.source,
    };
  });
}

function extractHoverText(
  hovers: readonly vscode.Hover[],
  document: vscode.TextDocument,
) {
  return extractHoverInfo(hovers, (pos) => document.offsetAt(pos as vscode.Position));
}

function normalizeUriKey(uri: vscode.Uri | string): string {
  if (typeof uri !== 'string') return uri.toString();
  try {
    return vscode.Uri.parse(uri).toString();
  } catch {
    return uri;
  }
}

function projectDecorations(
  document: vscode.TextDocument,
  ranges: readonly LiveDecorationRange[],
): ExternalDecoration[] {
  const out: ExternalDecoration[] = [];
  for (const item of ranges) {
    if (!item?.range) continue;
    const start = document.offsetAt(item.range.start);
    const end = document.offsetAt(item.range.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const deco: ExternalDecoration = { start, end, style: item.style };
    if (item.color !== undefined) deco.color = item.color;
    if (item.hoverMessage !== undefined) deco.hoverMessage = item.hoverMessage;
    out.push(deco);
  }
  return out;
}

/** What the host still has to do for a quick fix after the webview applied its edits to this document. */
interface PendingCodeAction {
  title: string;
  /** The provider's edit, without what the webview applies to this document. */
  edit?: vscode.WorkspaceEdit;
  command?: vscode.Command;
  /** The webview applies some text, so an edit that is left empty is no failure. */
  hasText: boolean;
  /** Equal for two fixes that do the same; absent where that cannot be told. */
  same?: string;
}

/** What a fix does, when its title, its text edits and its command say all of it. */
function fixKey(title: string, edits: TextChange[], command: vscode.Command | undefined): string | undefined {
  if (!command && edits.length === 0) return undefined;
  try {
    return JSON.stringify([title, edits, command?.command, command?.arguments]);
  } catch {
    return undefined;
  }
}

let nextCodeActionId = 1;

function extractCodeActions(
  items: readonly (vscode.CodeAction | vscode.Command)[],
  document: vscode.TextDocument,
  // The fixes the menu already has, to which these are added.
  pending: Map<string, PendingCodeAction>,
): EditorCodeAction[] {
  const actions: EditorCodeAction[] = [];
  const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
  for (const item of items) {
    const plain = typeof item.command === 'string';
    const action = plain ? undefined : (item as vscode.CodeAction);
    if ((item as vscode.CodeAction).disabled) continue;
    const command = plain ? (item as vscode.Command) : action?.command;
    const edit = action?.edit;
    const textEdits = edit?.get(document.uri) ?? [];
    const edits: TextChange[] = textEdits.map((te) => ({
      from: document.offsetAt(te.range.start),
      to: document.offsetAt(te.range.end),
      // The webview splices this as it is, and VS Code would rewrite any other line ending on apply.
      insert: te.newText.replace(/\r\n|\r|\n/g, eol),
    }));
    // Leave only what the webview does not apply. `undefined` removes this document's text edits.
    if (textEdits.length > 0) edit?.set(document.uri, undefined as unknown as vscode.TextEdit[]);
    // `size` counts text edits only, so what is left may still create, rename or delete a file.
    if (edits.length === 0 && !edit && !command) continue;
    let id: string | undefined;
    if (edit || command) {
      // An edit left for other files may differ where the key cannot see it.
      const same = edit?.size ? undefined : fixKey(item.title, edits, command);
      // One id for a fix that two findings both have, so that the menu lists it once.
      id = same === undefined ? undefined : [...pending].find(([, p]) => p.same === same)?.[0];
      id ??= String(nextCodeActionId++);
      pending.set(id, { title: item.title, edit, command, hasText: edits.length > 0, same });
    }
    actions.push({
      title: item.title,
      ...(action?.kind ? { kind: action.kind.value } : {}),
      edits,
      ...(id ? { id } : {}),
    });
  }
  return actions;
}

const SAFE_EXTERNAL_SCHEME_RE = /^(?:https?|mailto|silfw):/i;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/;

function sanitizeExternalLinkHref(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return null;
  return SAFE_EXTERNAL_SCHEME_RE.test(trimmed) ? trimmed : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Moves an offset across one document change, the way an editor moves its caret. */
function mapOffset(offset: number, changes: readonly vscode.TextDocumentContentChangeEvent[]): number {
  let out = offset;
  for (const c of [...changes].sort((a, b) => b.rangeOffset - a.rangeOffset)) {
    if (offset <= c.rangeOffset) continue;
    if (offset >= c.rangeOffset + c.rangeLength) out += c.text.length - c.rangeLength;
    else out += c.rangeOffset + c.text.length - offset;
  }
  return out;
}

/** Where a diagnostic's start goes: unlike a caret, past what is typed at it. */
function mapStart(offset: number, changes: readonly vscode.TextDocumentContentChangeEvent[]): number {
  let out = offset;
  for (const c of [...changes].sort((a, b) => b.rangeOffset - a.rangeOffset)) {
    if (offset >= c.rangeOffset + c.rangeLength) out += c.text.length - c.rangeLength;
    else if (offset > c.rangeOffset) out += c.rangeOffset + c.text.length - offset;
  }
  return out;
}

interface ViewOffsets {
  anchor: number;
  head: number;
  visible: { from: number; to: number }[];
}

function sameRanges(a: readonly vscode.Range[], b: readonly vscode.Range[]): boolean {
  return a.length === b.length && a.every((r, i) => r.isEqual(b[i]));
}

function sameActiveWs(a: ActiveSpanInfo | null, b: ActiveSpanInfo | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.lang === b.lang &&
    a.via === b.via &&
    a.dir === b.dir &&
    a.name === b.name &&
    a.font === b.font &&
    a.keyboard === b.keyboard
  );
}

function replacesDirtyTextTab(version: string): boolean {
  const [major, minor] = version.split('.').map((n) => Number.parseInt(n, 10));
  if (major === undefined || minor === undefined || Number.isNaN(major) || Number.isNaN(minor)) {
    return false;
  }
  return major > 1 || (major === 1 && minor >= 119);
}

function isDocumentWritable(document: vscode.TextDocument): boolean {
  return vscode.workspace.fs.isWritableFileSystem(document.uri.scheme) !== false;
}

/** Untitled documents have no folder; every other scheme (file, vscode-remote, ...) does. */
function hasFolder(document: vscode.TextDocument): boolean {
  return document.uri.scheme !== 'untitled';
}

function localRootsFor(extensionUri: vscode.Uri, document: vscode.TextDocument): vscode.Uri[] {
  const roots = [vscode.Uri.joinPath(extensionUri, 'dist')];
  if (hasFolder(document)) {
    roots.push(vscode.Uri.joinPath(document.uri, '..'));
  }
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    roots.push(folder.uri);
  }
  return roots;
}

/** Webview URI of the document's folder; undefined for untitled documents. Works for WSL and Remote too. */
function documentBaseUri(webview: vscode.Webview, document: vscode.TextDocument): string | undefined {
  if (!hasFolder(document)) return undefined;
  const folder = vscode.Uri.joinPath(document.uri, '..');
  const uri = webview.asWebviewUri(folder).toString();
  return uri.endsWith('/') ? uri : `${uri}/`;
}

class LiveSession {
  readonly uriKey: string;
  activeWs: ActiveSpanInfo | null = null;
  readonly #warnedRewrites = new Set<string>();
  /** The lines each rewrite left behind. A rewrite of one of them is the same one, going on with the typing. */
  readonly #rewrittenTexts = new Set<string>();
  /** Latest load result per picture path as written in the text. */
  readonly pictureStatus = new Map<string, { loaded: boolean; naturalWidth: number }>();

  /** When this panel last became active; 0 if it never was. */
  activatedAt = 0;

  readonly #sync: LiveSessionSync;
  #debounceTimer: ReturnType<typeof setTimeout> | undefined;
  #applyQueue: Promise<void> = Promise.resolve();
  /** What is left to do for the fixes of the menu last asked for, until the document changes. */
  #codeActions = new Map<string, PendingCodeAction>();
  #codeActionMenu: number | undefined;
  #revealWaiters: { id: number; done: () => void }[] = [];
  #revealSeq = 0;
  /** The newest reveal the webview has reported on; its waiters end once that report is published. */
  #revealedUpTo = 0;
  #readyWaiters: (() => void)[] = [];
  #tooLarge = false;
  #bypassSizeLimit = false;
  #reported: (ViewOffsets & { version: number; rev?: number }) | undefined;
  #offsets: ViewOffsets | undefined;
  readonly #diagnostics = new Map<vscode.Diagnostic, MovedRange>();
  #snapshot: LiveEditor | undefined;
  /** The snapshot the last events told about. */
  #announced: LiveEditor | undefined;

  constructor(
    readonly document: vscode.TextDocument,
    readonly panel: vscode.WebviewPanel,
    readonly deps: {
      getWritingSystems: (docUri: string) => Record<string, WritingSystemOverride>;
      getIgnoreDiagnosticSourcesInVernacular?: () => string[];
      getControls?: () => ControlsMode;
      getMaxRichEditorFileSizeKB?: () => number;
      getExternalDecorations?: (
        uriKey: string,
      ) => ReadonlyMap<string, readonly LiveDecorationRange[]> | undefined;
      pickerRegistry: PickerRegistry;
      customBlockRegistry: CustomBlockRegistry;
      onActiveWsUpdate: (session: LiveSession) => void;
      onVisibilityUpdate: () => void;
      onLiveEditorUpdate: () => void;
      onSelectionChange: (editor: LiveEditor) => void;
      onVisibleRangesChange: (editor: LiveEditor) => void;
      onOpenAsText: (uri: vscode.Uri) => void;
    },
  ) {
    this.uriKey = document.uri.toString();
    this.#sync = new LiveSessionSync('');
  }

  get ready(): boolean {
    return this.#sync.ready;
  }

  get disposed(): boolean {
    return this.#sync.disposed;
  }

  /** Positions of the last report, moved along with later edits; undefined before the first one. */
  get liveEditor(): LiveEditor | undefined {
    const offsets = this.#offsets;
    if (!offsets || this.disposed) return undefined;
    const visible = this.panel.visible ? offsets.visible : [];
    const cached = this.#snapshot;
    if (
      cached &&
      cached.documentVersion === this.document.version &&
      cached.viewColumn === this.panel.viewColumn &&
      cached.visibleRanges.length === visible.length
    ) {
      return cached;
    }
    const at = (offset: number) => this.document.positionAt(offset);
    this.#snapshot = Object.freeze({
      document: this.document,
      documentVersion: this.document.version,
      selection: new vscode.Selection(at(offsets.anchor), at(offsets.head)),
      visibleRanges: Object.freeze(visible.map((r) => new vscode.Range(at(r.from), at(r.to)))),
      viewColumn: this.panel.viewColumn,
    });
    return this.#snapshot;
  }

  /** Fires the selection and visible-range events for whatever differs from what was last told. */
  announce(): void {
    const next = this.liveEditor;
    this.deps.onLiveEditorUpdate();
    if (!next || !this.panel.visible) return;
    const last = this.#announced;
    this.#announced = next;
    if (!last || last.documentVersion !== next.documentVersion || !last.selection.isEqual(next.selection)) {
      this.deps.onSelectionChange(next);
    }
    if (!sameRanges(last?.visibleRanges ?? [], next.visibleRanges)) {
      this.deps.onVisibleRangesChange(next);
    }
  }

  moveWithEdits(changes: readonly vscode.TextDocumentContentChangeEvent[]): void {
    for (const at of this.#diagnostics.values()) {
      at.from = mapStart(at.from, changes);
      at.to = Math.max(at.from, mapOffset(at.to, changes));
    }
    if (!this.#offsets) return;
    const map = (offset: number) => mapOffset(offset, changes);
    this.#offsets = {
      anchor: map(this.#offsets.anchor),
      head: map(this.#offsets.head),
      visible: this.#offsets.visible.map((r) => ({ from: map(r.from), to: map(r.to) })),
    };
    this.#snapshot = undefined;
  }

  whenReady(timeoutMs: number): Promise<boolean> {
    if (this.ready) return Promise.resolve(!this.disposed);
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        resolve(this.ready && !this.disposed);
      };
      const timer = setTimeout(done, timeoutMs);
      this.#readyWaiters.push(done);
    });
  }

  #publishView(): void {
    const reported = this.#reported;
    if (!reported || this.disposed) return;
    const state =
      (reported.rev ?? 0) === this.#sync.rev
        ? this.#sync.viewVersionState(reported.version, this.document.getText())
        : 'stale';
    if (state === 'wait') return;
    this.#reported = undefined;
    if (state !== 'stale') {
      this.#offsets = { anchor: reported.anchor, head: reported.head, visible: reported.visible };
      this.#snapshot = undefined;
      this.announce();
    }
    this.#endRevealWaits(this.#revealedUpTo);
  }

  #checkTooLarge(text: string): { byteLength: number; limitBytes: number } | null {
    if (this.#bypassSizeLimit) return null;
    const limitBytes = fileSizeLimitBytes(this.deps.getMaxRichEditorFileSizeKB);
    if (limitBytes <= 0) return null;
    const byteLength = Buffer.byteLength(text, 'utf8');
    return byteLength > limitBytes ? { byteLength, limitBytes } : null;
  }

  #sendTooLarge(byteLength: number, limitBytes: number): void {
    this.#tooLarge = true;
    this.post({
      type: 'tooLarge',
      byteLength,
      limitBytes,
      fileName: documentFileName(this.document),
    });
  }

  #sendInit(text: string): void {
    this.#tooLarge = false;
    this.#sync.markReady(text);
    this.post({
      type: 'init',
      rev: this.#sync.rev,
      text,
      editable: isDocumentWritable(this.document),
      writingSystems: this.deps.getWritingSystems(this.uriKey),
      diagnostics: mapDiagnostics(this.document, this.#diagnostics),
      diagnosticsVersion: 0,
      customBlockLanguages: this.deps.customBlockRegistry.languages(),
      pickerKinds: this.deps.pickerRegistry.kinds(),
      ignoreDiagnosticSourcesInVernacular:
        this.deps.getIgnoreDiagnosticSourcesInVernacular?.() ?? ['cSpell'],
      controls: this.deps.getControls?.() ?? 'fewer',
    });
    this.replayExternalDecorations();
    this.deps.onVisibilityUpdate();
    for (const waiter of this.#readyWaiters.splice(0)) waiter();
  }

  post(msg: HostToWebview): void {
    if (this.disposed) return;
    void this.panel.webview.postMessage(msg);
  }

  async handleMessage(msg: WebviewToHost): Promise<void> {
    if (this.disposed || !msg || typeof msg !== 'object') return;
    if (
      this.#tooLarge &&
      msg.type !== 'ready' &&
      msg.type !== 'openAnyway' &&
      msg.type !== 'openAsText' &&
      msg.type !== 'error'
    ) {
      return;
    }

    switch (msg.type) {
      case 'ready': {
        const text = this.document.getText();
        const tooLarge = this.#checkTooLarge(text);
        if (tooLarge) {
          this.#sendTooLarge(tooLarge.byteLength, tooLarge.limitBytes);
          this.deps.onVisibilityUpdate();
          break;
        }
        this.#sendInit(text);
        break;
      }

      case 'openAnyway': {
        if (this.#tooLarge) {
          this.#bypassSizeLimit = true;
          this.#sendInit(this.document.getText());
        }
        break;
      }

      case 'change': {
        // Made on a text that has been replaced: applying it would undo or garble that. The outside edit wins.
        if ((msg.rev ?? 0) !== this.#sync.rev) {
          // A quick fix picked there may be what is dropped, so none of those listed may run its other half.
          this.#codeActions = new Map();
          break;
        }
        this.#sync.onWebviewChange(msg.text, msg.changes, msg.version);
        this.#scheduleApply();
        break;
      }

      case 'pickNotApplied': {
        notify('warning', `FWMD: ${msg.message}`);
        break;
      }

      case 'rewritten': {
        const goingOn = msg.before !== '' && this.#rewrittenTexts.delete(msg.before);
        const key = JSON.stringify([msg.block, msg.line, msg.before]);
        this.#rewrittenTexts.add(msg.after);
        if (!goingOn && !this.#warnedRewrites.has(key)) {
          this.#warnedRewrites.add(key);
          notify('warning', `FWMD: ${msg.message}`);
        }
        break;
      }

      case 'activeWs': {
        this.activeWs = msg.info;
        this.deps.onActiveWsUpdate(this);
        break;
      }

      case 'hoverRequest': {
        let hover: EditorHover | null = null;
        this.#sync.clearAllowedHoverCommands();
        try {
          const pos = this.document.positionAt(msg.offset);
          const hovers =
            (await vscode.commands.executeCommand<vscode.Hover[]>(
              'vscode.executeHoverProvider',
              this.document.uri,
              pos,
            )) ?? [];
          const extracted = extractHoverText(hovers, this.document);
          hover = extracted.hover;
          this.#sync.setAllowedHoverCommands(extracted.allowedCommands);
        } catch {
          hover = null;
          this.#sync.clearAllowedHoverCommands();
        }
        this.post({ type: 'hoverReply', id: msg.id, hover });
        break;
      }

      case 'hoverCommand': {
        const resolved = this.#sync.resolveHoverCommand(msg.uri);
        if (!resolved) break;
        try {
          await vscode.commands.executeCommand(resolved.commandId, ...resolved.args);
        } catch {
          // Ignore malformed or failing command invocations from hover links.
        }
        break;
      }

      case 'codeActionsRequest': {
        let actions: EditorCodeAction[] | null = null;
        // One menu asks once for each finding it covers.
        if (msg.menu !== this.#codeActionMenu) {
          this.#codeActionMenu = msg.menu;
          this.#codeActions = new Map();
        }
        try {
          // The providers read the document, so it must hold the text the offsets were measured on.
          await this.#applyPendingEdits();
          const range = new vscode.Range(
            this.document.positionAt(msg.from),
            this.document.positionAt(msg.to),
          );
          const raw =
            (await vscode.commands.executeCommand<(vscode.CodeAction | vscode.Command)[]>(
              'vscode.executeCodeActionProvider',
              this.document.uri,
              range,
              undefined,
              CODE_ACTION_RESOLVE_COUNT,
            )) ?? [];
          // A late reply for an earlier menu adds nothing to the one now shown.
          const pending = msg.menu === this.#codeActionMenu ? this.#codeActions : new Map();
          actions = extractCodeActions(raw, this.document, pending);
        } catch {
          actions = null;
        }
        this.post({ type: 'codeActionsReply', id: msg.id, actions });
        break;
      }

      case 'runCodeAction': {
        await this.#runCodeAction(msg.id);
        break;
      }

      case 'viewState': {
        this.#reported = msg;
        this.#revealedUpTo = Math.max(this.#revealedUpTo, msg.revealed ?? 0);
        if (msg.flush) await this.#applyPendingEdits();
        this.#publishView();
        break;
      }

      case 'pickerRequest': {
        let result: PickerResult | null = null;
        try {
          result = await this.deps.pickerRegistry.resolve(msg.request, { documentUri: this.uriKey });
        } catch (error) {
          notify('error', errorMessage(error));
        }
        this.post({ type: 'pickerReply', id: msg.id, result });
        break;
      }

      case 'customBlockRequest': {
        const rendered = await this.deps.customBlockRegistry.resolve({
          language: msg.language,
          info: msg.info,
          body: msg.body,
          editable: msg.editable,
          documentUri: this.uriKey,
        });
        this.post({ type: 'customBlockReply', id: msg.id, rendered });
        break;
      }

      case 'pictureStatus': {
        this.pictureStatus.set(msg.src, { loaded: msg.loaded, naturalWidth: msg.naturalWidth });
        break;
      }

      case 'openAsText': {
        this.deps.onOpenAsText(this.document.uri);
        break;
      }

      case 'openLink': {
        const safeHref = sanitizeExternalLinkHref(msg.href);
        if (!safeHref) break;
        try {
          await vscode.env.openExternal(vscode.Uri.parse(safeHref));
        } catch {
          // Ignore malformed URIs or hosts refusing to open an external scheme.
        }
        break;
      }

      case 'error': {
        // Non-destructive banner is already rendered inside the webview.
        break;
      }

      case 'flushDone': {
        this.#sync.completeFlushRequest(msg.id, msg.text, msg.rev ?? 0);
        break;
      }

      case 'versionSync': {
        this.#sync.syncWebviewVersion(msg.version, msg.remounted);
        this.sendDiagnostics();
        this.#publishView();
        break;
      }
    }
  }

  onDidChangeDocument(e: vscode.TextDocumentChangeEvent): void {
    if (e.document !== this.document || e.contentChanges.length === 0) return;
    this.#codeActions = new Map();
    if (this.#tooLarge) {
      const text = this.document.getText();
      const tooLarge = this.#checkTooLarge(text);
      if (tooLarge) {
        this.#sendTooLarge(tooLarge.byteLength, tooLarge.limitBytes);
      } else {
        this.#sendInit(text);
      }
      return;
    }
    const result = this.#sync.onHostDocumentChanged(
      this.document.getText(),
      isDocumentWritable(this.document),
    );
    if (result.cancelDebounce) {
      clearTimeout(this.#debounceTimer);
      this.#debounceTimer = undefined;
    }
    if (result.action) {
      this.post(result.action);
    }
  }

  sendWritingSystems(): void {
    if (!this.ready || this.disposed) return;
    this.post({
      type: 'setWritingSystems',
      writingSystems: this.deps.getWritingSystems(this.uriKey),
    });
  }

  sendPickerKinds(): void {
    if (!this.ready || this.disposed) return;
    this.post({ type: 'setPickerKinds', kinds: this.deps.pickerRegistry.kinds() });
  }

  sendCustomBlockLanguages(): void {
    if (!this.ready || this.disposed) return;
    this.post({
      type: 'setCustomBlockLanguages',
      languages: this.deps.customBlockRegistry.languages(),
    });
  }

  sendIgnoreDiagnosticSources(): void {
    if (!this.ready || this.disposed) return;
    this.post({
      type: 'setIgnoreDiagnosticSources',
      sources: this.deps.getIgnoreDiagnosticSourcesInVernacular?.() ?? ['cSpell'],
    });
  }

  sendControls(): void {
    if (!this.ready || this.disposed) return;
    this.post({
      type: 'setControls',
      controls: this.deps.getControls?.() ?? 'fewer',
    });
  }

  sendDiagnostics(): void {
    if (!this.ready || this.disposed) return;
    this.post({
      type: 'setDiagnostics',
      diagnostics: mapDiagnostics(this.document, this.#diagnostics),
      version: this.#sync.diagnosticsVersion,
    });
  }

  sendExternalDecorations(owner: string, ranges: readonly LiveDecorationRange[]): void {
    if (!this.ready || this.disposed) return;
    this.post({
      type: 'setDecorations',
      owner,
      decorations: projectDecorations(this.document, ranges),
    });
  }

  replayExternalDecorations(): void {
    if (!this.ready || this.disposed) return;
    const byOwner = this.deps.getExternalDecorations?.(this.uriKey);
    if (!byOwner) return;
    for (const [owner, ranges] of byOwner) {
      this.sendExternalDecorations(owner, ranges);
    }
  }

  /** The id the webview reports the reveal under; 0 when nothing was sent. */
  revealRange(from: number, to: number, preserveFocus = false, top?: number): number {
    if (!this.ready || this.disposed) return 0;
    this.panel.reveal(this.panel.viewColumn, preserveFocus);
    const id = ++this.#revealSeq;
    this.post({ type: 'revealRange', from, to, focus: !preserveFocus, id, ...(top === undefined ? {} : { top }) });
    return id;
  }

  async revealDocumentRange(range: vscode.Range, preserveFocus: boolean, top?: vscode.Position): Promise<boolean> {
    if (this.disposed || this.#tooLarge) return false;
    // A panel that was never shown only loads once it is.
    this.panel.reveal(this.panel.viewColumn, preserveFocus);
    if (!(await this.whenReady(REVEAL_READY_TIMEOUT_MS))) return false;
    await this.#applyPendingEdits();
    const valid = this.document.validateRange(range);
    const id = this.revealRange(
      this.document.offsetAt(valid.start),
      this.document.offsetAt(valid.end),
      preserveFocus,
      top && this.document.offsetAt(top),
    );
    if (id) await this.#waitForRevealReport(id);
    return true;
  }

  #waitForRevealReport(id: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, REVEAL_REPORT_TIMEOUT_MS);
      this.#revealWaiters.push({
        id,
        done: () => {
          clearTimeout(timer);
          resolve();
        },
      });
    });
  }

  #endRevealWaits(upTo: number): void {
    const ended = this.#revealWaiters.filter((w) => w.id <= upTo);
    this.#revealWaiters = this.#revealWaiters.filter((w) => w.id > upTo);
    for (const waiter of ended) waiter.done();
  }

  async #runCodeAction(id: string): Promise<void> {
    const action = this.#codeActions.get(id);
    if (!action) {
      notify('warning', 'FWMD: That quick fix is no longer available. Open the list again.');
      return;
    }
    const fail = (why: string) => notify('error', `${action.title}: ${why}`);
    try {
      // Typing during the apply is applied too, so only text that was thrown away means the edit is missing.
      const discards = this.#sync.discards;
      await this.#applyPendingEdits();
      if (this.#sync.discards !== discards) {
        fail('the edit did not reach the document.');
        return;
      }
      // VS Code says an edit holding nothing was not applied.
      if (action.edit && !(await vscode.workspace.applyEdit(action.edit)) && (action.edit.size > 0 || !action.hasText)) {
        fail('the edit could not be applied.');
        return;
      }
      if (action.command) {
        await vscode.commands.executeCommand(action.command.command, ...(action.command.arguments ?? []));
      }
    } catch (error) {
      fail(errorMessage(error));
    }
  }

  runCommand(command: LiveEditorCommand): void {
    if (!this.ready || this.disposed) return;
    this.post({ type: 'command', command });
  }

  async flush(requestFromWebview = true, timeoutMs = SAVE_FLUSH_TIMEOUT_MS): Promise<void> {
    clearTimeout(this.#debounceTimer);
    this.#debounceTimer = undefined;

    const work = async () => {
      if (this.#sync.shouldRequestFlush(requestFromWebview, this.panel.active)) {
        await this.#requestWebviewText(Math.min(400, timeoutMs));
      }
      await this.#applyPendingEdits();
    };

    await Promise.race([
      work(),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  }

  dispose(): void {
    if (this.disposed) return;
    clearTimeout(this.#debounceTimer);
    this.#debounceTimer = undefined;
    this.#endRevealWaits(this.#revealSeq);
    if (this.#sync.dispose()) {
      void this.#applyPendingEdits();
    }
  }

  #scheduleApply(): void {
    clearTimeout(this.#debounceTimer);
    this.#debounceTimer = setTimeout(() => {
      this.#debounceTimer = undefined;
      void this.#applyPendingEdits();
    }, DEBOUNCE_MS);
  }

  #requestWebviewText(timeoutMs: number): Promise<string | undefined> {
    if (!this.ready || this.disposed) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      let id = 0;
      const timer = setTimeout(() => {
        this.#sync.cancelFlushRequest(id);
        resolve(undefined);
      }, timeoutMs);
      const started = this.#sync.beginFlushRequest((text) => {
        clearTimeout(timer);
        resolve(text);
      });
      id = started.id;
      this.post({ type: 'flushRequest', id });
    });
  }

  /** Applies what the webview sent; calls queue, so only one apply is ever in flight. */
  #applyPendingEdits(): Promise<void> {
    this.#applyQueue = this.#applyQueue
      .then(() => this.#drainPendingEdits())
      .catch(() => undefined);
    return this.#applyQueue;
  }

  async #drainPendingEdits(): Promise<void> {
    while (this.#sync.hasPendingChanges) {
      const plan = this.#sync.beginApply(this.document.getText());
      if (plan.kind === 'noop') {
        continue;
      }

      const edit = new vscode.WorkspaceEdit();
      for (const c of plan.changes) {
        edit.replace(
          this.document.uri,
          new vscode.Range(this.document.positionAt(c.from), this.document.positionAt(c.to)),
          c.insert,
        );
      }

      let applied = false;
      try {
        applied = await vscode.workspace.applyEdit(edit);
      } catch {
        applied = false;
      }

      const settlement = this.#sync.finishApply(
        applied,
        this.document.getText(),
        isDocumentWritable(this.document),
      );
      if (settlement.action) {
        this.post(settlement.action);
      }
      if (!settlement.continueLoop) {
        break;
      }
    }
    this.#publishView();
  }
}

export interface FwmdLiveEditorDeps {
  extensionUri: vscode.Uri;
  getWritingSystems: (docUri: string) => Record<string, WritingSystemOverride>;
  getIgnoreDiagnosticSourcesInVernacular?: () => string[];
  getControls?: () => ControlsMode;
  getMaxRichEditorFileSizeKB?: () => number;
  pickerRegistry: PickerRegistry;
  customBlockRegistry: CustomBlockRegistry;
  statusBarItem: vscode.StatusBarItem;
  onOpenAsText: (uri: vscode.Uri) => Promise<void> | void;
}

export class FwmdCustomEditorProvider
  implements vscode.CustomTextEditorProvider, vscode.Disposable
{
  readonly #deps: FwmdLiveEditorDeps;
  readonly #sessions = new Map<string, LiveSession[]>();
  readonly #externalDecorations = new Map<string, Map<string, readonly LiveDecorationRange[]>>();
  readonly #activeWsChanged = new vscode.EventEmitter<ActiveSpanInfo | null>();
  readonly #visibleDocsChanged = new vscode.EventEmitter<readonly vscode.TextDocument[]>();
  readonly #subs: vscode.Disposable[] = [];
  readonly #textAllowed = new Map<string, number>();
  readonly #activeLiveChanged = new vscode.EventEmitter<LiveEditor | undefined>();
  readonly #visibleLiveChanged = new vscode.EventEmitter<readonly LiveEditor[]>();
  readonly #selectionChanged = new vscode.EventEmitter<LiveEditor>();
  readonly #visibleRangesChanged = new vscode.EventEmitter<LiveEditor>();
  #activations = 0;
  #activeLive: LiveSession | undefined;
  #visibleLive: LiveSession[] = [];

  #knownTextEditors = new Set<vscode.TextEditor>(vscode.window.visibleTextEditors);
  #currentActiveWs: ActiveSpanInfo | null = null;
  #visibleUrisKey = '';

  readonly onDidChangeActiveWritingSystem = this.#activeWsChanged.event;
  readonly onDidChangeVisibleLiveDocuments = this.#visibleDocsChanged.event;
  readonly onDidChangeActiveLiveEditor = this.#activeLiveChanged.event;
  readonly onDidChangeVisibleLiveEditors = this.#visibleLiveChanged.event;
  readonly onDidChangeLiveEditorSelection = this.#selectionChanged.event;
  readonly onDidChangeLiveEditorVisibleRanges = this.#visibleRangesChanged.event;

  constructor(deps: FwmdLiveEditorDeps) {
    this.#deps = deps;
    this.#subs.push(
      this.#activeWsChanged,
      this.#visibleDocsChanged,
      this.#activeLiveChanged,
      this.#visibleLiveChanged,
      this.#selectionChanged,
      this.#visibleRangesChanged,
      // Subscribed at activation, so positions have moved before a dependent extension hears of an edit.
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.contentChanges.length === 0) return;
        for (const session of this.#sessions.get(e.document.uri.toString()) ?? []) {
          session.moveWithEdits(e.contentChanges);
        }
      }),
      vscode.workspace.onDidCloseTextDocument((doc) => {
        this.#externalDecorations.delete(doc.uri.toString());
      }),
      vscode.languages.onDidChangeDiagnostics((e) => {
        for (const uri of e.uris) {
          const list = this.#sessions.get(uri.toString());
          if (!list) continue;
          for (const session of list) {
            session.sendDiagnostics();
          }
        }
      }),
      vscode.window.onDidChangeVisibleTextEditors((editors) => {
        const fresh = editors.filter((e) => !this.#knownTextEditors.has(e));
        this.#knownTextEditors = new Set(editors);
        for (const editor of fresh) {
          void this.#redirectProblemsReveal(editor);
        }
        this.#updateStatusBarAndActiveWs();
      }),
      deps.pickerRegistry.onDidChange(() => {
        for (const list of this.#sessions.values()) {
          for (const session of list) session.sendPickerKinds();
        }
      }),
      deps.customBlockRegistry.onDidChange(() => {
        this.refreshCustomBlockLanguages();
      }),
    );
  }

  resolveCustomTextEditor(
    document: vscode.TextDocument,
    panel: vscode.WebviewPanel,
  ): void {
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: localRootsFor(this.#deps.extensionUri, document),
    };

    const nonce = randomBytes(16).toString('base64');
    const scriptUri = panel.webview
      .asWebviewUri(vscode.Uri.joinPath(this.#deps.extensionUri, 'dist', 'webview.js'))
      .toString();
    const styleUri = panel.webview
      .asWebviewUri(vscode.Uri.joinPath(this.#deps.extensionUri, 'dist', 'webview.css'))
      .toString();

    panel.webview.html = buildWebviewHtml({
      cspSource: panel.webview.cspSource,
      scriptUri,
      styleUri,
      nonce,
      baseUri: documentBaseUri(panel.webview, document),
    });

    const session = new LiveSession(document, panel, {
      getWritingSystems: this.#deps.getWritingSystems,
      getIgnoreDiagnosticSourcesInVernacular: this.#deps.getIgnoreDiagnosticSourcesInVernacular,
      getControls: this.#deps.getControls,
      getMaxRichEditorFileSizeKB: this.#deps.getMaxRichEditorFileSizeKB,
      getExternalDecorations: (uriKey) => this.#externalDecorations.get(uriKey),
      pickerRegistry: this.#deps.pickerRegistry,
      customBlockRegistry: this.#deps.customBlockRegistry,
      onActiveWsUpdate: (s) => {
        if (s.panel.active) {
          this.#updateStatusBarAndActiveWs();
        }
      },
      onVisibilityUpdate: () => {
        this.#updateVisibleDocs();
        this.#updateStatusBarAndActiveWs();
      },
      onLiveEditorUpdate: () => this.#updateLiveEditors(),
      onSelectionChange: (editor) => this.#selectionChanged.fire(editor),
      onVisibleRangesChange: (editor) => this.#visibleRangesChanged.fire(editor),
      onOpenAsText: (uri) => {
        void this.#deps.onOpenAsText(uri);
      },
    });
    if (panel.active) session.activatedAt = ++this.#activations;

    const key = session.uriKey;
    this.#sessions.set(key, [...(this.#sessions.get(key) ?? []), session]);

    const subs: vscode.Disposable[] = [
      panel.webview.onDidReceiveMessage((msg: WebviewToHost) => {
        void session.handleMessage(msg);
      }),
      vscode.workspace.onDidChangeTextDocument((e) => {
        session.onDidChangeDocument(e);
      }),
      vscode.workspace.onWillSaveTextDocument((e) => {
        if (e.document === document) {
          e.waitUntil(session.flush(true, SAVE_FLUSH_TIMEOUT_MS));
        }
      }),
      panel.onDidChangeViewState((e) => {
        if (e.webviewPanel.active) {
          session.activatedAt = ++this.#activations;
          const list = this.#sessions.get(key) ?? [];
          this.#sessions.set(key, [...list.filter((s) => s !== session), session]);
        } else {
          void session.flush(false, SAVE_FLUSH_TIMEOUT_MS);
        }
        this.#updateVisibleDocs();
        this.#updateStatusBarAndActiveWs();
        session.announce();
      }),
    ];

    panel.onDidDispose(() => {
      session.dispose();
      for (const s of subs) s.dispose();
      const rest = (this.#sessions.get(key) ?? []).filter((s) => s !== session);
      if (rest.length > 0) this.#sessions.set(key, rest);
      else {
        this.#sessions.delete(key);
        const stillOpen =
          vscode.workspace.textDocuments?.some((d) => d.uri.toString() === key) ?? false;
        if (!stillOpen) this.#externalDecorations.delete(key);
      }
      this.#updateVisibleDocs();
      this.#updateStatusBarAndActiveWs();
      this.#updateLiveEditors();
    });

    this.#updateVisibleDocs();
    this.#updateStatusBarAndActiveWs();
  }

  getActiveLiveEditor(): LiveEditor | undefined {
    return this.#findActiveLive()?.liveEditor;
  }

  getVisibleLiveEditors(): readonly LiveEditor[] {
    return this.#allSessions()
      .filter((s) => s.panel.visible)
      .flatMap((s) => s.liveEditor ?? []);
  }

  async revealRange(uri: vscode.Uri, range: vscode.Range, options?: RevealRangeOptions): Promise<boolean> {
    const target = this.#currentSession(uri);
    return target ? target.revealDocumentRange(range, options?.preserveFocus ?? false) : false;
  }

  setDecorations(
    uri: vscode.Uri | string,
    owner: string,
    ranges: readonly LiveDecorationRange[],
  ): void {
    if (typeof owner !== 'string' || !owner) return;
    const uriKey = normalizeUriKey(uri);
    const list = Array.isArray(ranges) ? ranges : [];
    if (list.length === 0) {
      const byOwner = this.#externalDecorations.get(uriKey);
      if (byOwner) {
        byOwner.delete(owner);
        if (byOwner.size === 0) this.#externalDecorations.delete(uriKey);
      }
    } else {
      const isOpen =
        this.#sessions.has(uriKey) ||
        (vscode.workspace.textDocuments?.some((d) => d.uri.toString() === uriKey) ?? false);
      if (!isOpen) return;
      let byOwner = this.#externalDecorations.get(uriKey);
      if (!byOwner) {
        byOwner = new Map();
        this.#externalDecorations.set(uriKey, byOwner);
      }
      byOwner.set(owner, [...list]);
    }
    for (const session of this.#sessions.get(uriKey) ?? []) {
      session.sendExternalDecorations(owner, list);
    }
  }

  /** Opens the text editor with the live editor's caret, and what it showed if the caret was not in that. */
  async openTextEditor(uri: vscode.Uri): Promise<void> {
    const session = this.#currentSession(uri);
    await session?.flush(true);
    const from = session?.liveEditor;
    this.allowTextEditor(uri);
    await vscode.commands.executeCommand('vscode.openWith', uri, 'default');
    if (!session || !from) return;
    const editor = await vscode.window.showTextDocument(session.document);
    editor.selection = from.selection;
    const [shown] = from.visibleRanges;
    if (shown && !shown.contains(from.selection.active)) {
      editor.revealRange(shown, vscode.TextEditorRevealType.AtTop);
    } else {
      editor.revealRange(from.selection, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    }
  }

  /** Opens the live editor with the caret of the text editor in front, if that shows this document. */
  async openLiveEditor(uri: vscode.Uri): Promise<void> {
    const key = uri.toString();
    const text = vscode.window.activeTextEditor;
    const from = text?.document.uri.toString() === key ? text : undefined;
    // Read before the text editor goes away.
    const selection = from?.selection;
    const shown = from?.visibleRanges[0];
    await vscode.commands.executeCommand('vscode.openWith', uri, pickLiveViewType(uri));
    if (!from?.viewColumn || !selection) return;
    const untouched = selection.isEmpty && selection.active.line === 0 && selection.active.character === 0;
    // A caret nobody has placed says nothing; where the text was scrolled to does.
    if (untouched && !shown?.start.line) return;
    const session = await this.#waitForLiveSessionInColumn(key, from.viewColumn);
    const away = shown && !shown.contains(selection.active) ? shown.start : undefined;
    await session?.revealDocumentRange(
      untouched && away ? new vscode.Range(away, away) : selection,
      false,
      untouched ? undefined : away,
    );
  }

  /** The active panel of a document, else the most recently active one. */
  #currentSession(uri: vscode.Uri): LiveSession | undefined {
    const rank = (s: LiveSession) => (s.panel.active ? Infinity : s.activatedAt);
    let target: LiveSession | undefined;
    for (const session of this.#sessions.get(uri.toString()) ?? []) {
      if (!target || rank(session) >= rank(target)) target = session;
    }
    return target;
  }

  #allSessions(): LiveSession[] {
    return [...this.#sessions.values()].flat();
  }

  #findActiveLive(): LiveSession | undefined {
    // `panel.active` stays true while the sidebar or bottom panel has focus, like `activeTextEditor`.
    let active: LiveSession | undefined;
    for (const session of this.#allSessions()) {
      if (session.panel.active && (!active || session.activatedAt > active.activatedAt)) active = session;
    }
    return active;
  }

  #updateLiveEditors(): void {
    const visible = this.#allSessions().filter((s) => s.panel.visible && s.liveEditor);
    const before = this.#visibleLive;
    if (visible.length !== before.length || visible.some((s) => !before.includes(s))) {
      this.#visibleLive = visible;
      this.#visibleLiveChanged.fire(this.getVisibleLiveEditors());
    }
    const found = this.#findActiveLive();
    const active = found?.liveEditor ? found : undefined;
    if (active !== this.#activeLive) {
      this.#activeLive = active;
      this.#activeLiveChanged.fire(active?.liveEditor);
    }
  }

  getActiveWritingSystem(): ActiveSpanInfo | null {
    return this.#currentActiveWs;
  }

  /** Smoke test only: performs a gesture inside the visible live editor of a document. */
  testDrive(uri: vscode.Uri, step: TestDriveStep): void {
    this.#sessions.get(uri.toString())?.find((s) => s.panel.visible)?.post({ type: 'testDrive', step });
  }

  /** Picture load results the live editor for this document reported, keyed by the path in the text. */
  getPictureStatus(uri: vscode.Uri): Record<string, { loaded: boolean; naturalWidth: number }> {
    const out: Record<string, { loaded: boolean; naturalWidth: number }> = {};
    for (const session of this.#sessions.get(uri.toString()) ?? []) {
      for (const [src, status] of session.pictureStatus) out[src] = status;
    }
    return out;
  }

  getVisibleLiveDocuments(): readonly vscode.TextDocument[] {
    const docs: vscode.TextDocument[] = [];
    const seen = new Set<string>();
    for (const list of this.#sessions.values()) {
      for (const session of list) {
        if (session.panel.visible && !seen.has(session.uriKey)) {
          seen.add(session.uriKey);
          docs.push(session.document);
        }
      }
    }
    return docs;
  }

  refreshWritingSystems(): void {
    for (const list of this.#sessions.values()) {
      for (const session of list) {
        session.sendWritingSystems();
      }
    }
  }

  refreshCustomBlockLanguages(): void {
    for (const list of this.#sessions.values()) {
      for (const session of list) {
        session.sendCustomBlockLanguages();
      }
    }
  }

  refreshIgnoreDiagnosticSources(): void {
    for (const list of this.#sessions.values()) {
      for (const session of list) {
        session.sendIgnoreDiagnosticSources();
      }
    }
  }

  refreshControls(): void {
    for (const list of this.#sessions.values()) {
      for (const session of list) {
        session.sendControls();
      }
    }
  }

  allowTextEditor(uri: vscode.Uri): void {
    this.#textAllowed.set(uri.toString(), Date.now() + 5_000);
  }

  runCommand(command: LiveEditorCommand): boolean {
    const active = this.#findActiveSession();
    if (!active) return false;
    active.runCommand(command);
    return true;
  }

  dispose(): void {
    for (const list of this.#sessions.values()) {
      for (const session of list) {
        session.dispose();
      }
    }
    this.#sessions.clear();
    this.#externalDecorations.clear();
    for (const sub of this.#subs) {
      sub.dispose();
    }
  }

  #findActiveSession(): LiveSession | undefined {
    for (const list of this.#sessions.values()) {
      for (const session of list) {
        if (session.panel.active) return session;
      }
    }
    const activeInput = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    const uriKey =
      activeInput instanceof vscode.TabInputCustom
        ? getCustomTabUri(activeInput, [FWMD_LIVE_VIEW_TYPE, FWMD_LIVE_MARKDOWN_VIEW_TYPE])
        : undefined;
    if (uriKey) {
      return this.#sessions.get(uriKey)?.at(-1);
    }
    return undefined;
  }

  #updateVisibleDocs(): void {
    const docs = this.getVisibleLiveDocuments();
    const key = docs
      .map((d) => d.uri.toString())
      .sort()
      .join('\n');
    if (key === this.#visibleUrisKey) return;
    this.#visibleUrisKey = key;
    this.#visibleDocsChanged.fire(docs);
  }

  #updateStatusBarAndActiveWs(): void {
    let activeSession: LiveSession | undefined;
    for (const list of this.#sessions.values()) {
      for (const session of list) {
        if (session.panel.active) {
          activeSession = session;
          break;
        }
      }
      if (activeSession) break;
    }

    const nextWs = activeSession ? activeSession.activeWs : null;
    if (!sameActiveWs(this.#currentActiveWs, nextWs)) {
      this.#currentActiveWs = nextWs;
      this.#activeWsChanged.fire(nextWs);
    }

    const bar = this.#deps.statusBarItem;
    if (!activeSession) {
      bar.hide();
      return;
    }

    if (nextWs && (nextWs.lang || nextWs.via)) {
      const label = nextWs.name
        ? `${nextWs.name} (${nextWs.lang ?? (nextWs.via === 'v' ? 'v' : 'a')})`
        : (nextWs.lang ?? (nextWs.via === 'v' ? 'Vernacular' : 'Analysis'));
      const dirSuffix = nextWs.dir ? ` [${nextWs.dir.toUpperCase()}]` : '';
      bar.text = `$(globe) FWMD: ${label}${dirSuffix}`;
      const details = [
        nextWs.lang ? `Language: ${nextWs.lang}` : undefined,
        nextWs.via ? `Role: ${nextWs.via === 'v' ? 'Vernacular' : 'Analysis'}` : undefined,
        nextWs.dir ? `Direction: ${nextWs.dir.toUpperCase()}` : undefined,
        nextWs.font ? `Font: ${nextWs.font}` : undefined,
        nextWs.keyboard ? `Keyboard: ${nextWs.keyboard}` : undefined,
      ].filter((line): line is string => Boolean(line));
      bar.tooltip = details.join('\n');
    } else {
      bar.text = '$(book) FWMD';
      bar.tooltip = 'FieldWorks Markdown Live Editor — click to open as plain text';
    }
    bar.show();
  }

  async #redirectProblemsReveal(editor: vscode.TextEditor): Promise<void> {
    const key = editor.document.uri.toString();
    const copies = this.#sessions.get(key) ?? [];
    if (copies.length === 0) return;

    const liveTab = vscode.window.tabGroups.all
      .flatMap((g) => g.tabs)
      .find(
        (t) =>
          t.input instanceof vscode.TabInputCustom &&
          isFwmdCustomViewType(t.input.viewType) &&
          t.input.uri.toString() === key,
      );
    if (!liveTab) return;
    if ((this.#textAllowed.get(key) ?? 0) > Date.now()) return;

    const liveViewType =
      liveTab.input instanceof vscode.TabInputCustom
        ? liveTab.input.viewType
        : pickLiveViewType(editor.document.uri);

    const matched = await this.#waitForDiagnosticSelection(editor);
    if (!matched) return;
    if ((this.#textAllowed.get(key) ?? 0) > Date.now()) return;

    const currentCopies = this.#sessions.get(key) ?? [];
    const targetSession =
      currentCopies.find((s) => s.ready && s.panel.viewColumn === editor.viewColumn) ??
      currentCopies.filter((s) => s.ready).at(-1);
    if (!targetSession) return;

    const from = editor.document.offsetAt(editor.selection.start);
    const to = editor.document.offsetAt(editor.selection.end);

    const textTab = vscode.window.tabGroups.all
      .flatMap((g) => g.tabs)
      .find((t) => t.input instanceof vscode.TabInputText && t.input.uri.toString() === key);

    let revealedSession = targetSession;
    const liveColumn = targetSession.panel.viewColumn ?? liveTab.group.viewColumn;

    if (textTab && editor.document.isDirty) {
      let replaced = false;
      if (replacesDirtyTextTab(vscode.version)) {
        try {
          await vscode.window.showTextDocument(editor.document, {
            viewColumn: textTab.group.viewColumn,
            preserveFocus: false,
          });
          await vscode.commands.executeCommand('reopenActiveEditorWith', liveViewType);
          replaced = true;
        } catch {
          replaced = false;
        }
      }
      if (replaced) {
        revealedSession =
          (await this.#waitForLiveSessionInColumn(key, textTab.group.viewColumn)) ?? targetSession;
      } else {
        await vscode.commands.executeCommand('vscode.openWith', editor.document.uri, liveViewType, {
          viewColumn: liveColumn,
        });
      }
    } else {
      if (textTab) {
        await vscode.window.tabGroups.close(textTab);
      }
      await vscode.commands.executeCommand('vscode.openWith', editor.document.uri, liveViewType, {
        viewColumn: liveColumn,
      });
    }

    revealedSession.revealRange(from, to);
  }

  #waitForDiagnosticSelection(editor: vscode.TextEditor): Promise<boolean> {
    const check = () =>
      isDiagnosticRevealSelection(
        editor.selection,
        vscode.languages.getDiagnostics(editor.document.uri),
      );
    if (check()) return Promise.resolve(true);

    return new Promise<boolean>((resolve) => {
      const subs: vscode.Disposable[] = [];
      let settled = false;
      const done = (value: boolean) => {
        if (settled) return;
        settled = true;
        for (const d of subs) d.dispose();
        resolve(value);
      };
      const timer = setTimeout(() => done(false), 1_000);
      subs.push(
        { dispose: () => clearTimeout(timer) },
        vscode.window.onDidChangeTextEditorSelection((e) => {
          if (e.textEditor === editor) done(check());
        }),
        vscode.window.onDidChangeVisibleTextEditors((eds) => {
          if (!eds.includes(editor)) done(false);
        }),
      );
    });
  }

  async #waitForLiveSessionInColumn(
    key: string,
    column: vscode.ViewColumn,
  ): Promise<LiveSession | undefined> {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const found = (this.#sessions.get(key) ?? []).find(
        (s) => s.ready && s.panel.viewColumn === column,
      );
      if (found) return found;
      await new Promise((r) => setTimeout(r, 100));
    }
    return undefined;
  }
}
