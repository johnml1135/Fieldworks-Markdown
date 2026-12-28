import {
  describeRewrite,
  CUSTOM_BLOCK_HTML_POLICY,
  createFwmdEditor,
  isMacPlatform,
  isShortcut,
  renderSanitizedHtml,
  type ControlsMode,
  type CustomBlockContext,
  type CustomBlockInstance,
  type EditorCodeAction,
  type EditorDiagnostic,
  type EditorHover,
  type ExternalDecoration,
  type FwmdEditor,
  type PickerKind,
  type PickerResult,
  type WritingSystemOverride,
} from '@fwmd/editor';
import { hasFwmdMarker } from '../marker.js';
import { resolveImageSrc } from './image-base.js';
import type {
  CustomBlockRenderResult,
  HostToWebview,
  WebviewToHost,
} from '../webview-protocol.js';
import { hasMatchingCodeBlockFence } from './custom-block-match.js';
import { testDrive } from './test-drive.js';

const VIEW_STATE_THROTTLE_MS = 50;
/** How long a reveal waits for the frame to get the keyboard; VS Code asks for it just before the reveal. */
const REVEAL_FOCUS_WAIT_MS = 500;

function formatByteSize(bytes: number): string {
  const mb = 1024 * 1024;
  if (bytes >= mb) {
    return `${Number((bytes / mb).toFixed(1))} MB`;
  }
  if (bytes >= 1024) {
    return `${Number((bytes / 1024).toFixed(1))} KB`;
  }
  return `${bytes} bytes`;
}

function describeTooLarge(byteLength: number, limitBytes: number): string {
  const sizeLabel = formatByteSize(byteLength);
  const limitLabel = formatByteSize(limitBytes);
  const actual = sizeLabel === limitLabel ? `just over ${limitLabel}` : sizeLabel;
  return `This file is ${actual}, which is above the ${limitLabel} limit for the Rich Text Editor. Large files are faster to edit as plain text.`;
}

export interface WebviewClientHost {
  postMessage(message: WebviewToHost): void;
  onMessage(handler: (message: HostToWebview) => void): () => void;
  createEditor?: typeof createFwmdEditor;
  renderSanitizedHtml?: typeof renderSanitizedHtml;
  requestTimeoutMs?: number;
  pickerTimeoutMs?: number;
}

export interface WebviewClientHandle {
  dispose(): void;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  timer: ReturnType<typeof setTimeout> | undefined;
  fallback: unknown;
}

/**
 * Mounts the FWMD webview client protocol handler, status/error banners,
 * custom-block host bridge, and editor lifecycle inside `root`.
 */
