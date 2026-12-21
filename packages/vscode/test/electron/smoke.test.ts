import * as assert from 'node:assert';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { FwmdApi } from '../../src/api.js';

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
});
