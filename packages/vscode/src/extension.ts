import * as vscode from 'vscode';
import type { TestDriveStep } from './webview-protocol.js';
import type { FwmdApi } from './api.js';
import { FwmdDiagnostics } from './diagnostics.js';
import {
  FWMD_LIVE_MARKDOWN_VIEW_TYPE,
  FWMD_LIVE_VIEW_TYPE,
  FwmdCustomEditorProvider,
} from './live-editor.js';
import { CustomBlockRegistry, PickerRegistry } from './live-registries.js';
import { hasFwmdMarker } from './marker.js';
import { createFwmdMarkdownExtender } from './preview.js';
import { applyFontSizeScales, WsRegistry } from './ws-registry.js';

export type {
  ActiveSpanInfo,
  CustomBlockRenderRequest,
  CustomBlockRenderResult,
  CustomBlockRenderer,
  ExternalDecorationStyle,
  FwmdApi,
  LiveDecorationRange,
  LiveEditor,
  PickerContext,
  PickerKind,
  PickerProvider,
  PickerRequest,
  PickerResult,
  RevealRangeOptions,
  WritingSystemMap,
  WritingSystemOverride,
  WritingSystemProvider,
} from './api.js';

function activeTabUri(): vscode.Uri | undefined {
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  const candidate = (input as { uri?: unknown } | undefined)?.uri;
  return candidate instanceof vscode.Uri ? candidate : undefined;
}

function getControlsMode(): 'fewer' | 'more' {
  return vscode.workspace.getConfiguration('fwmd').get<string>('controls') === 'more'
    ? 'more'
    : 'fewer';
}

function getFontSizeScales(): Record<string, unknown> | undefined {
  return vscode.workspace.getConfiguration('fwmd').get<Record<string, unknown>>('fontSizeScales');
}

function getIgnoreSpellcheckSourcesInVernacular(): string[] {
  const raw = vscode.workspace
    .getConfiguration('fwmd')
    .get<unknown>('ignoreSpellcheckSourcesInVernacular');
  if (!Array.isArray(raw)) return ['cSpell'];
  return raw.filter((item): item is string => typeof item === 'string');
}

const DEFAULT_MAX_RICH_EDITOR_FILE_SIZE_KB = 2048;

function getMaxRichEditorFileSizeKB(): number {
  const raw = vscode.workspace
    .getConfiguration('fwmd')
    .get<unknown>('maxRichEditorFileSizeKB');
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
    return DEFAULT_MAX_RICH_EDITOR_FILE_SIZE_KB;
  }
  return raw;
}

