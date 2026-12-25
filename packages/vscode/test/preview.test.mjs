import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import MarkdownIt from 'markdown-it';
import { loadTs, pkgDir } from './_load.mjs';

const { createFwmdMarkdownExtender } = loadTs('src/preview.ts');
const previewScript = readFileSync(resolve(pkgDir, 'media/fwmd-preview.js'), 'utf8');

test('ordinary markdown without fwmd: 1 is 100% untouched', () => {
  const plainMd = new MarkdownIt({ html: true });
  const extendedMd = new MarkdownIt({ html: true });
  const extend = createFwmdMarkdownExtender(() => ({
    en: { font: 'Should Not Apply' },
  }));
  extend(extendedMd);

  const sample = '---\ntitle: Ordinary\n---\n\nHere is [foo]{.bar} and # Heading {.cls}\n';
  assert.equal(extendedMd.render(sample), plainMd.render(sample));
  assert.ok(!extendedMd.render(sample).includes('<span'));
  assert.ok(extendedMd.render(sample).includes('title: Ordinary'));
});

test('fwmd: 1 renders dual fonts, RTL direction, and aligned gloss tables', () => {
  const md = new MarkdownIt({ html: true });
  createFwmdMarkdownExtender(() => undefined)(md);

  const doc = [
    '---',
    'fwmd: 1',
    'vernacular: ar',
    'analysis: en',
    'writing-systems:',
    '  ar:',
    '    font: Scheherazade New',
    '    direction: rtl',
    '  en:',
    '    font: Charis SIL',
    '    direction: ltr',
    '---',
    '',
    'The word [كتاب]{.v} means [book]{.a}.',
    '',
    '```{.gloss}',
    '\\tx كتاب',
    '\\mb كتاب',
    '\\ge book',
    '\\ft A book.',
    '```',
    '',
  ].join('\n');

  const html = md.render(doc);
  assert.match(html, /<span lang="ar" dir="rtl" style="font-family: 'Scheherazade New'">كتاب<\/span>/);
  assert.match(html, /<span lang="en" dir="ltr" style="font-family: 'Charis SIL'">book<\/span>/);
  assert.match(html, /<div class="example">/);
  assert.match(html, /<table class="gloss">/);
  assert.match(html, /<tr class="tx"><td lang="ar" dir="rtl" style="font-family: 'Scheherazade New'">كتاب<\/td><\/tr>/);
  assert.match(html, /<tr class="ge"><td lang="en" dir="ltr" style="font-family: 'Charis SIL'">book<\/td><\/tr>/);
  assert.match(html, /<tr class="ft">/);
});

test('writing-system overrides fill omitted properties while front matter wins', () => {
  const md = new MarkdownIt({ html: true });
  createFwmdMarkdownExtender((uri) =>
    uri === 'file:///guide.fw.md'
      ? {
          seh: { font: 'Andika', direction: 'ltr' },
          en: { font: 'Should Lose To Front Matter' },
        }
      : undefined,
  )(md);

  const doc = [
    '---',
    'fwmd: 1',
    'vernacular: seh',
    'analysis: en',
    'writing-systems:',
    '  en:',
    '    font: Gentium Plus',
    '---',
    '',
    '[nyumba]{.v} [house]{.a}',
    '',
  ].join('\n');

  const html = md.render(doc, { currentDocument: 'file:///guide.fw.md' });
  assert.match(html, /<span lang="seh" dir="ltr" style="font-family: 'Andika'">nyumba<\/span>/);
  assert.match(html, /<span lang="en" dir="ltr" style="font-family: 'Gentium Plus'">house<\/span>/);
});

test('preserves custom renderer rules like scroll-sync data-line with front matter offset', () => {
  const md = new MarkdownIt({ html: true });
  const origParaOpen =
    md.renderer.rules.paragraph_open ??
    ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));

  md.renderer.rules.paragraph_open = (tokens, idx, options, env, self) => {
    const tok = tokens[idx];
    if (tok.map) tok.attrSet('data-line', String(tok.map[0]));
    return origParaOpen(tokens, idx, options, env, self);
  };

  const extend = createFwmdMarkdownExtender(() => undefined);
  extend(md);
  extend(md); // idempotent

  const doc = [
    '---',
    'fwmd: 1',
    'vernacular: seh',
    '---',
    '',
    'Line five paragraph with [nyumba]{.v}.',
    '',
  ].join('\n');

  const html = md.render(doc);
  assert.match(html, /<p data-line="5">/);
  assert.match(html, /lang="seh"/);
});