export function mountWebviewClient(
  root: HTMLElement,
  host: WebviewClientHost,
): WebviewClientHandle {
  const doc = root.ownerDocument;
  const createEditor = host.createEditor ?? createFwmdEditor;
  const renderHtml = host.renderSanitizedHtml ?? renderSanitizedHtml;
  const defaultTimeoutMs = host.requestTimeoutMs ?? 10_000;
  // No time limit unless the host asks for one: a large grammar can take long to load, and no pick is lost.
  const pickerTimeoutMs = host.pickerTimeoutMs ?? Infinity;

  const bannerSlot = doc.createElement('div');
  const tooLargeSlot = doc.createElement('div');
  const editorSlot = doc.createElement('div');
  // Lets other extensions contribute to `webview/context`; VS Code's own cut, copy and paste stay.
  editorSlot.setAttribute(
    'data-vscode-context',
    JSON.stringify({ webviewSection: 'fwmdEditor', preventDefaultContextMenuItems: false }),
  );
  root.appendChild(bannerSlot);
  root.appendChild(tooLargeSlot);
  root.appendChild(editorSlot);

  const imageBase =
    doc.head?.querySelector('meta[name="fwmd-image-base"]')?.getAttribute('content') || null;
  let disposed = false;
  let editor: FwmdEditor | null = null;
  let infoBannerDismissed = false;
  let hasActiveError = false;
  let customBlockLanguages = new Set<string>();
  let lastWritingSystems: Record<string, WritingSystemOverride> = {};
  let lastEditable = true;
  let lastPickerKinds: PickerKind[] | undefined;
  let lastDiagnostics: EditorDiagnostic[] = [];
  let lastIgnoreDiagnosticSources: string[] = ['cSpell'];
  let lastControls: ControlsMode = 'fewer';
  const lastDecorationsByOwner = new Map<string, ExternalDecoration[]>();
  let localEditorVersion = 0;
  /** The host's number for the text the editor holds. */
  let hostRev = 0;
  let nextRequestId = 1;
  // Fixes asked for in one go are for one menu.
  let codeActionMenu = 0;
  let askingCodeActions = false;

  const pendingRequests = new Map<number, PendingRequest>();
  let viewStateTimer: ReturnType<typeof setTimeout> | null = null;

  function postViewState(flags: { flush?: boolean; revealed?: number } = {}): void {
    if (viewStateTimer !== null) clearTimeout(viewStateTimer);
    viewStateTimer = null;
    if (disposed) return;
    const state = editor?.getViewState?.();
    if (!state) return;
    host.postMessage({ type: 'viewState', version: localEditorVersion, rev: hostRev, ...state, ...flags });
  }

  // Throttled: the first move starts the clock and the report reads where things stand when it ends.
  function scheduleViewState(): void {
    if (viewStateTimer === null) viewStateTimer = setTimeout(() => postViewState(), VIEW_STATE_THROTTLE_MS);
  }

  function onContextMenu(event: Event): void {
    const e = event as MouseEvent;
    const target = e.target as Element | null;
    // In a cell, caption or textarea the browser has already put the caret under the pointer.
    if (!target?.closest?.('[data-fwmd-gloss], [data-fwmd-front-matter], .fwmd-caption, textarea')) {
      editor?.setCaretAtPoint?.(e.clientX, e.clientY);
    }
    postViewState({ flush: true });
  }

  /**
   * VS Code gives the keyboard to the frame when it activates the editor, not to the text in it. A frame in
   * the background has no focus, and a field or button that has the keyboard keeps it.
   */
  function focusText(): void {
    const active = doc.activeElement;
    if (!disposed && doc.hasFocus?.() && (!active || active === doc.body)) editor?.focus();
  }
  /** A reveal that wanted the keyboard before the frame had it: done again, and only then reported. */
  let pendingReveal: { id: number | undefined; again: () => void; timer: ReturnType<typeof setTimeout> } | null = null;

  function finishReveal(gotFocus = false): void {
    if (!pendingReveal) return;
    const { id, again, timer } = pendingReveal;
    clearTimeout(timer);
    pendingReveal = null;
    if (gotFocus) again();
    // At once, not throttled: the host's revealRange waits for this.
    postViewState({ revealed: id });
  }

  // After the click or key that gave the frame the focus has placed it.
  const onWindowFocus = () =>
    setTimeout(() => {
      if (pendingReveal) finishReveal(doc.hasFocus());
      else focusText();
    });
  doc.defaultView?.addEventListener('focus', onWindowFocus);

  const viewEvents = ['selectionchange', 'focusin', 'keyup', 'mouseup'] as const;
  for (const name of viewEvents) doc.addEventListener(name, scheduleViewState);
  doc.addEventListener('scroll', scheduleViewState, true);
  doc.defaultView?.addEventListener('resize', scheduleViewState);
  editorSlot.addEventListener('contextmenu', onContextMenu);

  function sendRequest<T>(
    buildMessage: (id: number) => WebviewToHost,
    timeoutMs: number,
    fallback: T,
  ): Promise<T> {
    if (disposed) {
      return Promise.resolve(fallback);
    }
    const id = nextRequestId++;
    return new Promise<T>((resolve) => {
      const timer = Number.isFinite(timeoutMs)
        ? setTimeout(() => {
            pendingRequests.delete(id);
            resolve(fallback);
          }, timeoutMs)
        : undefined;
      pendingRequests.set(id, {
        resolve: (value) => resolve(value as T),
        timer,
        fallback,
      });
      host.postMessage(buildMessage(id));
    });
  }

  function settleRequest(id: number, value: unknown): void {
    const entry = pendingRequests.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    pendingRequests.delete(id);
    entry.resolve(value);
  }

  function clearBanners(): void {
    bannerSlot.textContent = '';
  }

  function clearTooLarge(): void {
    tooLargeSlot.textContent = '';
  }

  function showTooLarge(msg: Extract<HostToWebview, { type: 'tooLarge' }>): void {
    editor?.destroy();
    editor = null;
    hasActiveError = false;
    clearBanners();
    clearTooLarge();

    const card = doc.createElement('section');
    card.className = 'fwmd-too-large';
    card.setAttribute('role', 'region');
    card.setAttribute('aria-labelledby', 'fwmd-too-large-title');

    const title = doc.createElement('h2');
    title.className = 'fwmd-too-large-title';
    title.id = 'fwmd-too-large-title';
    title.textContent = `Large file: ${msg.fileName}`;

    const body = doc.createElement('p');
    body.className = 'fwmd-too-large-text';
    body.textContent = describeTooLarge(msg.byteLength, msg.limitBytes);

    const hint = doc.createElement('p');
    hint.className = 'fwmd-too-large-hint';
    hint.textContent =
      'You can change this limit in settings with fwmd.maxRichEditorFileSizeKB (set to 0 to disable it).';

    const actions = doc.createElement('div');
    actions.className = 'fwmd-too-large-actions';

    const openTextBtn = doc.createElement('button');
    openTextBtn.type = 'button';
    openTextBtn.className = 'fwmd-host-banner-btn';
    openTextBtn.textContent = 'Open as Plain Text';
    openTextBtn.addEventListener('click', () => {
      host.postMessage({ type: 'openAsText' });
    });

    const openAnywayBtn = doc.createElement('button');
    openAnywayBtn.type = 'button';
    openAnywayBtn.className = 'fwmd-host-banner-btn is-secondary';
    openAnywayBtn.textContent = 'Open in Rich Text Editor Anyway';
    openAnywayBtn.addEventListener('click', () => {
      openAnywayBtn.disabled = true;
      host.postMessage({ type: 'openAnyway' });
    });

    actions.appendChild(openTextBtn);
    actions.appendChild(openAnywayBtn);
    card.appendChild(title);
    card.appendChild(body);
    card.appendChild(hint);
    card.appendChild(actions);
    tooLargeSlot.appendChild(card);

    if (doc.hasFocus?.()) {
      openTextBtn.focus();
    }
  }

  function showBanner(opts: {
    text: string;
    isInfo: boolean;
    dismissible?: boolean;
  }): void {
    clearBanners();
    const banner = doc.createElement('div');
    banner.className = opts.isInfo ? 'fwmd-host-banner is-info' : 'fwmd-host-banner';
    banner.setAttribute('role', opts.isInfo ? 'status' : 'alert');

    const msgEl = doc.createElement('span');
    msgEl.className = 'fwmd-host-banner-text';
    msgEl.textContent = opts.text;

    const actionsEl = doc.createElement('div');
    actionsEl.className = 'fwmd-host-banner-actions';

    const openTextBtn = doc.createElement('button');
    openTextBtn.type = 'button';
    openTextBtn.className = 'fwmd-host-banner-btn';
    openTextBtn.textContent = 'Open as Plain Text';
    openTextBtn.addEventListener('click', () => {
      host.postMessage({ type: 'openAsText' });
    });
    actionsEl.appendChild(openTextBtn);

    if (opts.dismissible) {
      const dismissBtn = doc.createElement('button');
      dismissBtn.type = 'button';
      dismissBtn.className = 'fwmd-host-banner-btn is-secondary';
      dismissBtn.textContent = 'Dismiss';
      dismissBtn.addEventListener('click', () => {
        infoBannerDismissed = true;
        clearBanners();
      });
      actionsEl.appendChild(dismissBtn);
    }

    banner.appendChild(msgEl);
    banner.appendChild(actionsEl);
    bannerSlot.appendChild(banner);
  }

  function updateNonFwmdNotice(text: string): void {
    if (hasActiveError) return;
    if (hasFwmdMarker(text)) {
      infoBannerDismissed = false;
      clearBanners();
      return;
    }
    if (!infoBannerDismissed && text.trim().length > 0) {
      showBanner({
        text: 'This file does not declare `fwmd: 1` front matter. You can still edit visually or switch to plain text.',
        isInfo: true,
        dismissible: true,
      });
    } else if (text.trim().length === 0) {
      clearBanners();
    }
  }

  function renderFallbackCodeBlock(target: HTMLElement, body: string): void {
    target.textContent = '';
    const pre = doc.createElement('pre');
    const code = doc.createElement('code');
    code.textContent = body;
    pre.appendChild(code);
    target.appendChild(pre);
  }

  function createHostCustomBlock(ctx: CustomBlockContext): CustomBlockInstance | null {
    const key = ctx.language.trim().toLowerCase();
    if (!key || !customBlockLanguages.has(key)) {
      return null;
    }

    const dom = doc.createElement('div');
    dom.className = 'fwmd-custom-block-host';
    renderFallbackCodeBlock(dom, ctx.body);

    let destroyed = false;
    let seq = 0;

    const refresh = (body: string, editable: boolean) => {
      const mySeq = ++seq;
      void sendRequest<CustomBlockRenderResult | null>(
        (id) => ({
          type: 'customBlockRequest',
          id,
          language: ctx.language,
          info: ctx.info,
          body,
          editable,
        }),
        defaultTimeoutMs,
        null,
      ).then((rendered) => {
        if (destroyed || disposed || mySeq !== seq) return;
        if (!rendered) {
          renderFallbackCodeBlock(dom, body);
          return;
        }
        if (rendered.text !== undefined) {
          dom.textContent = rendered.text;
        } else if (rendered.html !== undefined) {
          renderHtml(dom, rendered.html, CUSTOM_BLOCK_HTML_POLICY);
        } else {
          renderFallbackCodeBlock(dom, body);
        }
      });
    };

    refresh(ctx.body, ctx.editable);

    return {
      dom,
      update(body: string, editable?: boolean) {
        refresh(body, editable ?? ctx.editable);
      },
      destroy() {
        destroyed = true;
        seq++;
      },
    };
  }

  function mountEditor(msg: Extract<HostToWebview, { type: 'init' }>): void {
    editor?.destroy();
    editor = null;
    clearTooLarge();
    hasActiveError = false;
    localEditorVersion = 0;
    lastWritingSystems = msg.writingSystems;
    lastEditable = msg.editable;
    lastDiagnostics = msg.diagnostics;
    lastPickerKinds = msg.pickerKinds;
    lastIgnoreDiagnosticSources = msg.ignoreDiagnosticSourcesInVernacular ?? ['cSpell'];
    lastControls = msg.controls ?? 'fewer';
    customBlockLanguages = new Set(
      (msg.customBlockLanguages ?? []).map((lang) => lang.trim().toLowerCase()).filter(Boolean),
    );
    updateNonFwmdNotice(msg.text);

    editor = createEditor(editorSlot, msg.text, {
      resolveImageSrc: (src) => resolveImageSrc(src, imageBase),
      onImageLoad: (info) => host.postMessage({ type: 'pictureStatus', ...info }),
      writingSystems: msg.writingSystems,
      editable: msg.editable,
      controls: lastControls,
      pickerKinds: lastPickerKinds,
      ignoreDiagnosticSourcesInVernacular: lastIgnoreDiagnosticSources,
      onOpenLink: (href) => host.postMessage({ type: 'openLink', href }),
      onRequestNativeSource: () => host.postMessage({ type: 'openAsText' }),
      onChange(event) {
        hasActiveError = false;
        localEditorVersion = event.version;
        updateNonFwmdNotice(event.text);
        host.postMessage({
          type: 'change',
          text: event.text,
          changes: event.changes,
          version: event.version,
          rev: hostRev,
        });
      },
      onViewStateChange: scheduleViewState,
      onRewrite(block) {
        const { type, line, before, after } = block;
        host.postMessage({ type: 'rewritten', block: type, line, before, after, message: describeRewrite(block) });
      },
      runCodeAction(id) {
        host.postMessage({ type: 'runCodeAction', id });
      },
      onActiveWritingSystemChange(info) {
        host.postMessage({ type: 'activeWs', info });
      },
      getHover(offset) {
        return sendRequest<EditorHover | null>(
          (id) => ({ type: 'hoverRequest', id, offset }),
          defaultTimeoutMs,
          null,
        );
      },
      onHoverCommand(uri) {
        host.postMessage({ type: 'hoverCommand', uri });
      },
      async getCodeActions(from, to) {
        if (!askingCodeActions) {
          askingCodeActions = true;
          codeActionMenu++;
          queueMicrotask(() => (askingCodeActions = false));
        }
        const menu = codeActionMenu;
        const actions = await sendRequest<EditorCodeAction[] | null>(
          (id) => ({ type: 'codeActionsRequest', id, menu, from, to }),
          defaultTimeoutMs,
          null,
        );
        if (!actions) throw new Error('no code actions came back');
        return actions;
      },
      openPicker(request) {
        return sendRequest<PickerResult | null>(
          (id) => ({ type: 'pickerRequest', id, request }),
          pickerTimeoutMs,
          null,
        );
      },
      onPickNotApplied(message) {
        host.postMessage({ type: 'pickNotApplied', message });
      },
      renderCustomBlock: createHostCustomBlock,
      onError(error) {
        hasActiveError = true;
        showBanner({
          text: error.message,
          isInfo: false,
          dismissible: false,
        });
        host.postMessage({
          type: 'error',
          reason: error.reason,
          message: error.message,
          line: error.line,
        });
      },
    });

    if (Array.isArray(msg.diagnostics) && msg.diagnostics.length > 0) {
      editor.setDiagnostics(msg.diagnostics, msg.diagnosticsVersion);
    }
    for (const [owner, decorations] of lastDecorationsByOwner) {
      editor.setDecorations?.(owner, decorations);
    }
    host.postMessage({ type: 'activeWs', info: editor.getActiveWritingSystem() });
    focusText();
    scheduleViewState();
  }

  function handleMessage(msg: HostToWebview): void {
    if (disposed || !msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case 'tooLarge':
        showTooLarge(msg);
        break;
      case 'init':
        hostRev = msg.rev ?? 0;
        mountEditor(msg);
        break;
      case 'setText': {
        hostRev = msg.rev ?? hostRev;
        const prevText = editor?.getText();
        hasActiveError = false;
        clearBanners();
        if (msg.editable !== undefined) {
          lastEditable = msg.editable;
          editor?.setEditable(msg.editable);
        }
        if (msg.text !== prevText) {
          lastDiagnostics = [];
        }
        editor?.setText(msg.text);
        if (editor && msg.text !== prevText && !hasActiveError) {
          localEditorVersion++;
        }
        updateNonFwmdNotice(msg.text);
        host.postMessage({ type: 'versionSync', version: localEditorVersion });
        scheduleViewState();
        break;
      }
      case 'setEditable':
        lastEditable = msg.editable;
        editor?.setEditable(msg.editable);
        break;
      case 'setControls':
        lastControls = msg.controls;
        editor?.setControls?.(msg.controls);
        break;
      case 'setPickerKinds':
        lastPickerKinds = msg.kinds;
        editor?.setPickerKinds?.(msg.kinds);
        break;
      case 'setWritingSystems':
        lastWritingSystems = msg.writingSystems;
        editor?.setWritingSystems(msg.writingSystems);
        if (editor) {
          host.postMessage({ type: 'activeWs', info: editor.getActiveWritingSystem() });
        }
        break;
      case 'setIgnoreDiagnosticSources':
        lastIgnoreDiagnosticSources = msg.sources;
        editor?.setIgnoreDiagnosticSourcesInVernacular?.(msg.sources);
        break;
      case 'setDiagnostics':
        if (msg.version >= localEditorVersion) {
          lastDiagnostics = msg.diagnostics;
        }
        editor?.setDiagnostics(msg.diagnostics, msg.version);
        break;
      case 'setDecorations': {
        if (typeof msg.owner !== 'string' || !msg.owner) break;
        const decorations = Array.isArray(msg.decorations) ? msg.decorations : [];
        if (decorations.length === 0) {
          lastDecorationsByOwner.delete(msg.owner);
        } else {
          lastDecorationsByOwner.set(msg.owner, decorations);
        }
        editor?.setDecorations?.(msg.owner, decorations);
        break;
      }
      case 'testDrive':
        void testDrive(editorSlot, msg.step).catch((error) =>
          host.postMessage({ type: 'error', reason: 'testDrive', message: String(error) }),
        );
        break;
      case 'revealRange': {
        const focus = msg.focus !== false;
        const reveal = () => {
          editor?.revealRange(msg.from, msg.to, { focus });
          if (msg.top !== undefined) editor?.scrollToSource?.(msg.top);
        };
        if (pendingReveal) clearTimeout(pendingReveal.timer);
        reveal();
        pendingReveal = { id: msg.id, again: reveal, timer: setTimeout(() => finishReveal(), REVEAL_FOCUS_WAIT_MS) };
        if (!focus || doc.hasFocus()) finishReveal();
        break;
      }
      case 'command':
        if (!editor) break;
        if (msg.command === 'toggleVernacular') {
          editor.toggleWritingSystem({ via: 'v' });
        } else if (msg.command === 'toggleAnalysis') {
          editor.toggleWritingSystem({ via: 'a' });
        } else if (msg.command === 'exitSpan') {
          editor.exitWritingSystem();
        } else if (msg.command === 'insertGloss') {
          editor.insertGlossExample();
        }
        break;
      case 'setCustomBlockLanguages': {
        const nextLanguages = new Set(
          msg.languages.map((lang) => lang.trim().toLowerCase()).filter(Boolean),
        );
        const changed = new Set<string>();
        for (const lang of nextLanguages) {
          if (!customBlockLanguages.has(lang)) changed.add(lang);
        }
        for (const lang of customBlockLanguages) {
          if (!nextLanguages.has(lang)) changed.add(lang);
        }
        customBlockLanguages = nextLanguages;
        if (
          changed.size > 0 &&
          editor &&
          !hasActiveError &&
          hasMatchingCodeBlockFence(editor.getText(), changed)
        ) {
          mountEditor({
            type: 'init',
            text: editor.getText(),
            editable: lastEditable,
            writingSystems: lastWritingSystems,
            diagnostics: lastDiagnostics,
            diagnosticsVersion: 0,
            customBlockLanguages: [...customBlockLanguages],
            pickerKinds: lastPickerKinds,
            ignoreDiagnosticSourcesInVernacular: lastIgnoreDiagnosticSources,
            controls: lastControls,
          });
          host.postMessage({ type: 'versionSync', version: 0, remounted: true });
        }
        break;
      }
      case 'hoverReply':
        settleRequest(msg.id, msg.hover);
        break;
      case 'codeActionsReply':
        settleRequest(msg.id, msg.actions);
        break;
      case 'pickerReply':
        settleRequest(msg.id, msg.result);
        break;
      case 'customBlockReply':
        settleRequest(msg.id, msg.rendered);
        break;
      case 'flushRequest':
        // The host may be about to open the text editor where the caret is now.
        postViewState();
        host.postMessage({
          type: 'flushDone',
          id: msg.id,
          text: editor?.getText() ?? '',
          rev: hostRev,
        });
        break;
    }
  }

  // VS Code runs its own binding for every key that reaches the window, also one the editor has used: Ctrl+B
  // made the text bold and toggled the side bar. So a used key with Ctrl, Cmd or Alt stops at the document;
  // Escape, Enter, Tab and the F keys alone go on. `defaultPrevented` says used, except where the editor marks
  // the key `fwmdUnused`. Two more stop: undo and redo, which belong to the editor's history, and Ctrl+Shift+V,
  // which is left to the browser to paste as plain text. macOS has no such paste of its own.
  // A shortcut of the editor that nothing used in a text field, or in a code block, does nothing at all.
  const onKey = (e: KeyboardEvent & { fwmdUnused?: boolean }) => {
    const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
    const history = mod && (/^[yz]$/i.test(e.key) || e.keyCode === 89 || e.keyCode === 90);
    const plainPaste = mod && e.shiftKey && !isMacPlatform() && (e.key.toLowerCase() === 'v' || e.keyCode === 86);
    const used = e.defaultPrevented && !e.fwmdUnused && (e.ctrlKey || e.metaKey || e.altKey);
    const target = e.target as HTMLElement;
    const field = target.isContentEditable || target.matches('input, textarea');
    // In the main text only a key marked unused: Ctrl+] outside a list is still VS Code's.
    const unused = e.fwmdUnused || (!e.defaultPrevented && !target.matches('.fwmd-pm'));
    const idle = field && unused && !history && isShortcut(e);
    if (idle) e.preventDefault();
    if (used || history || plainPaste || idle) e.stopPropagation();
    if (!history || e.defaultPrevented || field) return;
    // Pressed on a button or on the page: give the key to the editor.
    editor?.focus();
    const focused = doc.activeElement as HTMLElement | null;
    if (focused?.isContentEditable) focused.dispatchEvent(new KeyboardEvent('keydown', e));
  };
  doc.addEventListener('keydown', onKey);

  const unsubscribe = host.onMessage(handleMessage);
  host.postMessage({ type: 'ready' });

  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      doc.removeEventListener('keydown', onKey);
      if (viewStateTimer !== null) clearTimeout(viewStateTimer);
      if (pendingReveal) clearTimeout(pendingReveal.timer);
      for (const name of viewEvents) doc.removeEventListener(name, scheduleViewState);
      doc.removeEventListener('scroll', scheduleViewState, true);
      doc.defaultView?.removeEventListener('resize', scheduleViewState);
      doc.defaultView?.removeEventListener('focus', onWindowFocus);
      editorSlot.removeEventListener('contextmenu', onContextMenu);
      for (const entry of pendingRequests.values()) {
        clearTimeout(entry.timer);
        entry.resolve(entry.fallback);
      }
      pendingRequests.clear();
      lastDecorationsByOwner.clear();
      editor?.destroy();
      editor = null;
      clearBanners();
      clearTooLarge();
      bannerSlot.remove?.();
      tooLargeSlot.remove?.();
      editorSlot.remove?.();
    },
  };
}