export function activate(context: vscode.ExtensionContext): FwmdApi {
  const registry = new WsRegistry();
  const pickerRegistry = new PickerRegistry();
  const customBlockRegistry = new CustomBlockRegistry();
  const wsChanged = new vscode.EventEmitter<void>();
  const diagnostics = new FwmdDiagnostics(context.extensionPath);

  const statusBarItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    100,
  );
  statusBarItem.command = 'fwmd.openText';

  const openAsText = async (arg?: unknown) => {
    const target =
      arg instanceof vscode.Uri
        ? arg
        : activeTabUri() ?? vscode.window.activeTextEditor?.document.uri;
    if (!target) return;
    await liveEditor.openTextEditor(target);
  };

  const liveEditor = new FwmdCustomEditorProvider({
    extensionUri: context.extensionUri,
    getWritingSystems: (docUri) =>
      applyFontSizeScales(registry.getOverrides(docUri), getFontSizeScales()),
    getIgnoreDiagnosticSourcesInVernacular: getIgnoreSpellcheckSourcesInVernacular,
    getControls: getControlsMode,
    getMaxRichEditorFileSizeKB,
    pickerRegistry,
    customBlockRegistry,
    statusBarItem,
    onOpenAsText: openAsText,
  });

  const registrySub = registry.onDidChange(() => {
    wsChanged.fire();
    liveEditor.refreshWritingSystems();
    void vscode.commands.executeCommand('markdown.preview.refresh').then(
      undefined,
      () => undefined,
    );
  });

  const configSub = vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration('fwmd.fontSizeScales')) {
      liveEditor.refreshWritingSystems();
    }
    if (e.affectsConfiguration('fwmd.ignoreSpellcheckSourcesInVernacular')) {
      liveEditor.refreshIgnoreDiagnosticSources();
    }
    if (e.affectsConfiguration('fwmd.controls')) {
      liveEditor.refreshControls();
    }
  });

  const providerOptions = {
    webviewOptions: { retainContextWhenHidden: true, enableFindWidget: true },
    supportsMultipleEditorsPerDocument: true,
  };
  const providerSub = vscode.window.registerCustomEditorProvider(
    FWMD_LIVE_VIEW_TYPE,
    liveEditor,
    providerOptions,
  );
  const providerMarkdownSub = vscode.window.registerCustomEditorProvider(
    FWMD_LIVE_MARKDOWN_VIEW_TYPE,
    liveEditor,
    providerOptions,
  );

  const commandSubs: vscode.Disposable[] = [
    vscode.commands.registerCommand('fwmd.openLive', async (arg?: unknown) => {
      const target =
        arg instanceof vscode.Uri
          ? arg
          : vscode.window.activeTextEditor?.document.uri ?? activeTabUri();
      if (!target) return;
      await liveEditor.openLiveEditor(target);
    }),
    vscode.commands.registerCommand('fwmd.openText', openAsText),
    // Internal: lets the smoke test read picture load results; not in package.json.
    vscode.commands.registerCommand('fwmd._pictureStatus', (uri: vscode.Uri) =>
      liveEditor.getPictureStatus(uri),
    ),
    // Internal: drives the webview for the smoke test; registered only under the test runner.
    ...(context.extensionMode === vscode.ExtensionMode.Test
      ? [
          vscode.commands.registerCommand('fwmd._drive', (uri: vscode.Uri, step: TestDriveStep) =>
            liveEditor.testDrive(uri, step),
          ),
        ]
      : []),
    vscode.commands.registerCommand('fwmd.toggleVernacular', () => {
      if (!liveEditor.runCommand('toggleVernacular')) {
        void vscode.window.showInformationMessage(
          'Open a document in the FieldWorks Markdown Live Editor first.',
        );
      }
    }),
    vscode.commands.registerCommand('fwmd.toggleAnalysis', () => {
      if (!liveEditor.runCommand('toggleAnalysis')) {
        void vscode.window.showInformationMessage(
          'Open a document in the FieldWorks Markdown Live Editor first.',
        );
      }
    }),
    vscode.commands.registerCommand('fwmd.exitSpan', () => {
      if (!liveEditor.runCommand('exitSpan')) {
        void vscode.window.showInformationMessage(
          'Open a document in the FieldWorks Markdown Live Editor first.',
        );
      }
    }),
    vscode.commands.registerCommand('fwmd.insertGloss', () => {
      if (!liveEditor.runCommand('insertGloss')) {
        void vscode.window.showInformationMessage(
          'Open a document in the FieldWorks Markdown Live Editor first.',
        );
      }
    }),
  ];

  context.subscriptions.push(
    registry,
    pickerRegistry,
    customBlockRegistry,
    registrySub,
    configSub,
    wsChanged,
    diagnostics,
    statusBarItem,
    liveEditor,
    providerSub,
    providerMarkdownSub,
    ...commandSubs,
  );

  const extendMarkdownIt = createFwmdMarkdownExtender((docUri) => registry.getOverrides(docUri));

  return {
    apiVersion: 1,
    extendMarkdownIt(md) {
      // Changes `md` in place. The casts bridge the two declarations of MarkdownIt.
      extendMarkdownIt(md as unknown as Parameters<typeof extendMarkdownIt>[0]);
      return md;
    },
    registerWritingSystems(provider) {
      return new vscode.Disposable(registry.registerWritingSystems(provider).dispose);
    },
    onDidChangeWritingSystems: wsChanged.event,
    hasFwmdMarker,
    registerPicker(kind, provider) {
      return new vscode.Disposable(pickerRegistry.register(kind, provider).dispose);
    },
    registerCustomBlockRenderer(language, renderer) {
      return new vscode.Disposable(customBlockRegistry.register(language, renderer).dispose);
    },
    getActiveWritingSystem: () => liveEditor.getActiveWritingSystem(),
    onDidChangeActiveWritingSystem: liveEditor.onDidChangeActiveWritingSystem,
    getVisibleLiveDocuments: () => liveEditor.getVisibleLiveDocuments(),
    onDidChangeVisibleLiveDocuments: liveEditor.onDidChangeVisibleLiveDocuments,
    get visibleLiveEditors() {
      return liveEditor.getVisibleLiveEditors();
    },
    onDidChangeVisibleLiveEditors: liveEditor.onDidChangeVisibleLiveEditors,
    getActiveLiveEditor: () => liveEditor.getActiveLiveEditor(),
    onDidChangeActiveLiveEditor: liveEditor.onDidChangeActiveLiveEditor,
    onDidChangeLiveEditorSelection: liveEditor.onDidChangeLiveEditorSelection,
    onDidChangeLiveEditorVisibleRanges: liveEditor.onDidChangeLiveEditorVisibleRanges,
    revealRange: (uri, range, options) => liveEditor.revealRange(uri, range, options),
    setDecorations: (uri, owner, ranges) => liveEditor.setDecorations(uri, owner, ranges),
  };
}

export function deactivate(): void {}
