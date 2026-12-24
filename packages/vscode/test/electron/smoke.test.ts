import * as assert from 'node:assert';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { FwmdApi, LiveEditor } from '../../src/api.js';

const workspaceRoot = path.resolve(__dirname, '../../test/workspace');

async function waitFor<T>(fn: () => T | undefined | Promise<T | undefined>, timeoutMs = 15_000): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out after ${timeoutMs}ms`);
}

/**
 * Puts the caret after `needle` in the Rich editor and waits until the host reports it there. The drive command only
 * posts a message to the webview, so keys sent before that would be lost.
 */
async function driveCaretAfter(api: FwmdApi, doc: vscode.TextDocument, needle: string): Promise<void> {
  await vscode.commands.executeCommand('fwmd._drive', doc.uri, { caretAfter: needle });
  const at = doc.positionAt(doc.getText().indexOf(needle) + needle.length);
  await waitFor(() => api.getActiveLiveEditor()?.selection.active.isEqual(at));
}

suite('FWMD VS Code Electron smoke', () => {
  suiteTeardown(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  test('activates on .fw.md, keeps languageId markdown, and exports FwmdApi', async () => {
    const uri = vscode.Uri.file(path.join(workspaceRoot, 'sample.fw.md'));
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc);

    assert.strictEqual(doc.languageId, 'markdown');

    const ext = vscode.extensions.getExtension<FwmdApi>('johnml1135.fwmd');
    assert.ok(ext, 'extension johnml1135.fwmd should be installed');
    const api = ext.isActive ? ext.exports : await ext.activate();
    assert.strictEqual(api.apiVersion, 1);
    assert.strictEqual(typeof api.extendMarkdownIt, 'function');
    assert.strictEqual(typeof api.registerWritingSystems, 'function');
    assert.strictEqual(typeof api.registerPicker, 'function');
    assert.strictEqual(typeof api.registerCustomBlockRenderer, 'function');
    assert.strictEqual(typeof api.getVisibleLiveDocuments, 'function');
    assert.strictEqual(api.hasFwmdMarker(doc.getText()), true);

    const plainDoc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(workspaceRoot, 'plain.md')));
    assert.strictEqual(api.hasFwmdMarker(plainDoc.getText()), false);
  });

  test('built-in markdown preview renders FWMD dual fonts and leaves plain markdown untouched', async () => {
    const sampleDoc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(workspaceRoot, 'sample.fw.md')));
    const html = await vscode.commands.executeCommand<string>('markdown.api.render', sampleDoc.getText());
    assert.ok(typeof html === 'string');
    assert.match(html, /lang="seh"/);
    assert.match(html, /lang="ar"[^>]*dir="rtl"/);
    assert.match(html, /<table class="gloss">/);

    const plainDoc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(workspaceRoot, 'plain.md')));
    const plainHtml = await vscode.commands.executeCommand<string>('markdown.api.render', plainDoc.getText());
    assert.ok(typeof plainHtml === 'string');
    assert.doesNotMatch(plainHtml, /class="text"/);
  });

  test('off-thread worker emits fwmd.* diagnostics for invalid FWMD', async () => {
    const uri = vscode.Uri.file(path.join(workspaceRoot, 'bad.fw.md'));
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc);

    const found = await waitFor(() => {
      const diags = vscode.languages.getDiagnostics(uri);
      return diags.find((d) => String(d.code) === 'fwmd.lang.invalid-tag');
    });
    assert.ok(found, 'expected fwmd.lang.invalid-tag diagnostic');
    assert.strictEqual(found.severity, vscode.DiagnosticSeverity.Error);
  });

  test('opens sample.fw.md in fwmd.liveEditor custom editor and tracks visibility', async () => {
    const uri = vscode.Uri.file(path.join(workspaceRoot, 'sample.fw.md'));
    const ext = vscode.extensions.getExtension<FwmdApi>('johnml1135.fwmd');
    assert.ok(ext);
    const api = await ext.activate();

    await vscode.commands.executeCommand('vscode.openWith', uri, 'fwmd.liveEditor');

    const activeCustom = await waitFor(() => {
      for (const group of vscode.window.tabGroups.all) {
        for (const tab of group.tabs) {
          if (tab.input instanceof vscode.TabInputCustom && tab.input.viewType === 'fwmd.liveEditor') {
            return tab.input;
          }
        }
      }
      return undefined;
    });
    assert.strictEqual(activeCustom.uri.fsPath, uri.fsPath);

    const visible = await waitFor(() =>
      api.getVisibleLiveDocuments().find((d) => d.uri.fsPath === uri.fsPath),
    );
    assert.ok(visible, 'expected sample.fw.md in getVisibleLiveDocuments()');

    // Companion API registrations dispose cleanly
    const d1 = api.registerWritingSystems({ getWritingSystems: () => ({ seh: { font: 'Gentium Plus' } }) });
    const d2 = api.registerPicker('gloss', async () => null);
    const d3 = api.registerCustomBlockRenderer('motif-query', () => ({ text: 'ok' }));
    d1.dispose();
    d2.dispose();
    d3.dispose();
  });

  test('draws a relative picture in the live editor and refuses one outside the local resource roots', async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const uri = vscode.Uri.file(path.join(workspaceRoot, 'pictures.fw.md'));
    await vscode.commands.executeCommand('vscode.openWith', uri, 'fwmd.liveEditor');

    type Status = Record<string, { loaded: boolean; naturalWidth: number }>;
    const status = await waitFor(async () => {
      const s = await vscode.commands.executeCommand<Status>('fwmd._pictureStatus', uri);
      return s && s['pictures/hut.png'] && s['../../../../docs/images/editor-rich-light.png'] ? s : undefined;
    });
    assert.strictEqual(status['pictures/hut.png'].loaded, true);
    assert.ok(status['pictures/hut.png'].naturalWidth > 0, 'relative picture should load');
    assert.strictEqual(
      status['../../../../docs/images/editor-rich-light.png'].loaded,
      false,
      'a picture outside localResourceRoots must not load',
    );
  });

  test('auto-opens *.fw.md in Rich Text Editor, leaves plain *.md in text editor, and opens plain *.md via fwmd.openLive', async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');

    const fwMdUri = vscode.Uri.file(path.join(workspaceRoot, 'sample.fw.md'));
    await vscode.commands.executeCommand('vscode.open', fwMdUri);
    const fwMdTab = await waitFor(() => {
      for (const group of vscode.window.tabGroups.all) {
        for (const tab of group.tabs) {
          if (
            tab.input instanceof vscode.TabInputCustom &&
            tab.input.viewType === 'fwmd.liveEditor' &&
            tab.input.uri.fsPath === fwMdUri.fsPath
          ) {
            return tab.input;
          }
        }
      }
      return undefined;
    });
    assert.strictEqual(fwMdTab.uri.fsPath, fwMdUri.fsPath);

    await vscode.commands.executeCommand('workbench.action.closeAllEditors');

    const plainUri = vscode.Uri.file(path.join(workspaceRoot, 'plain.md'));
    await vscode.commands.executeCommand('vscode.open', plainUri);
    const plainTextTab = await waitFor(() => {
      for (const group of vscode.window.tabGroups.all) {
        for (const tab of group.tabs) {
          if (tab.input instanceof vscode.TabInputText && tab.input.uri.fsPath === plainUri.fsPath) {
            return tab.input;
          }
        }
      }
      return undefined;
    });
    assert.strictEqual(plainTextTab.uri.fsPath, plainUri.fsPath);

    await vscode.commands.executeCommand('fwmd.openLive', plainUri);
    const plainLiveTab = await waitFor(() => {
      for (const group of vscode.window.tabGroups.all) {
        for (const tab of group.tabs) {
          if (
            tab.input instanceof vscode.TabInputCustom &&
            (tab.input.viewType === 'fwmd.liveEditor' ||
              tab.input.viewType === 'fwmd.liveEditorMarkdown') &&
            tab.input.uri.fsPath === plainUri.fsPath
          ) {
            return tab.input;
          }
        }
      }
      return undefined;
    });
    assert.strictEqual(plainLiveTab.uri.fsPath, plainUri.fsPath);
  });

  test('the Source button opens the file in the text editor, and the live editor opens it again', async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const api = await vscode.extensions.getExtension<FwmdApi>('johnml1135.fwmd')!.activate();
    const uri = vscode.Uri.file(path.join(workspaceRoot, 'sample.fw.md'));
    await vscode.commands.executeCommand('vscode.openWith', uri, 'fwmd.liveEditor');
    await waitFor(() => api.getActiveLiveEditor());

    // The webview may not be listening yet, so the button is pressed until the text editor shows.
    await waitFor(async () => {
      await vscode.commands.executeCommand('fwmd._drive', uri, { sourceButton: true });
      return vscode.window.activeTextEditor?.document.uri.fsPath === uri.fsPath;
    });
    await vscode.commands.executeCommand('fwmd.openLive', uri);
    await waitFor(() => api.getActiveLiveEditor()?.document.uri.fsPath === uri.fsPath);
  });

  test('switching between the text editor and the live editor keeps the place in a long file', async function () {
    this.timeout(60_000);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const api = await vscode.extensions.getExtension<FwmdApi>('johnml1135.fwmd')!.activate();
    const uri = vscode.Uri.file(path.join(workspaceRoot, 'place.tmp.fw.md'));
    const lines = Array.from({ length: 200 }, (_, i) => `Paragraph ${i}.`);
    lines.splice(150, 0, ['```{.gloss}', '\\tx  mbuzi', '\\mb  mbuzi', '\\ge  goat', '```'].join('\r\n'));
    // A byte order mark and CRLF, as Windows tools write them.
    const source = `\uFEFF${['---', 'fwmd: 1', '---', '', lines.join('\r\n\r\n'), ''].join('\r\n')}`;
    await vscode.workspace.fs.writeFile(uri, Buffer.from(source));
    const doc = await vscode.workspace.openTextDocument(uri);
    const select = (needle: string) => {
      const at = doc.positionAt(doc.getText().indexOf(needle));
      return new vscode.Selection(at, at.translate(0, needle.length));
    };
    const shows = (editor: { visibleRanges: readonly vscode.Range[] } | undefined, at: vscode.Position) =>
      editor?.visibleRanges.some((r) => r.contains(at));
    try {
      const there = select('Paragraph 90');
      const text = await vscode.window.showTextDocument(doc);
      text.selection = there;
      text.revealRange(there, vscode.TextEditorRevealType.InCenter);
      await waitFor(() => shows(text, there.active));
      await vscode.commands.executeCommand('fwmd.openLive', uri);
      await waitFor(() => {
        const live = api.getActiveLiveEditor();
        return live?.selection.isEqual(there) && shows(live, there.active);
      });

      const further = select('goat');
      assert.strictEqual(await api.revealRange(uri, further), true);
      await waitFor(() => api.getActiveLiveEditor()?.selection.isEqual(further));
      await vscode.commands.executeCommand('fwmd.openText');
      await waitFor(() => {
        const editor = vscode.window.activeTextEditor;
        return editor?.document === doc && editor.selection.isEqual(further) && shows(editor, further.active);
      });

      // Scrolled away from the caret: the live editor shows the same lines, with the caret where it was.
      const top = select('Paragraph 20.');
      const scrolled = vscode.window.activeTextEditor!;
      scrolled.selection = there;
      scrolled.revealRange(top, vscode.TextEditorRevealType.AtTop);
      await waitFor(() => shows(scrolled, top.active) && !shows(scrolled, there.active));
      await vscode.commands.executeCommand('fwmd.openLive', uri);
      await waitFor(() => {
        const live = api.getActiveLiveEditor();
        return live?.selection.isEqual(there) && shows(live, top.active);
      });
    } finally {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await vscode.workspace.fs.delete(uri);
    }
  });

  test('a companion follows the caret in the live editor, reveals a range and runs a command quick fix', async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const api = await vscode.extensions.getExtension<FwmdApi>('johnml1135.fwmd')!.activate();
    const uri = vscode.Uri.file(path.join(workspaceRoot, 'live-api.tmp.fw.md'));
    const eol = '\r\n';
    await vscode.workspace.fs.writeFile(
      uri,
      Buffer.from(['---', 'fwmd: 1', '---', '', 'First line.', '', 'A helo word here.', ''].join(eol)),
    );
    const doc = await vscode.workspace.openTextDocument(uri);

    const selections: LiveEditor[] = [];
    const actives: (LiveEditor | undefined)[] = [];
    const changes: vscode.TextDocumentContentChangeEvent[][] = [];
    const ran: { args: unknown[]; text: string }[] = [];
    const provided: vscode.CodeAction = new vscode.CodeAction('Fix and remember', vscode.CodeActionKind.QuickFix);
    const disposables = [
      api.onDidChangeLiveEditorSelection((e) => selections.push(e)),
      api.onDidChangeActiveLiveEditor((e) => actives.push(e)),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.document === doc && e.contentChanges.length) changes.push([...e.contentChanges]);
      }),
      vscode.commands.registerCommand('fwmdSmoke.remember', (...args: unknown[]) => {
        ran.push({ args, text: doc.getText() });
      }),
      vscode.languages.registerCodeActionsProvider(
        { pattern: '**/live-api.tmp.fw.md' },
        {
          provideCodeActions: () => {
            const at = doc.getText().indexOf('helo');
            if (at < 0) return [];
            const range = new vscode.Range(doc.positionAt(at), doc.positionAt(at + 4));
            provided.edit = new vscode.WorkspaceEdit();
            provided.edit.replace(uri, range, 'hello');
            provided.command = { title: 'Remember', command: 'fwmdSmoke.remember', arguments: ['helo', 2] };
            const command = new vscode.CodeAction('Add word', vscode.CodeActionKind.QuickFix);
            command.command = { title: 'Add', command: 'fwmdSmoke.remember', arguments: ['add'] };
            return [provided, command];
          },
        },
      ),
    ];
    const drive = (step: object) => vscode.commands.executeCommand('fwmd._drive', uri, step);
    const caretAt = () => api.getActiveLiveEditor()?.selection.active;
    const at = (needle: string) => doc.positionAt(doc.getText().indexOf(needle) + needle.length);

    try {
      await vscode.commands.executeCommand('vscode.openWith', uri, 'fwmd.liveEditor');
      await waitFor(() => api.getActiveLiveEditor());
      assert.strictEqual(vscode.window.activeTextEditor, undefined);
      assert.strictEqual(api.visibleLiveEditors.length, 1);
      await waitFor(() => actives.length && selections.length);

      // revealRange selects.
      const target = new vscode.Range(at('A '), at('A helo'));
      assert.strictEqual(await api.revealRange(uri, target), true);
      await waitFor(() => api.getActiveLiveEditor()?.selection.isEqual(new vscode.Selection(target.start, target.end)));
      assert.ok(api.getActiveLiveEditor()!.visibleRanges.length > 0);

      // A caret move made in the webview.
      selections.length = 0;
      await driveCaretAfter(api, doc, 'First');
      assert.ok(selections.length > 0, 'the selection event should fire');

      // Typing arrives as minimal changes, and the caret fits the text once it does.
      changes.length = 0;
      await drive({ type: ' short' });
      await waitFor(() => doc.getText().includes('First short line.'));
      await waitFor(() => caretAt()?.isEqual(at('First short')));
      // A minimal insert may sit on either side of the neighbouring space.
      assert.deepStrictEqual(
        changes.map((batch) => batch.map((c) => [c.rangeLength, c.text.length, c.text.trim()])),
        [[[0, 6, 'short']]],
      );
      assert.strictEqual(api.getActiveLiveEditor()!.documentVersion, doc.version);

      // Right click puts the caret where it was clicked.
      assert.ok(!caretAt()?.isEqual(at('here')), 'the caret starts somewhere else');
      await drive({ contextMenuOn: 'here' });
      await waitFor(() => caretAt()?.isEqual(at('here')));

      // Focus in the side bar or the panel keeps the Rich editor active.
      await vscode.commands.executeCommand('workbench.view.explorer');
      await vscode.commands.executeCommand('workbench.files.action.focusFilesExplorer');
      await vscode.commands.executeCommand('workbench.panel.markers.view.focus');
      await new Promise((r) => setTimeout(r, 500));
      assert.ok(api.getActiveLiveEditor(), 'still active with focus outside the editor area');
      await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');

      // A command quick fix, then one with an edit and a command.
      await drive({ caretAfter: 'A he' });
      await drive({ quickFix: 'Add word' });
      await waitFor(() => ran.length === 1);
      assert.deepStrictEqual(ran[0]!.args, ['add']);
      await drive({ caretAfter: 'A he' });
      await drive({ quickFix: 'Fix and remember' });
      await waitFor(() => ran.length === 2);
      assert.deepStrictEqual(ran[1]!.args, ['helo', 2]);
      assert.ok(ran[1]!.text.includes('A hello word'), 'the edit is in the document before the command runs');

      // Another editor tab takes over.
      const plain = await vscode.workspace.openTextDocument(path.join(workspaceRoot, 'plain.md'));
      await vscode.window.showTextDocument(plain);
      await waitFor(() => api.getActiveLiveEditor() === undefined);
      assert.strictEqual(actives.at(-1), undefined);
      assert.strictEqual(api.visibleLiveEditors.length, 0);
    } finally {
      for (const d of disposables) d.dispose();
      await doc.save();
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await vscode.workspace.fs.delete(uri);
    }
  });

  test('the visible-ranges event follows a reveal in a live editor that never had focus', async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const api = await vscode.extensions.getExtension<FwmdApi>('johnml1135.fwmd')!.activate();
    const uri = vscode.Uri.file(path.join(workspaceRoot, 'reveal.tmp.fw.md'));
    const lines = Array.from({ length: 200 }, (_, i) => `Paragraph ${i}.`);
    await vscode.workspace.fs.writeFile(uri, Buffer.from(['---', 'fwmd: 1', '---', '', lines.join('\n\n'), ''].join('\n')));
    const doc = await vscode.workspace.openTextDocument(uri);
    const at = doc.positionAt(doc.getText().indexOf('Paragraph 199.'));
    const target = new vscode.Range(at, at.translate(0, 'Paragraph'.length));
    const seen: LiveEditor[] = [];
    const listener = api.onDidChangeLiveEditorVisibleRanges((e) => seen.push(e));
    try {
      await vscode.commands.executeCommand('vscode.openWith', uri, 'fwmd.liveEditor', { preserveFocus: true });
      await waitFor(() => api.visibleLiveEditors[0]?.visibleRanges.length);
      assert.ok(!api.visibleLiveEditors[0]!.visibleRanges.some((r) => r.contains(target)), 'the last line starts off screen');
      seen.length = 0;
      assert.strictEqual(await api.revealRange(uri, target), true);
      await waitFor(() => seen.find((e) => e.visibleRanges.some((r) => r.contains(target))));
    } finally {
      listener.dispose();
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await vscode.workspace.fs.delete(uri);
    }
  });
});

/** Presses keys in the VS Code window as a keyboard would, through Chromium's debugging port. */
async function keyboard() {
  const targets = (await (await fetch('http://127.0.0.1:9333/json/list')).json()) as {
    type: string;
    url: string;
    webSocketDebuggerUrl: string;
  }[];
  const page = targets.find((t) => t.type === 'page' && t.url.includes('workbench'));
  assert.ok(page, `no workbench page among ${targets.map((t) => t.url).join(', ')}`);
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let id = 0;
  const call = (method: string, params: Record<string, unknown>) =>
    new Promise<any>((resolve) => {
      const mine = ++id;
      const listen = (event: MessageEvent) => {
        const reply = JSON.parse(String(event.data));
        if (reply.id !== mine) return;
        socket.removeEventListener('message', listen);
        resolve(reply.result);
      };
      socket.addEventListener('message', listen);
      socket.send(JSON.stringify({ id: mine, method, params }));
    });
  const send = (params: Record<string, unknown>) => call('Input.dispatchKeyEvent', params);
  return {
    async type(text: string) {
      for (const key of text) {
        await send({ type: 'keyDown', key, text: key });
        await send({ type: 'keyUp', key });
      }
    },
    /** Ctrl+Z or Ctrl+Y. */
    async control(letter: 'z' | 'y') {
      const key = { key: letter, code: `Key${letter.toUpperCase()}`, windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0) };
      await send({ type: 'rawKeyDown', modifiers: 2, ...key });
      await send({ type: 'keyUp', modifiers: 2, ...key });
    },
    /** A letter with modifiers: Ctrl is 2, Shift is 8. */
    async chord(letter: string, modifiers: number) {
      const code = letter.toUpperCase();
      const key = { key: modifiers & 8 ? code : letter, code: `Key${code}`, windowsVirtualKeyCode: code.charCodeAt(0) };
      await send({ type: 'rawKeyDown', modifiers, ...key });
      await send({ type: 'keyUp', modifiers, ...key });
    },
    /** Which of the workbench's side bar and panel are hidden. */
    async hidden(): Promise<string> {
      const expression = `['nosidebar', 'nopanel'].filter((c) => document.querySelector('.monaco-workbench').classList.contains(c)).join(' ')`;
      return (await call('Runtime.evaluate', { expression, returnByValue: true })).result.value;
    },
    close: () => socket.close(),
  };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The words underlined in the open Rich editor, read through the webview's own debugging target. */
async function underlined(): Promise<string[]> {
  const targets = (await (await fetch('http://127.0.0.1:9333/json/list')).json()) as {
    url: string;
    webSocketDebuggerUrl: string;
  }[];
  const frame = targets.find((t) => t.url.startsWith('vscode-webview://') && t.url.includes('index.html'));
  if (!frame) return [];
  const socket = new WebSocket(frame.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  const reply = await new Promise<{ result: { result: { value: string[] } } }>((resolve) => {
    socket.onmessage = (event) => resolve(JSON.parse(String(event.data)));
    const expression = `[...document.querySelector('iframe')?.contentDocument.querySelectorAll('.fwmd-diag-warning') ?? []].map((e) => e.textContent)`;
    socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
  });
  socket.close();
  return reply.result.result.value ?? [];
}

suite('FWMD undo in VS Code', () => {
  suiteTeardown(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  test('Ctrl+Z and Ctrl+Y in the Rich editor walk every change, and only the editor undoes', async function () {
    this.timeout(120_000);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const api = await vscode.extensions.getExtension<FwmdApi>('johnml1135.fwmd')!.activate();
    const uri = vscode.Uri.file(path.join(workspaceRoot, 'undo.tmp.fw.md'));
    const source = ['---', 'fwmd: 1', '---', '', 'First _line_.', '', 'A helo word here.', '', '[d]: /u', ''].join('\n');
    await vscode.workspace.fs.writeFile(uri, Buffer.from(source));
    const doc = await vscode.workspace.openTextDocument(uri);
    const reasons: string[] = [];
    const disposables = [
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.document === doc && e.contentChanges.length) {
          reasons.push(e.reason === undefined ? 'edit' : vscode.TextDocumentChangeReason[e.reason]!);
          console.log(`change (${reasons.at(-1)}): ${JSON.stringify(doc.getText().slice(17))}`);
        }
      }),
      vscode.languages.registerCodeActionsProvider(
        { pattern: '**/undo.tmp.fw.md' },
        {
          provideCodeActions: () => {
            const at = doc.getText().indexOf('helo');
            if (at < 0) return [];
            const fix = new vscode.CodeAction('Spell it', vscode.CodeActionKind.QuickFix);
            fix.edit = new vscode.WorkspaceEdit();
            fix.edit.replace(uri, new vscode.Range(doc.positionAt(at), doc.positionAt(at + 4)), 'hello');
            return [fix];
          },
        },
      ),
    ];
    const drive = (step: object) => vscode.commands.executeCommand('fwmd._drive', uri, step);
    const keys = await keyboard();
    const texts = [source];
    const settle = async (expected: string, what: string) => {
      await waitFor(() => doc.getText() === expected, 5_000).catch(() => undefined);
      // Long enough for a second undo to show itself.
      await pause(800);
      assert.strictEqual(doc.getText(), expected, what);
    };
    const step = async (expected: string, what: string) => {
      await settle(expected, what);
      texts.push(expected);
      // Past the history's grouping delay, so the next change is its own step.
      await pause(700);
    };

    try {
      await vscode.commands.executeCommand('vscode.openWith', uri, 'fwmd.liveEditor');
      await waitFor(() => api.getActiveLiveEditor());
      await pause(1_000);

      await driveCaretAfter(api, doc, 'First');
      await keys.type(' one');
      // The edited paragraph is written again, so `_line_` comes out as `*line*`; undo gives the source bytes back.
      await step(source.replace('First', 'First one').replace('_line_', '*line*'), 'first burst of typing');
      await keys.type(' two');
      await step(texts.at(-1)!.replace('one', 'one two'), 'second burst of typing');

      await drive({ caretAfter: 'A he' });
      await drive({ quickFix: 'Spell it' });
      await step(texts.at(-1)!.replace('helo', 'hello'), 'quick fix');

      const outside = new vscode.WorkspaceEdit();
      outside.insert(uri, doc.positionAt(doc.getText().length), '\nOutside.\n');
      await vscode.workspace.applyEdit(outside);
      await step(`${texts.at(-1)!}\nOutside.\n`, 'outside edit');

      await driveCaretAfter(api, doc, 'here');
      reasons.length = 0;
      for (let i = texts.length - 2; i >= 0; i--) {
        await keys.control('z');
        await settle(texts[i]!, `undo to step ${i}`);
      }
      for (let i = 1; i < texts.length; i++) {
        await keys.control('y');
        await settle(texts[i]!, `redo to step ${i}`);
      }
      assert.deepStrictEqual(
        reasons.filter((r) => r !== 'edit'),
        [],
        "VS Code's own undo or redo ran as well as the editor's",
      );
    } finally {
      keys.close();
      for (const d of disposables) d.dispose();
      await doc.save();
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await vscode.workspace.fs.delete(uri);
    }
  });

  test('a key the Rich editor uses does not also run in VS Code, and others still do', async function () {
    this.timeout(60_000);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const api = await vscode.extensions.getExtension<FwmdApi>('johnml1135.fwmd')!.activate();
    const uri = vscode.Uri.file(path.join(workspaceRoot, 'keys.tmp.fw.md'));
    await vscode.workspace.fs.writeFile(uri, Buffer.from('---\nfwmd: 1\n---\n\nFirst.\n'));
    const doc = await vscode.workspace.openTextDocument(uri);
    const keys = await keyboard();
    try {
      await vscode.commands.executeCommand('vscode.openWith', uri, 'fwmd.liveEditor');
      await waitFor(() => api.getActiveLiveEditor());
      await pause(1_000);
      await driveCaretAfter(api, doc, 'First');
      const before = await keys.hidden();

      await keys.chord('b', 2);
      await keys.type('x');
      await waitFor(() => doc.getText().includes('First**x**'), 5_000);
      await pause(800);
      assert.strictEqual(await keys.hidden(), before, 'Ctrl+B also toggled the side bar');

      await keys.chord('b', 2);
      await vscode.env.clipboard.writeText('pasted');
      await keys.chord('v', 10);
      await waitFor(() => doc.getText().includes('pasted'), 5_000);

      // The editor does nothing with Ctrl+J, so VS Code still gets it.
      await keys.chord('j', 2);
      await waitFor(async () => (await keys.hidden()) !== before, 5_000);
      await vscode.commands.executeCommand('workbench.action.togglePanel');
    } finally {
      keys.close();
      await doc.save();
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await vscode.workspace.fs.delete(uri);
    }
  });

  test('the text editor can undo a reload from disk', async () => {
    const uri = vscode.Uri.file(path.join(workspaceRoot, 'reload.tmp.md'));
    await vscode.workspace.fs.writeFile(uri, Buffer.from('before\n'));
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc);
    try {
      await vscode.workspace.fs.writeFile(uri, Buffer.from('after\n'));
      await waitFor(() => doc.getText() === 'after\n');
      await vscode.commands.executeCommand('undo');
      await pause(500);
      console.log(`after undoing a reload from disk the text is ${JSON.stringify(doc.getText())}`);
      assert.strictEqual(doc.getText(), 'before\n');
    } finally {
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
      await vscode.workspace.fs.delete(uri);
    }
  });
});

/** TEMPORARY: what has the focus in each webview. */
async function focusReport(): Promise<string[]> {
  const targets = (await (await fetch('http://127.0.0.1:9333/json/list')).json()) as {
    type: string;
    url: string;
    webSocketDebuggerUrl: string;
  }[];
  const out: string[] = [];
  for (const t of targets.filter((t) => t.url.startsWith('vscode-webview'))) {
    const socket = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = reject;
    });
    const value = await new Promise<string>((resolve) => {
      socket.onmessage = (e: MessageEvent) => {
        const m = JSON.parse(String(e.data));
        if (m.id === 1) resolve(m.result?.result?.value ?? JSON.stringify(m));
      };
      socket.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: {
            expression: `(() => { const f = document.querySelector('iframe'); const d = f && f.contentDocument || document; const a = d.activeElement; return [d.hasFocus(), a && a.tagName, a && a.className].join(' '); })()`,
            returnByValue: true,
          },
        }),
      );
    });
    out.push(value);
    socket.close();
  }
  return out;
}

suite('FWMD keyboard in VS Code', () => {
  suiteTeardown(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  test('a file just opened takes typing with no click, and one opened in the background takes none', async function () {
    this.timeout(60_000);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const api = await vscode.extensions.getExtension<FwmdApi>('johnml1135.fwmd')!.activate();
    const uri = vscode.Uri.file(path.join(workspaceRoot, 'focus.tmp.fw.md'));
    const otherUri = vscode.Uri.file(path.join(workspaceRoot, 'focus-other.tmp.md'));
    const source = '---\nfwmd: 1\n---\n\n## A title\n\nA paragraph.\n';
    await vscode.workspace.fs.writeFile(uri, Buffer.from(source));
    await vscode.workspace.fs.writeFile(otherUri, Buffer.from('other\n'));
    const doc = await vscode.workspace.openTextDocument(uri);
    const other = await vscode.workspace.openTextDocument(otherUri);
    const keys = await keyboard();
    try {
      await vscode.commands.executeCommand('vscode.openWith', uri, 'fwmd.liveEditor');
      await waitFor(() => api.getActiveLiveEditor());
      await pause(1_000);
      await keys.type('Z');
      await waitFor(() => doc.getText() === source.replace('A title', 'ZA title'), 5_000);

      await doc.save();
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await vscode.window.showTextDocument(other);
      await vscode.commands.executeCommand('vscode.openWith', uri, 'fwmd.liveEditor', {
        viewColumn: vscode.ViewColumn.Two,
        preserveFocus: true,
      });
      await waitFor(() => api.visibleLiveEditors.length);
      await pause(1_000);
      await keys.type('Y');
      await waitFor(() => other.getText() === 'Yother\n', 5_000);
      assert.ok(!doc.getText().includes('Y'), 'the editor in the background took the key');
    } finally {
      keys.close();
      await doc.save();
      await other.save();
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await vscode.workspace.fs.delete(uri);
      await vscode.workspace.fs.delete(otherUri);
    }
  });

  test('an underline stays on its word when the text before it changes', async function () {
    this.timeout(60_000);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const uri = vscode.Uri.file(path.join(workspaceRoot, 'marks.tmp.fw.md'));
    await vscode.workspace.fs.writeFile(uri, Buffer.from('---\nfwmd: 1\n---\n\nA helo wrd here.\n'));
    const doc = await vscode.workspace.openTextDocument(uri);
    const spelling = vscode.languages.createDiagnosticCollection('fwmdSmoke');
    const other = vscode.languages.createDiagnosticCollection('fwmdSmokeOther');
    try {
      await vscode.commands.executeCommand('vscode.openWith', uri, 'fwmd.liveEditor');
      const at = doc.positionAt(doc.getText().indexOf('wrd'));
      spelling.set(uri, [
        new vscode.Diagnostic(new vscode.Range(at, at.translate(0, 3)), 'spelling', vscode.DiagnosticSeverity.Warning),
      ]);
      await waitFor(async () => (await underlined()).join() === 'wrd', 10_000);
      const fix = new vscode.WorkspaceEdit();
      const helo = doc.positionAt(doc.getText().indexOf('helo'));
      fix.replace(uri, new vscode.Range(helo, helo.translate(0, 4)), 'hello');
      await vscode.workspace.applyEdit(fix);
      // Another source publishing sends every diagnostic again, this one with the range it had.
      other.set(uri, [new vscode.Diagnostic(new vscode.Range(0, 0, 0, 0), 'other', vscode.DiagnosticSeverity.Hint)]);
      await pause(1_500);
      assert.deepStrictEqual(await underlined(), ['wrd']);
    } finally {
      spelling.dispose();
      other.dispose();
      await doc.save();
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await vscode.workspace.fs.delete(uri);
    }
  });
});

/** The open Rich editor's webview, through its own debugging target: script in the page, and a real mouse on it. */
async function webview() {
  const targets = (await (await fetch('http://127.0.0.1:9333/json/list')).json()) as {
    url: string;
    webSocketDebuggerUrl: string;
  }[];
  const frame = targets.find((t) => t.url.startsWith('vscode-webview://') && t.url.includes('index.html'));
  assert.ok(frame, 'no webview target');
  const socket = new WebSocket(frame.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let id = 0;
  const call = (method: string, params: Record<string, unknown>) =>
    new Promise<any>((resolve, reject) => {
      const mine = ++id;
      const listen = (event: MessageEvent) => {
        const reply = JSON.parse(String(event.data));
        if (reply.id !== mine) return;
        socket.removeEventListener('message', listen);
        if (reply.error) reject(new Error(`${method}: ${reply.error.message}`));
        else resolve(reply.result);
      };
      socket.addEventListener('message', listen);
      socket.send(JSON.stringify({ id: mine, method, params }));
    });
  return {
    async evaluate<T>(expression: string): Promise<T> {
      return (await call('Runtime.evaluate', { expression, returnByValue: true })).result.value as T;
    },
    mouse(type: 'mousePressed' | 'mouseReleased' | 'mouseMoved', x: number, y: number, params: object = {}) {
      return call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...params });
    },
    close: () => socket.close(),
  };
}

suite('FWMD links in VS Code', () => {
  suiteTeardown(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  test('a click in a link in the Rich editor only edits, and Ctrl+click opens it', async function () {
    this.timeout(60_000);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const api = await vscode.extensions.getExtension<FwmdApi>('johnml1135.fwmd')!.activate();
    const uri = vscode.Uri.file(path.join(workspaceRoot, 'link.tmp.fw.md'));
    // VS Code opens nothing for a scheme it does not know, so no browser starts if this fails.
    const source = '---\nfwmd: 1\n---\n\nSee [several linked words](fwmdtest:go) here.\n';
    await vscode.workspace.fs.writeFile(uri, Buffer.from(source));
    const doc = await vscode.workspace.openTextDocument(uri);
    let page: Awaited<ReturnType<typeof webview>> | undefined;
    try {
      await vscode.commands.executeCommand('vscode.openWith', uri, 'fwmd.liveEditor');
      await waitFor(() => api.getActiveLiveEditor());
      await pause(1_000);
      page = await webview();
      const view = page;
      // VS Code opens a clicked link from a listener on this window. This one is added after it, so it sees what VS
      // Code sees, and `defaultPrevented` then says that VS Code took the link to open.
      const box = await view.evaluate<{ left: number; right: number; y: number }>(`(() => {
        const frame = document.querySelector('iframe');
        const win = frame.contentWindow;
        win.__linkClicks = [];
        for (const type of ['click', 'auxclick']) {
          win.addEventListener(type, (e) => {
            if (e.composedPath().some((n) => n.tagName === 'A')) win.__linkClicks.push(type + ' ' + e.defaultPrevented);
          });
        }
        const outer = frame.getBoundingClientRect();
        const rect = frame.contentDocument.querySelector('.fwmd-pm a[href]').getBoundingClientRect();
        return { left: outer.left + rect.left, right: outer.left + rect.right, y: outer.top + rect.top + rect.height / 2 };
      })()`);
      const seen = () => view.evaluate<string[]>(`document.querySelector('iframe').contentWindow.__linkClicks`);
      const selected = () => doc.getText(api.getActiveLiveEditor()!.selection);
      const middle = (box.left + box.right) / 2;
      const click = async (x: number, params: object = {}) => {
        await view.mouse('mousePressed', x, box.y, params);
        await view.mouse('mouseReleased', x, box.y, params);
        await pause(700);
      };
      const inLink = () => {
        const at = doc.offsetAt(api.getActiveLiveEditor()!.selection.active);
        return at > source.indexOf('[') && at < source.indexOf(']');
      };

      await click(middle);
      await waitFor(inLink, 5_000);
      assert.deepStrictEqual(await seen(), [], 'a click reached VS Code');

      await click(middle, { clickCount: 2 });
      await waitFor(() => selected().length > 0, 5_000);
      assert.deepStrictEqual(await seen(), [], 'a double click reached VS Code');

      await view.mouse('mousePressed', box.left + 2, box.y);
      await view.mouse('mouseMoved', middle, box.y, { buttons: 1 });
      await view.mouse('mouseReleased', middle, box.y);
      await waitFor(() => selected().startsWith('several'), 5_000);
      assert.deepStrictEqual(await seen(), [], 'a drag reached VS Code');

      await click(box.right - 3, { button: 'middle' });
      assert.deepStrictEqual(await seen(), [], 'a middle click reached VS Code');

      await click(box.left + 3);
      await click(middle, { modifiers: process.platform === 'darwin' ? 4 : 2 });
      assert.deepStrictEqual(await seen(), ['click true'], 'Ctrl+click did not reach VS Code');
      assert.strictEqual(selected(), '', 'Ctrl+click selected the block');
    } finally {
      page?.close();
      await doc.save();
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await vscode.workspace.fs.delete(uri);
    }
  });
});
