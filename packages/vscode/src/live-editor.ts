import { randomBytes } from 'node:crypto';
import type {
  ActiveSpanInfo,
  EditorCodeAction,
  EditorDiagnostic,
  EditorHover,
  TextChange,
  WritingSystemOverride,
} from '@fwmd/editor';
import * as vscode from 'vscode';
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
import type { HostToWebview, LiveEditorCommand, WebviewToHost } from './webview-protocol.js';

export { FWMD_LIVE_MARKDOWN_VIEW_TYPE, FWMD_LIVE_VIEW_TYPE, isFwmdCustomViewType, pickLiveViewType };

const DEBOUNCE_MS = 250;
const SAVE_FLUSH_TIMEOUT_MS = 1_000;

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

function mapDiagnostics(document: vscode.TextDocument): EditorDiagnostic[] {
  return vscode.languages.getDiagnostics(document.uri).map((d) => ({
    code:
      d.code !== undefined
        ? String(typeof d.code === 'object' ? d.code.value : d.code)
        : undefined,
    severity: toEditorSeverity(d.severity),
    message: d.message,
    from: document.offsetAt(d.range.start),
    to: document.offsetAt(d.range.end),
    source: d.source,
  }));
}

function extractHoverText(
  hovers: readonly vscode.Hover[],
  document: vscode.TextDocument,
) {
  return extractHoverInfo(hovers, (pos) => document.offsetAt(pos as vscode.Position));
}