test('forwards validateLink, normalizeLink, and normalizeLinkText to fwmdParser', () => {
  const md = new MarkdownIt({ html: true, linkify: true });
  md.validateLink = (url) => url.startsWith('https:') || url.startsWith('command:');
  md.normalizeLink = (url) => url.replace(/^custom:/, 'command:');
  md.normalizeLinkText = (text) => `[norm:${text}]`;
  createFwmdMarkdownExtender(() => undefined)(md);

  const doc = [
    '---',
    'fwmd: 1',
    '---',
    '',
    '[open](custom:fwmd.open) and https://example.org',
    '',
  ].join('\n');

  const html = md.render(doc);
  assert.match(html, /href="command:fwmd\.open"/);
  assert.match(html, />\[norm:https:\/\/example\.org\]</);
});

test('extractDocUri resolves documentUri, currentDocument (string/Uri-like), and missing env', () => {
  const seenUris = [];
  const md = new MarkdownIt({ html: true });
  createFwmdMarkdownExtender((uri) => {
    seenUris.push(uri);
    if (uri === 'file:///doc-uri.fw.md') return { seh: { font: 'DocUriFont' } };
    if (uri === 'file:///cur-str.fw.md') return { seh: { font: 'CurStrFont' } };
    if (uri === 'file:///cur-obj.fw.md') return { seh: { font: 'CurObjFont' } };
    return { seh: { font: 'FallbackFont' } };
  })(md);

  const doc = ['---', 'fwmd: 1', 'vernacular: seh', '---', '', '[w]{.v}', ''].join('\n');

  // documentUri takes precedence over currentDocument
  const h1 = md.render(doc, {
    documentUri: 'file:///doc-uri.fw.md',
    currentDocument: 'file:///cur-str.fw.md',
  });
  assert.match(h1, /font-family: 'DocUriFont'/);

  // currentDocument string
  const h2 = md.render(doc, { currentDocument: 'file:///cur-str.fw.md' });
  assert.match(h2, /font-family: 'CurStrFont'/);

  // currentDocument object with custom toString()
  const h3 = md.render(doc, { currentDocument: { toString: () => 'file:///cur-obj.fw.md' } });
  assert.match(h3, /font-family: 'CurObjFont'/);

  // currentDocument plain object ({}.toString() === '[object Object]') -> undefined
  const h4 = md.render(doc, { currentDocument: {} });
  assert.match(h4, /font-family: 'FallbackFont'/);

  // Missing / non-object env -> undefined
  md.render(doc);
  md.render(doc, null);

  assert.deepEqual(seenUris, [
    'file:///doc-uri.fw.md',
    'file:///cur-str.fw.md',
    'file:///cur-obj.fw.md',
    undefined,
    undefined,
    undefined,
  ]);
});

test('picks up dynamic writing-system override updates across renders', () => {
  let overrides = {
    SEH: { name: 'Sena', font: 'Andika', direction: 'ltr', keyboard: 'seh-k' },
  };
  const md = new MarkdownIt({ html: true });
  createFwmdMarkdownExtender(() => overrides)(md);

  const doc = ['---', 'fwmd: 1', 'vernacular: seh', '---', '', '[nyumba]{.v}', ''].join('\n');

  const html1 = md.render(doc, { documentUri: 'file:///dyn.fw.md' });
  assert.match(html1, /dir="ltr"/);
  assert.match(html1, /font-family: 'Andika'/);

  overrides = {
    seh: { font: 'Gentium Plus', direction: 'rtl' },
  };
  const html2 = md.render(doc, { documentUri: 'file:///dyn.fw.md' });
  assert.match(html2, /dir="rtl"/);
  assert.match(html2, /font-family: 'Gentium Plus'/);

  overrides = undefined;
  const html3 = md.render(doc, { documentUri: 'file:///dyn.fw.md' });
  assert.doesNotMatch(html3, /Gentium Plus/);
  assert.doesNotMatch(html3, /dir="rtl"/);
});

