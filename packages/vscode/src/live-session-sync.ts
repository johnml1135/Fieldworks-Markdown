import type { TextChange } from '@fwmd/editor';

export interface QueuedStep {
  readonly prevText: string;
  readonly changes: readonly TextChange[];
  readonly nextText: string;
  readonly version: number;
}

export type HostSyncAction = {
  readonly type: 'setText';
  readonly text: string;
  readonly editable: boolean;
};

export type ApplyPlan =
  | { readonly kind: 'noop' }
  | { readonly kind: 'apply'; readonly changes: readonly TextChange[] };

export interface ApplySettlement {
  readonly action: HostSyncAction | null;
  readonly continueLoop: boolean;
}

export interface HostChangeResult {
  readonly action: HostSyncAction | null;
  readonly cancelDebounce: boolean;
}

export interface ResolvedHoverCommand {
  readonly commandId: string;
  readonly args: unknown[];
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * Computes a single surrogate-safe UTF-16 minimal replacement between `prevText` and `nextText`.
 */
export function computeMinimalTextChange(prevText: string, nextText: string): TextChange | null {
  if (prevText === nextText) return null;
  let start = 0;
  const minLen = Math.min(prevText.length, nextText.length);
  while (start < minLen && prevText.charCodeAt(start) === nextText.charCodeAt(start)) {
    start++;
  }
  if (start > 0 && isLowSurrogate(prevText.charCodeAt(start))) {
    start--;
  }

  let prevEnd = prevText.length;
  let nextEnd = nextText.length;
  while (
    prevEnd > start &&
    nextEnd > start &&
    prevText.charCodeAt(prevEnd - 1) === nextText.charCodeAt(nextEnd - 1)
  ) {
    prevEnd--;
    nextEnd--;
  }
  if (prevEnd < prevText.length && isHighSurrogate(prevText.charCodeAt(prevEnd - 1))) {
    prevEnd++;
    nextEnd++;
  }

  return {
    from: start,
    to: prevEnd,
    insert: nextText.slice(start, nextEnd),
  };
}

function parseCommandUri(uri: string): ResolvedHoverCommand | null {
  if (!/^command:/i.test(uri)) return null;
  const rest = uri.slice('command:'.length);
  const hashIdx = rest.indexOf('#');
  const withoutFragment = hashIdx === -1 ? rest : rest.slice(0, hashIdx);
  const qIdx = withoutFragment.indexOf('?');
  const rawPath = qIdx === -1 ? withoutFragment : withoutFragment.slice(0, qIdx);
  const rawQuery = qIdx === -1 ? '' : withoutFragment.slice(qIdx + 1);

  const normalizedPath = rawPath.startsWith('//')
    ? rawPath.replace(/^\/\/[^/]*\/?/, '')
    : rawPath.replace(/^\/+/, '');
  let commandId = normalizedPath;
  try {
    commandId = decodeURIComponent(normalizedPath);
  } catch {
    // Keep raw command id if percent-decoding fails.
  }
  if (!commandId) return null;

  if (!rawQuery) {
    return { commandId, args: [] };
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(rawQuery);
  } catch {
    try {
      decoded = JSON.parse(decodeURIComponent(rawQuery));
    } catch {
      return null;
    }
  }
  const args = Array.isArray(decoded) ? decoded : [decoded];
  return { commandId, args };
}

/**
 * Pure, VS Code-agnostic synchronization state machine for a live editor session.
 * Owns queued edit batching, echo suppression, in-flight apply reconciliation,
 * flush-epoch coordination, diagnostics version pinning, and hover command validation.
 */
export class LiveSessionSync {
  #ready = false;
  #disposed = false;
  #lastAppliedText: string;
  #latestWebviewText: string;
  #queuedSteps: QueuedStep[] = [];
  #editorVersion = 0;
  #latestWebviewVersion = 0;
  #appliedWebviewVersion = 0;

  #applyingEdit = false;
  #inFlightTargetText: string | undefined;
  #inFlightTargetVersion = 0;
  #externalChangeDuringApply = false;
  #discards = 0;
  /** `setText` messages the webview has not yet answered with its version. */
  #unansweredSetTexts = 0;

  #flushEpoch = 0;
  #nextFlushId = 1;
  readonly #flushWaiters = new Map<
    number,
    { epoch: number; resolve: (text: string | undefined) => void }
  >();

  #allowedHoverCommands = new Set<string>();

  constructor(initialText: string) {
    this.#lastAppliedText = initialText;
    this.#latestWebviewText = initialText;
  }

