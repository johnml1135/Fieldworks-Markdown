import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { pkgDir } from './_load.mjs';

test('package.json declares Phase 1 and Phase 2 extension metadata with zero extensionDependencies', () => {
  const pkg = JSON.parse(readFileSync(resolve(pkgDir, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'fwmd');
  assert.equal(pkg.publisher, 'johnml1135');
  assert.equal(pkg.main, './dist/extension.cjs');
  assert.equal(pkg.extensionDependencies, undefined);
  const editorPkg = JSON.parse(readFileSync(resolve(pkgDir, '../editor/package.json'), 'utf8'));
  assert.equal(pkg.dependencies['@fwmd/editor'], editorPkg.version);
  const libPkg = JSON.parse(readFileSync(resolve(pkgDir, '../markdown-it-fwmd/package.json'), 'utf8'));
  assert.equal(pkg.dependencies['markdown-it-fwmd'], libPkg.version);
  assert.ok(pkg.activationEvents.includes('onLanguage:markdown'));
  assert.ok(pkg.activationEvents.includes('onCustomEditor:fwmd.liveEditor'));
  assert.ok(pkg.activationEvents.includes('onCustomEditor:fwmd.liveEditorMarkdown'));

  assert.equal(pkg.contributes['markdown.markdownItPlugins'], true);
  assert.deepEqual(pkg.contributes['markdown.previewStyles'], ['./media/fwmd-preview.css']);
  assert.deepEqual(pkg.contributes['markdown.previewScripts'], ['./media/fwmd-preview.js']);
  assert.equal(pkg.contributes.languages, undefined);
  assert.equal(existsSync(resolve(pkgDir, 'media/fwmd-preview.css')), true);
  assert.equal(existsSync(resolve(pkgDir, 'media/fwmd-preview.js')), true);

  assert.deepEqual(pkg.contributes.grammars, [
    {
      scopeName: 'fwmd.injection',
      injectTo: ['text.html.markdown'],
      path: './syntaxes/fwmd-injection.tmLanguage.json',
    },
  ]);

  assert.deepEqual(pkg.contributes.customEditors, [
    {
      viewType: 'fwmd.liveEditor',
      displayName: 'FieldWorks Markdown Editor',
      priority: 'default',
      selector: [{ filenamePattern: '*.fw.md' }],
    },
    {
      viewType: 'fwmd.liveEditorMarkdown',
      displayName: 'FieldWorks Markdown Rich Text Editor',
      priority: 'option',
      selector: [{ filenamePattern: '*.md' }],
    },
  ]);

  const commandIds = pkg.contributes.commands.map((c) => c.command);
  assert.deepEqual(commandIds, [
    'fwmd.openLive',
    'fwmd.openText',
    'fwmd.toggleVernacular',
    'fwmd.toggleAnalysis',
    'fwmd.exitSpan',
    'fwmd.insertGloss',
  ]);
  const openLiveCmd = pkg.contributes.commands.find((c) => c.command === 'fwmd.openLive');
  assert.equal(openLiveCmd?.title, 'Edit file with Rich Text Editor');

  const openLivePalette = pkg.contributes.menus.commandPalette.find(
    (m) => m.command === 'fwmd.openLive',
  );
  assert.equal(
    openLivePalette?.when,
    'resourceLangId == markdown || resourceExtname == .md || resourceExtname == .fwmd',
  );

  assert.equal(pkg.contributes.configuration.properties['fwmd.fontSizeScales'].type, 'object');
  const ignoreCfg = pkg.contributes.configuration.properties['fwmd.ignoreSpellcheckSourcesInVernacular'];
  assert.equal(ignoreCfg.type, 'array');
  assert.deepEqual(ignoreCfg.default, ['cSpell']);
  const maxSizeCfg = pkg.contributes.configuration.properties['fwmd.maxRichEditorFileSizeKB'];
  assert.equal(maxSizeCfg.type, 'number');
  assert.equal(maxSizeCfg.minimum, 0);
  assert.equal(maxSizeCfg.default, 2048);
  assert.ok(Array.isArray(pkg.contributes.menus['editor/title']));
  assert.ok(Array.isArray(pkg.contributes.menus.commandPalette));
});

test('dist/webview.js and dist/webview.css are built and non-empty', () => {
  const jsPath = resolve(pkgDir, 'dist/webview.js');
  const cssPath = resolve(pkgDir, 'dist/webview.css');
  assert.equal(existsSync(jsPath), true);
  assert.equal(existsSync(cssPath), true);
  assert.ok(statSync(jsPath).size > 0);
  assert.ok(statSync(cssPath).size > 0);
});

test('fwmd-injection.tmLanguage.json is valid JSON with expected injection structure', () => {
  const grammarPath = resolve(pkgDir, 'syntaxes/fwmd-injection.tmLanguage.json');
  const grammar = JSON.parse(readFileSync(grammarPath, 'utf8'));
  assert.equal(grammar.scopeName, 'fwmd.injection');
  assert.equal(
    grammar.injectionSelector,
    'L:text.html.markdown -markup.inline.raw -markup.fenced_code.block -markup.raw.block',
  );
  for (const key of ['gloss-fence', 'fenced-div', 'span', 'attributes']) {
    assert.ok(grammar.repository[key], `missing repository rule ${key}`);
  }
  const glossBegin = new RegExp(grammar.repository['gloss-fence'].begin);
  assert.ok(glossBegin.test('```{.gloss}'));
  assert.ok(glossBegin.test('````{.gloss #ex1}'));
  assert.ok(glossBegin.test('~~~~{.gloss}'));
  assert.equal(existsSync(resolve(pkgDir, '.vscodeignore')), true);
});

test('the command that opens the text editor is named Edit Markdown, as in the editor', () => {
  const manifest = JSON.parse(readFileSync(resolve(pkgDir, 'package.json'), 'utf8'));
  const command = manifest.contributes.commands.find((c) => c.command === 'fwmd.openText');
  assert.equal(command.title, 'FieldWorks Markdown: Edit Markdown');
});