test('a companion entry applies to a near tag, below front matter', () => {
  const md = new MarkdownIt({ html: true });
  createFwmdMarkdownExtender(() => ({ ta: { font: 'Latha' }, seh: { font: 'From host' } }))(md);
  const doc = [
    '---', 'fwmd: 1', 'writing-systems:', '  seh-Latn:', '    font: From file', '---', '',
    '[a]{lang=ta-IN} [b]{lang=seh}', '',
  ].join('\n');
  const html = md.render(doc, {});
  assert.match(html, /lang="ta-IN"[^>]*font-family: 'Latha'/);
  assert.match(html, /lang="seh"[^>]*font-family: 'From file'/);
});

function extractDeclaredFonts(html) {
  const dom = new JSDOM(html);
  const el = dom.window.document.querySelector('.fwmd-declared-fonts[data-fonts]');
  const data = el ? JSON.parse(el.getAttribute('data-fonts')) : null;
  dom.window.close();
  return data;
}

test('declared fonts marker is omitted on ordinary markdown and fwmd docs without explicit fonts', () => {
  const md = new MarkdownIt({ html: true });
  createFwmdMarkdownExtender(() => ({ hi: { font: 'Unused Hindi Font' } }))(md);

  const ordinary = '---\ntitle: Plain\n---\n\nJust markdown.\n';
  assert.equal(md.render(ordinary).includes('fwmd-declared-fonts'), false);

  const defaultsOnly = '---\nfwmd: 1\nvernacular: ta\nanalysis: en\n---\n\n[வணக்கம்]{.v} [hello]{.a}\n';
  assert.equal(extractDeclaredFonts(md.render(defaultsOnly)), null);

  const genericOnly = [
    '---',
    'fwmd: 1',
    'vernacular: ar',
    'writing-systems:',
    '  ar:',
    '    font: serif',
    '---',
    '',
    '[كتاب]{.v}',
    '',
  ].join('\n');
  assert.equal(extractDeclaredFonts(md.render(genericOnly)), null);
});

test('declared fonts marker captures front-matter & used hostWs fonts, skips unused hostWs, and escapes HTML', () => {
  const md = new MarkdownIt({ html: true });
  createFwmdMarkdownExtender(() => ({
    ar: { font: 'Should Lose To Front Matter', name: 'Host Arabic' },
    fr: { font: '"Custom French", sans-serif', name: 'French Override' },
    de: { font: 'German Gloss Font' },
    hi: { font: 'Unused Hindi Font' },
    es: { font: 'Unused Spanish Font' },
  }))(md);

  const doc = [
    '---',
    'fwmd: 1',
    'vernacular: ta',
    'analysis: en',
    'writing-systems:',
    '  ar:',
    '    font: Scheherazade New',
    '  ta:',
    '    font: Bad"><script>',
    '    name: Tamil"<b>',
    '---',
    '',
    '[வணக்கம்]{.v} [كتاب]{lang=ar} [bonjour]{lang=fr}',
    '',
    '```{.gloss}',
    '\\tx-ta வணக்கம்',
    '\\mb-ta வணக்கம்',
    '\\ge-de hallo',
    '```',
    '',
  ].join('\n');

  const html = md.render(doc);
  assert.equal(html.includes('<script>'), false);
  assert.equal(html.includes('<b>'), false);
  const declared = extractDeclaredFonts(html);
  assert.deepEqual(declared, [
    { font: 'Badscript', tag: 'ta', name: 'Tamil"<b>' },
    { font: 'Scheherazade New', tag: 'ar', name: 'Host Arabic' },
    { font: 'Custom French', tag: 'fr', name: 'French Override' },
    { font: 'German Gloss Font', tag: 'de', name: 'German' },
  ]);
});

function runPreviewScript(html, options = {}) {
  const dom = new JSDOM(html, {
    url: 'http://localhost/',
    runScripts: 'dangerously',
  });
  if (options.canvasWidths) {
    dom.window.HTMLCanvasElement.prototype.getContext = function (id) {
      if (id !== '2d') return null;
      let currentFont = '';
      return {
        get font() {
          return currentFont;
        },
        set font(value) {
          currentFont = value;
        },
        measureText(text) {
          const entry = options.canvasWidths[currentFont];
          return { width: typeof entry === 'function' ? entry(text) : (entry ?? 200) };
        },
      };
    };
  }
  dom.window.eval(previewScript);
  return dom;
}

