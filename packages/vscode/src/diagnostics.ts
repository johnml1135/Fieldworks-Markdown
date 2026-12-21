import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import * as vscode from 'vscode';
import { FwmdCheckClient } from './check-client.js';
import { MaxWaitDebouncer } from './debounce-max-wait.js';
import type { Diagnostic } from './check-protocol.js';
import { toDiagnosticRange, toSeverityCode } from './diagnostics-map.js';
import { hasFwmdMarker, stripBom } from './marker.js';

const QUIET_MS = 400;
const LARGE_QUIET_MS = 1_500;
const LARGE_LINE_THRESHOLD = 5_000;
/** While edits keep arriving, check at least this often (measured from the first unchecked edit). */
const MAX_WAIT_MS = 10_000;

interface DocumentState {
  document: vscode.TextDocument;
  debouncer: MaxWaitDebouncer;
  abort: AbortController | undefined;
}

export function toVsCodeDiagnostic(
  f: Diagnostic,
  document: vscode.TextDocument,
): vscode.Diagnostic {
  const r = toDiagnosticRange(
    f,
    (line) => document.lineAt(line).text.length,
    document.lineCount,
  );
  const range = new vscode.Range(r.startLine, r.startChar, r.endLine, r.endChar);
  const d = new vscode.Diagnostic(range, f.message, toSeverityCode(f.severity));
  d.code = f.code;
  d.source = 'fwmd';
  return d;
}

/**
 * Publishes off-thread `fwmd.*` diagnostics for open Markdown documents declaring `fwmd: 1`.
 * Clears diagnostics immediately when `fwmd: 1` is removed or a document is closed.
 */
export class FwmdDiagnostics implements vscode.Disposable {
  readonly #collection = vscode.languages.createDiagnosticCollection('fwmd');
  readonly #client: FwmdCheckClient;
  readonly #states = new Map<string, DocumentState>();
  readonly #subs: vscode.Disposable[] = [];
  #warnedFailure = false;

  constructor(extensionPath: string) {
    this.#client = new FwmdCheckClient(
      () => new Worker(join(extensionPath, 'dist', 'check-worker.cjs')),
    );
    this.#subs.push(
      this.#collection,
      vscode.workspace.onDidOpenTextDocument((doc) => this.#onDocument(doc, 0)),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.contentChanges.length > 0) this.#onDocument(e.document);
      }),
      vscode.workspace.onDidCloseTextDocument((doc) => this.#clear(doc)),
    );

    for (const doc of vscode.workspace.textDocuments) {
      this.#onDocument(doc, 0);
    }
  }

  #onDocument(document: vscode.TextDocument, delayMs?: number): void {
    if (document.languageId !== 'markdown') {
      this.#clear(document);
      return;
    }

    const text = document.getText();
    if (!hasFwmdMarker(text)) {
      this.#clear(document);
      return;
    }

    const key = document.uri.toString();
    let state = this.#states.get(key);
    if (!state) {
      const created: DocumentState = {
        document,
        debouncer: new MaxWaitDebouncer(() => void this.#run(created), MAX_WAIT_MS),
        abort: undefined,
      };
      state = created;
      this.#states.set(key, state);
    } else {
      state.document = document;
    }

    state.abort?.abort();
    const wait =
      delayMs ?? (document.lineCount > LARGE_LINE_THRESHOLD ? LARGE_QUIET_MS : QUIET_MS);
    state.debouncer.schedule(wait);
  }

  async #run(state: DocumentState): Promise<void> {
    const doc = state.document;
    const key = doc.uri.toString();
    const version = doc.version;
    const text = doc.getText();
    if (!hasFwmdMarker(text)) {
      this.#clear(doc);
      return;
    }

    const abort = new AbortController();
    state.abort = abort;
    let diagnostics: Diagnostic[] | undefined;
    try {
      diagnostics = await this.#client.check(stripBom(text), abort.signal, key);
    } catch (err) {
      this.#notifyFailure(err instanceof Error ? err.message : String(err));
      return;
    }

    const failure = this.#client.failures.at(-1);
    if (!diagnostics && failure !== undefined) {
      this.#notifyFailure(failure);
    }

    if (!diagnostics || abort.signal.aborted || doc.version !== version) return;
    if (this.#states.get(key) !== state) return;

    this.#collection.set(
      doc.uri,
      diagnostics.map((d) => toVsCodeDiagnostic(d, doc)),
    );
  }

  #notifyFailure(message: string): void {
    if (this.#warnedFailure) return;
    this.#warnedFailure = true;
    void vscode.window.showWarningMessage(`FWMD checker failed: ${message}`);
  }

  #clear(document: vscode.TextDocument): void {
    const key = document.uri.toString();
    const state = this.#states.get(key);
    if (state) {
      state.debouncer.cancel();
      state.abort?.abort();
      this.#states.delete(key);
    }
    this.#client.release(key);
    this.#collection.delete(document.uri);
  }

  dispose(): void {
    for (const state of this.#states.values()) {
      state.debouncer.cancel();
      state.abort?.abort();
    }
    this.#states.clear();
    this.#client.dispose();
    for (const sub of this.#subs) {
      sub.dispose();
    }
  }
}