  get ready(): boolean {
    return this.#ready;
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  get isApplying(): boolean {
    return this.#applyingEdit;
  }

  get hasPendingChanges(): boolean {
    return this.#queuedSteps.length > 0 || this.#latestWebviewText !== this.#lastAppliedText;
  }

  get flushEpoch(): number {
    return this.#flushEpoch;
  }

  get diagnosticsVersion(): number {
    const hasPendingLocal = this.#latestWebviewVersion > this.#appliedWebviewVersion;
    return hasPendingLocal ? this.#appliedWebviewVersion : this.#editorVersion;
  }

  /**
   * Whether offsets measured on webview text `version` fit the document now: `wait` until that text has been
   * applied, `stale` once the document has moved past it.
   */
  viewVersionState(version: number, documentText: string): 'current' | 'wait' | 'stale' {
    if (version < this.#appliedWebviewVersion) return 'stale';
    const pending = this.#applyingEdit || this.#queuedSteps.length > 0 || version > this.#appliedWebviewVersion;
    return !pending && documentText === this.#lastAppliedText ? 'current' : 'wait';
  }

  /** How many times webview text that the document never got was thrown away. */
  get discards(): number {
    return this.#discards;
  }

  /** The newest text the webview sent. */
  get webviewText(): string {
    return this.#latestWebviewText;
  }

  markReady(currentDocText: string): void {
    this.#ready = true;
    this.#bumpFlushEpoch();
    this.#lastAppliedText = currentDocText;
    this.#latestWebviewText = currentDocText;
    this.#queuedSteps.length = 0;
    this.#editorVersion = 0;
    this.#latestWebviewVersion = 0;
    this.#appliedWebviewVersion = 0;
    this.#unansweredSetTexts = 0;
  }

  dispose(): boolean {
    if (this.#disposed) return false;
    this.#clearFlushWaiters();
    this.#allowedHoverCommands.clear();
    const shouldFlush = this.hasPendingChanges;
    this.#disposed = true;
    return shouldFlush;
  }

  onWebviewChange(text: string, changes: readonly TextChange[], version: number): void {
    const prevText = this.#queuedSteps.at(-1)?.nextText ?? this.#lastAppliedText;
    this.#latestWebviewText = text;
    this.#latestWebviewVersion = version;
    this.#editorVersion = Math.max(this.#editorVersion, version);
    this.#queuedSteps.push({
      prevText,
      changes,
      nextText: text,
      version,
    });
  }

  /** `remounted` marks a count the webview restarted on its own, not one answering a `setText`. */
  syncWebviewVersion(version: number, remounted = false): number {
    if (!remounted && this.#unansweredSetTexts > 0) this.#unansweredSetTexts--;
    // A webview still behind a later setText must not wind the count back.
    if (this.#unansweredSetTexts > 0) return this.diagnosticsVersion;
    this.#editorVersion = version;
    if (this.#queuedSteps.length === 0 && this.#latestWebviewText === this.#lastAppliedText) {
      this.#latestWebviewVersion = version;
      this.#appliedWebviewVersion = version;
    }
    return this.diagnosticsVersion;
  }

  onHostDocumentChanged(nextText: string, editable: boolean): HostChangeResult {
    this.#bumpFlushEpoch();

    if (this.#applyingEdit) {
      if (!this.#externalChangeDuringApply && nextText === this.#inFlightTargetText) {
        this.#lastAppliedText = nextText;
        return { action: null, cancelDebounce: false };
      }
      // Track external host changes arriving during an in-flight applyEdit so finishApply
      // does not clobber the external state and emits setText once the apply settles.
      this.#externalChangeDuringApply = true;
      if (nextText !== this.#latestWebviewText) this.#discards++;
      this.#queuedSteps.length = 0;
      this.#lastAppliedText = nextText;
      this.#latestWebviewText = nextText;
      this.#editorVersion++;
      this.#latestWebviewVersion = this.#editorVersion;
      this.#appliedWebviewVersion = this.#editorVersion;
      return { action: null, cancelDebounce: true };
    }

    if (nextText === this.#lastAppliedText) {
      return { action: null, cancelDebounce: false };
    }

    if (this.hasPendingChanges && nextText !== this.#latestWebviewText) this.#discards++;
    this.#queuedSteps.length = 0;
    this.#lastAppliedText = nextText;
    this.#latestWebviewText = nextText;
    this.#editorVersion++;
    this.#latestWebviewVersion = this.#editorVersion;
    this.#appliedWebviewVersion = this.#editorVersion;

    return {
      action: this.#setTextAction(nextText, editable),
      cancelDebounce: true,
    };
  }

  beginApply(currentDocText: string): ApplyPlan {
    if (this.#applyingEdit) {
      throw new Error('Cannot beginApply while an apply is already in flight');
    }

    const steps = this.#queuedSteps.splice(0, this.#queuedSteps.length);
    const targetText = steps.at(-1)?.nextText ?? this.#latestWebviewText;
    const targetVersion = steps.at(-1)?.version ?? this.#latestWebviewVersion;

    if (targetText === currentDocText) {
      this.#lastAppliedText = targetText;
      this.#appliedWebviewVersion = targetVersion;
      return { kind: 'noop' };
    }

    let changes: readonly TextChange[];
    if (steps.length === 1 && steps[0].prevText === currentDocText && steps[0].changes.length > 0) {
      changes = steps[0].changes;
    } else {
      const diff = computeMinimalTextChange(currentDocText, targetText);
      if (!diff) {
        this.#lastAppliedText = currentDocText;
        this.#appliedWebviewVersion = targetVersion;
        return { kind: 'noop' };
      }
      changes = [diff];
    }

    this.#applyingEdit = true;
    this.#inFlightTargetText = targetText;
    this.#inFlightTargetVersion = targetVersion;
    this.#externalChangeDuringApply = false;
    return { kind: 'apply', changes };
  }

  finishApply(applied: boolean, settledDocText: string, editable: boolean): ApplySettlement {
    if (!this.#applyingEdit) {
      throw new Error('Cannot finishApply when no apply is in flight');
    }

    const targetText = this.#inFlightTargetText;
    const targetVersion = this.#inFlightTargetVersion;
    const externalChanged = this.#externalChangeDuringApply;

    this.#applyingEdit = false;
    this.#inFlightTargetText = undefined;
    this.#inFlightTargetVersion = 0;
    this.#externalChangeDuringApply = false;

    if (externalChanged) {
      return this.#reconcileToHost(settledDocText, editable);
    }

    if (applied) {
      if (settledDocText !== targetText) {
        return this.#reconcileToHost(settledDocText, editable);
      }
      this.#lastAppliedText = settledDocText;
      this.#appliedWebviewVersion = targetVersion;
      return { action: null, continueLoop: true };
    }

    return this.#reconcileToHost(settledDocText, editable);
  }

  shouldRequestFlush(requestFromWebview: boolean, panelActive: boolean): boolean {
    return (
      requestFromWebview &&
      this.#ready &&
      !this.#disposed &&
      (panelActive || this.hasPendingChanges)
    );
  }

  beginFlushRequest(resolve: (text: string | undefined) => void): { id: number; epoch: number } {
    const id = this.#nextFlushId++;
    const epoch = this.#flushEpoch;
    this.#flushWaiters.set(id, { epoch, resolve });
    return { id, epoch };
  }

  completeFlushRequest(id: number, text: string): boolean {
    const waiter = this.#flushWaiters.get(id);
    if (!waiter) return false;
    this.#flushWaiters.delete(id);
    if (waiter.epoch !== this.#flushEpoch) {
      waiter.resolve(undefined);
      return false;
    }
    if (text !== this.#latestWebviewText) {
      this.#latestWebviewText = text;
    }
    waiter.resolve(text);
    return true;
  }

  cancelFlushRequest(id: number): void {
    this.#flushWaiters.delete(id);
  }

  setAllowedHoverCommands(uris: Iterable<string>): void {
    this.#allowedHoverCommands = new Set(uris);
  }

  clearAllowedHoverCommands(): void {
    this.#allowedHoverCommands.clear();
  }

  resolveHoverCommand(uri: string): ResolvedHoverCommand | null {
    if (!this.#allowedHoverCommands.has(uri)) {
      return null;
    }
    return parseCommandUri(uri);
  }

  #reconcileToHost(settledDocText: string, editable: boolean): ApplySettlement {
    this.#queuedSteps.length = 0;
    const discarded = settledDocText !== this.#latestWebviewText;
    if (discarded) this.#discards++;
    // Either way the webview's count moves on, and reports measured on its old text are stale.
    if (discarded || settledDocText !== this.#lastAppliedText) {
      this.#lastAppliedText = settledDocText;
      this.#editorVersion++;
    }
    this.#latestWebviewText = settledDocText;
    this.#latestWebviewVersion = this.#editorVersion;
    this.#appliedWebviewVersion = this.#editorVersion;
    return {
      action: this.#setTextAction(settledDocText, editable),
      continueLoop: false,
    };
  }

  #setTextAction(text: string, editable: boolean): HostSyncAction | null {
    if (!this.#ready || this.#disposed) return null;
    this.#unansweredSetTexts++;
    return { type: 'setText', text, editable };
  }

  #bumpFlushEpoch(): void {
    this.#flushEpoch++;
    this.#clearFlushWaiters();
  }

  #clearFlushWaiters(): void {
    for (const waiter of this.#flushWaiters.values()) {
      waiter.resolve(undefined);
    }
    this.#flushWaiters.clear();
  }
}