test('fwmd-preview.js shows one dismissible notice, remembers dismissal across updates, and fails open without canvas', () => {
  const md = new MarkdownIt({ html: true });
  createFwmdMarkdownExtender(() => ({
    fr: { font: 'InstalledFrench' },
  }))(md);

  const doc = [
    '---',
    'fwmd: 1',
    'vernacular: ar',
    'analysis: en',
    'writing-systems:',
    '  ar:',
    '    font: Scheherazade New',
    '---',
    '',
    '[كتاب]{.v} [bonjour]{lang=fr}',
    '',
  ].join('\n');
  const html = `<!doctype html><html><body>${md.render(doc)}</body></html>`;

  // Fail-open when canvas 2d is unavailable (default JSDOM)
  const failOpenDom = runPreviewScript(html);
  assert.equal(failOpenDom.window.document.querySelector('.fwmd-font-notice'), null);
  failOpenDom.window.close();

  // Ordinary markdown without marker shows nothing even with mock canvas
  const plainDom = runPreviewScript('<!doctype html><html><body><p>Plain</p></body></html>', {
    canvasWidths: { '72px monospace': 200, '72px sans-serif': 200, '72px serif': 200 },
  });
  assert.equal(plainDom.window.document.querySelector('.fwmd-font-notice'), null);
  plainDom.window.close();

  // Missing font shown, installed font not shown, dismiss persists across vscode.markdown.updateContent
  const dom = runPreviewScript(html, {
    canvasWidths: {
      '72px monospace': 200,
      '72px sans-serif': 210,
      '72px serif': 220,
      '72px "Scheherazade New", monospace': 200,
      '72px "Scheherazade New", sans-serif': 210,
      '72px "Scheherazade New", serif': 220,
      '72px "InstalledFrench", monospace': 200,
      '72px "InstalledFrench", sans-serif': 235,
      '72px "InstalledFrench", serif': 220,
    },
  });
  try {
    const notice = dom.window.document.querySelector('.fwmd-font-notice');
    assert.ok(notice, 'expected preview missing-font notice');
    assert.equal(notice.getAttribute('role'), 'status');
    assert.match(notice.textContent, /Missing font: "Scheherazade New" \(Arabic\) is not installed on this machine\./);
    assert.doesNotMatch(notice.textContent, /InstalledFrench/);

    notice.querySelector('.fwmd-font-notice-dismiss').click();
    assert.equal(dom.window.document.querySelector('.fwmd-font-notice'), null);

    // Re-trigger preview update event: dismissed font must stay hidden
    dom.window.dispatchEvent(new dom.window.Event('vscode.markdown.updateContent'));
    assert.equal(dom.window.document.querySelector('.fwmd-font-notice'), null);
  } finally {
    dom.window.close();
  }
});

test('declared fonts marker is omitted when html: false', () => {
  const md = new MarkdownIt({ html: false });
  createFwmdMarkdownExtender(() => undefined)(md);
  const doc = [
    '---',
    'fwmd: 1',
    'vernacular: ar',
    'writing-systems:',
    '  ar:',
    '    font: Scheherazade New',
    '---',
    '',
    '[كتاب]{.v}',
    '',
  ].join('\n');
  const html = md.render(doc);
  assert.equal(html.includes('fwmd-declared-fonts'), false);
});

test('declared fonts marker defers non-Latin fonts with no text yet and matches raw html lang attrs', () => {
  const md = new MarkdownIt({ html: true });
  createFwmdMarkdownExtender(() => undefined)(md);

  const emptyTa = [
    '---',
    'fwmd: 1',
    'vernacular: ta',
    'writing-systems:',
    '  ta:',
    '    font: TamilOnlyFont',
    '---',
    '',
    'Plain English paragraph with no Tamil yet.',
    '',
  ].join('\n');
  assert.equal(extractDeclaredFonts(md.render(emptyTa)), null);

  const withTa = [
    '---',
    'fwmd: 1',
    'vernacular: ta',
    'writing-systems:',
    '  ta:',
    '    font: TamilOnlyFont',
    '---',
    '',
    '<span lang=\'ta\'>வணக்கம்</span>',
    '',
  ].join('\n');
  assert.deepEqual(extractDeclaredFonts(md.render(withTa)), [
    { font: 'TamilOnlyFont', tag: 'ta', name: 'Tamil' },
  ]);
});