function extractCodeActions(
  actions: readonly (vscode.CodeAction | vscode.Command)[],
  document: vscode.TextDocument,
): EditorCodeAction[] {
  const out: EditorCodeAction[] = [];
  for (const item of actions) {
    if (!('edit' in item) || !item.edit) continue;
    const textEdits = item.edit.get(document.uri);
    if (!textEdits || textEdits.length === 0) continue;
    const edits: TextChange[] = textEdits.map((te) => ({
      from: document.offsetAt(te.range.start),
      to: document.offsetAt(te.range.end),
      insert: te.newText,
    }));
    out.push({
      title: item.title,
      ...(item.kind ? { kind: item.kind.value } : {}),
      edits,
    });
  }
  return out;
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
  /** Latest load result per picture path as written in the text. */
  readonly pictureStatus = new Map<string, { loaded: boolean; naturalWidth: number }>();

  readonly #sync: LiveSessionSync;
  #debounceTimer: ReturnType<typeof setTimeout> | undefined;
  #inFlightApply: Promise<void> | null = null;

  constructor(
    readonly document: vscode.TextDocument,
    readonly panel: vscode.WebviewPanel,
    readonly deps: {
      getWritingSystems: (docUri: string) => Record<string, WritingSystemOverride>;
      getIgnoreDiagnosticSourcesInVernacular?: () => string[];
      pickerRegistry: PickerRegistry;
      customBlockRegistry: CustomBlockRegistry;
      onActiveWsUpdate: (session: LiveSession) => void;
      onVisibilityUpdate: () => void;
      onOpenAsText: (uri: vscode.Uri) => void;
    },
  ) {
    this.uriKey = document.uri.toString();
    this.#sync = new LiveSessionSync(document.getText());
  }

  get ready(): boolean {
    return this.#sync.ready;
  }

  get disposed(): boolean {
    return this.#sync.disposed;
  }

  post(msg: HostToWebview): void {
    if (this.disposed) return;
    void this.panel.webview.postMessage(msg);
  }

  async handleMessage(msg: WebviewToHost): Promise<void> {
    if (this.disposed || !msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case 'ready': {
        const text = this.document.getText();
        this.#sync.markReady(text);
        this.post({
          type: 'init',
          text,
          editable: isDocumentWritable(this.document),
          writingSystems: this.deps.getWritingSystems(this.uriKey),
          diagnostics: mapDiagnostics(this.document),
          diagnosticsVersion: 0,
          customBlockLanguages: this.deps.customBlockRegistry.languages(),
          nativeSource: true,
          ignoreDiagnosticSourcesInVernacular:
            this.deps.getIgnoreDiagnosticSourcesInVernacular?.() ?? ['cSpell'],
        });
        this.deps.onVisibilityUpdate();
        break;
      }

      case 'change': {
        this.#sync.onWebviewChange(msg.text, msg.changes, msg.version);
        this.#scheduleApply();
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
        let actions: EditorCodeAction[] = [];
        try {
          const range = new vscode.Range(
            this.document.positionAt(msg.from),
            this.document.positionAt(msg.to),
          );
          const raw =
            (await vscode.commands.executeCommand<(vscode.CodeAction | vscode.Command)[]>(
              'vscode.executeCodeActionProvider',
              this.document.uri,
              range,
            )) ?? [];
          actions = extractCodeActions(raw, this.document);
        } catch {
          actions = [];
        }
        this.post({ type: 'codeActionsReply', id: msg.id, actions });
        break;
      }

      case 'pickerRequest': {
        const result = await this.deps.pickerRegistry.resolve(msg.request, {
          documentUri: this.uriKey,
        });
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
        await this.flush(true);
        this.deps.onOpenAsText(this.document.uri);
        break;
      }

      case 'error': {
        // Non-destructive banner is already rendered inside the webview.
        break;
      }

      case 'flushDone': {
        this.#sync.completeFlushRequest(msg.id, msg.text);
        break;
      }

      case 'versionSync': {
        this.#sync.syncWebviewVersion(msg.version);
        this.sendDiagnostics();
        break;
      }
    }
  }

  onDidChangeDocument(e: vscode.TextDocumentChangeEvent): void {
    if (e.document !== this.document || e.contentChanges.length === 0) return;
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

  sendDiagnostics(): void {
    if (!this.ready || this.disposed) return;
    this.post({
      type: 'setDiagnostics',
      diagnostics: mapDiagnostics(this.document),
      version: this.#sync.diagnosticsVersion,
    });
  }

  revealRange(from: number, to: number): void {
    if (!this.ready || this.disposed) return;
    this.panel.reveal(this.panel.viewColumn, false);
    this.post({ type: 'revealRange', from, to });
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
      if (this.#inFlightApply) {
        await this.#inFlightApply;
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

  async #applyPendingEdits(): Promise<void> {
    if (this.#sync.isApplying) {
      await this.#inFlightApply;
      if (!this.#sync.hasPendingChanges) {
        return;
      }
    }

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
      const applyPromise = (async () => {
        try {
          applied = await vscode.workspace.applyEdit(edit);
        } catch {
          applied = false;
        }
      })();
      this.#inFlightApply = applyPromise;
      await applyPromise;
      this.#inFlightApply = null;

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
  }
}

export interface FwmdLiveEditorDeps {
  extensionUri: vscode.Uri;
  getWritingSystems: (docUri: string) => Record<string, WritingSystemOverride>;
  getIgnoreDiagnosticSourcesInVernacular?: () => string[];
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
  readonly #activeWsChanged = new vscode.EventEmitter<ActiveSpanInfo | null>();
  readonly #visibleDocsChanged = new vscode.EventEmitter<readonly vscode.TextDocument[]>();
  readonly #subs: vscode.Disposable[] = [];
  readonly #textAllowed = new Map<string, number>();

  #knownTextEditors = new Set<vscode.TextEditor>(vscode.window.visibleTextEditors);
  #currentActiveWs: ActiveSpanInfo | null = null;
  #visibleUrisKey = '';

  readonly onDidChangeActiveWritingSystem = this.#activeWsChanged.event;
  readonly onDidChangeVisibleLiveDocuments = this.#visibleDocsChanged.event;

  constructor(deps: FwmdLiveEditorDeps) {
    this.#deps = deps;
    this.#subs.push(
      this.#activeWsChanged,
      this.#visibleDocsChanged,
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
      onOpenAsText: (uri) => {
        void this.#deps.onOpenAsText(uri);
      },
    });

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
          const list = this.#sessions.get(key) ?? [];
          this.#sessions.set(key, [...list.filter((s) => s !== session), session]);
        } else {
          void session.flush(false, SAVE_FLUSH_TIMEOUT_MS);
        }
        this.#updateVisibleDocs();
        this.#updateStatusBarAndActiveWs();
      }),
    ];

    panel.onDidDispose(() => {
      session.dispose();
      for (const s of subs) s.dispose();
      const rest = (this.#sessions.get(key) ?? []).filter((s) => s !== session);
      if (rest.length > 0) this.#sessions.set(key, rest);
      else this.#sessions.delete(key);
      this.#updateVisibleDocs();
      this.#updateStatusBarAndActiveWs();
    });

    this.#updateVisibleDocs();
    this.#updateStatusBarAndActiveWs();
  }

  getActiveWritingSystem(): ActiveSpanInfo | null {
    return this.#currentActiveWs;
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
