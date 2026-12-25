import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { EditorView } from 'prosemirror-view';
import { parseFrontMatter } from 'markdown-it-fwmd/ws';
import { createFwmdEditorState, parseFwmd, setWritingSystemsMeta } from '../dist/index.js';
import {
  collectDeclaredFonts,
  DEFAULT_FONT_SAMPLE,
  fontNoticePlugin,
  isFontAvailable,
  primaryFontFamily,
} from '../dist/plugins/font-notice.js';
import { mountTestEditor } from './_dom-harness.mjs';

function makeMockCanvas(widthsByFont) {
  let currentFont = '';
  return {
    getContext(id) {
      if (id !== '2d') return null;
      return {
        get font() {
          return currentFont;
        },
        set font(value) {
          currentFont = value;
        },
        measureText(text) {
          const fn = widthsByFont[currentFont];
          const width = typeof fn === 'function' ? fn(text) : (fn ?? 100);
          return { width };
        },
      };
    },
  };
}

function withDom(fn) {
  const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', {
    url: 'http://localhost/',
  });
  const saved = { window: globalThis.window, document: globalThis.document };
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  try {
    return fn(dom);
  } finally {
    globalThis.window = saved.window;
    globalThis.document = saved.document;
    dom.window.close();
  }
}

test('primaryFontFamily parses quoted/comma fallback lists and skips generic CSS families', () => {
  assert.equal(primaryFontFamily('Scheherazade New'), 'Scheherazade New');
  assert.equal(primaryFontFamily('"Scheherazade New", serif'), 'Scheherazade New');
  assert.equal(primaryFontFamily("'Noto Serif Tamil', sans-serif"), 'Noto Serif Tamil');
  assert.equal(primaryFontFamily('serif, "Custom Script Font", sans-serif'), 'Custom Script Font');
  assert.equal(primaryFontFamily('"Font; Bad"'), 'Font Bad');

  for (const generic of [
    '',
    '   ',
    'serif',
    'sans-serif',
    'monospace',
    'cursive',
    'fantasy',
    'system-ui',
    'ui-serif',
    'ui-sans-serif',
    'ui-monospace',
    'emoji',
    'math',
    'fangsong',
    'serif, sans-serif, monospace',
  ]) {
    assert.equal(primaryFontFamily(generic), null, `expected null for "${generic}"`);
  }
});

test('isFontAvailable detects installed vs missing fonts via canvas width diff, FontFaceSet, and fails open in JSDOM', () => {
  // Missing font: all 3 baselines produce identical positive widths
  assert.equal(
    isFontAvailable('NoSuchFont', undefined, {
      fonts: null,
      createCanvas: () =>
        makeMockCanvas({
          '72px monospace': 200,
          '72px "NoSuchFont", monospace': 200,
          '72px sans-serif': 210,
          '72px "NoSuchFont", sans-serif': 210,
          '72px serif': 220,
          '72px "NoSuchFont", serif': 220,
        }),
    }),
    false,
  );

  // Installed font: differs by > 0.1 on at least one baseline
  assert.equal(
    isFontAvailable('RealFont', undefined, {
      fonts: null,
      createCanvas: () =>
        makeMockCanvas({
          '72px monospace': 200,
          '72px "RealFont", monospace': 200,
          '72px sans-serif': 210,
          '72px "RealFont", sans-serif': 215.5,
          '72px serif': 220,
          '72px "RealFont", serif': 220,
        }),
    }),
    true,
  );

  // Tiny sub-pixel noise <= 0.1 still counts as missing
  assert.equal(
    isFontAvailable('NoSuchFont', undefined, {
      fonts: null,
      createCanvas: () =>
        makeMockCanvas({
          '72px monospace': 200,
          '72px "NoSuchFont", monospace': 200.05,
          '72px sans-serif': 210,
          '72px "NoSuchFont", sans-serif': 209.95,
          '72px serif': 220,
          '72px "NoSuchFont", serif': 220.08,
        }),
    }),
    false,
  );

  // Script-specific sample text is included in measureText probe
  const seenSamples = [];
  assert.equal(
    isFontAvailable('Scheherazade New', 'كتاب جديد', {
      fonts: null,
      createCanvas: () =>
        makeMockCanvas({
          '72px monospace': (t) => {
            seenSamples.push(t);
            return 200;
          },
          '72px "Scheherazade New", monospace': (t) => (t.includes('كتاب') ? 240 : 200),
          '72px sans-serif': 210,
          '72px serif': 220,
        }),
    }),
    true,
  );
  assert.ok(seenSamples[0].startsWith(DEFAULT_FONT_SAMPLE));
  assert.ok(seenSamples[0].includes('كتابجديد'));
  assert.ok(!seenSamples[0].includes(' '));

  // Loaded FontFaceSet entry short-circuits as available even if canvas says missing
  assert.equal(
    isFontAvailable('WebLoadedFont', undefined, {
      fonts: [{ family: '"WebLoadedFont"', status: 'loaded' }],
      createCanvas: () =>
        makeMockCanvas({
          '72px monospace': 200,
          '72px "WebLoadedFont", monospace': 200,
          '72px sans-serif': 210,
          '72px "WebLoadedFont", sans-serif': 210,
          '72px serif': 220,
          '72px "WebLoadedFont", serif': 220,
        }),
    }),
    true,
  );

  // Unloaded FontFace does NOT short-circuit
  assert.equal(
    isFontAvailable('PendingFont', undefined, {
      fonts: [{ family: 'PendingFont', status: 'unloaded' }],
      createCanvas: () =>
        makeMockCanvas({
          '72px monospace': 200,
          '72px "PendingFont", monospace': 200,
          '72px sans-serif': 210,
          '72px "PendingFont", sans-serif': 210,
          '72px serif': 220,
          '72px "PendingFont", serif': 220,
        }),
    }),
    false,
  );

  // Generic families always return true
  assert.equal(
    isFontAvailable('serif', undefined, {
      fonts: null,
      createCanvas: () => {
        throw new Error('should not touch canvas for generic family');
      },
    }),
    true,
  );

  // Fail-open cases: null context, throwing context, 0 width, NaN width
  assert.equal(isFontAvailable('NoSuchFont', undefined, { fonts: null, createCanvas: () => null }), true);
  assert.equal(
    isFontAvailable('NoSuchFont', undefined, {
      fonts: null,
      createCanvas: () => ({
        getContext() {
          throw new Error('canvas blocked');
        },
      }),
    }),
    true,
  );
  assert.equal(
    isFontAvailable('NoSuchFont', undefined, {
      fonts: null,
      createCanvas: () =>
        makeMockCanvas({
          '72px monospace': 0,
          '72px "NoSuchFont", monospace': 0,
        }),
    }),
    true,
  );
  assert.equal(
    isFontAvailable('NoSuchFont', undefined, {
      fonts: null,
      createCanvas: () =>
        makeMockCanvas({
          '72px monospace': Number.NaN,
          '72px "NoSuchFont", monospace': Number.NaN,
        }),
    }),
    true,
  );
});

test('collectDeclaredFonts skips script defaults, generic families, and unused hostWs languages while front matter wins', () => {
  const src = [
    '---',
    'fwmd: 1',
    'vernacular: ta',
    'analysis: en',
    'writing-systems:',
    '  ar:',
    '    font: Amiri',
    '    direction: rtl',
    '  de:',
    '    font: serif',
    '---',
    '',
    'Text with [வணக்கம்]{.v}, [كتاب]{lang=ar}, and [bonjour]{lang=fr}.',
    '',
    '```{.gloss}',
    '\\tx வணக்கம்',
    '\\mb வணக்கம்',
    '\\ge hello',
    '\\ft A greeting.',
    '```',
    '',
    '::: {lang=es}',
    'hola mundo',
    ':::',
    '',
  ].join('\n');

  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const fmRaw = String(parsed.doc.child(0).attrs.raw || '');
  const meta = parseFrontMatter(fmRaw).frontMatter;

  const hostWs = {
    ar: { font: 'Should Lose To Front Matter', name: 'Host Arabic' },
    de: { font: 'Should Not Override Generic Serif' },
    fr: { font: 'Host French Font', name: 'Custom French' },
    es: { font: 'Host Spanish Font' },
    // Unused project writing systems must NOT be flagged:
    hi: { font: 'Unused Hindi Font' },
    my: { font: 'Unused Myanmar Font' },
    km: { font: 'Unused Khmer Font' },
  };

  // ta and en have no declared font, so their built-in SCRIPT_FONT defaults (Noto Serif Tamil / Charis SIL) must NOT appear.
  const declared = collectDeclaredFonts(parsed.doc, meta, hostWs);
  assert.deepEqual(
    declared.map((d) => ({ font: d.font, tag: d.tag, name: d.name })),
    [
      { font: 'Amiri', tag: 'ar', name: 'Host Arabic' },
      { font: 'Host French Font', tag: 'fr', name: 'Custom French' },
      { font: 'Host Spanish Font', tag: 'es', name: 'Spanish' },
    ],
  );
  assert.ok(declared[0].sample.includes('كتاب'));
  assert.ok(declared[1].sample.includes('bonjour'));
  assert.ok(declared[2].sample.includes('holamundo'));
});

test('collectDeclaredFonts deduplicates identical declared fonts across tags and reads gloss tier tags', () => {
  const src = [
    '---',
    'fwmd: 1',
    'vernacular: ta',
    'analysis: en',
    'writing-systems:',
    '  ta:',
    '    font: "Noto Serif Tamil", serif',
    '  ta-fonipa:',
    '    font: Noto Serif Tamil',
    '---',
    '',
    '```{.gloss}',
    '\\tx-ta வணக்கம்',
    '\\mb-ta வணக்கம்',
    '\\ge-fr bonjour',
    '\\ft-en greeting',
    '```',
    '',
  ].join('\n');

  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const meta = parseFrontMatter(String(parsed.doc.child(0).attrs.raw || '')).frontMatter;
  const declared = collectDeclaredFonts(parsed.doc, meta, {
    fr: { font: 'Missing French Gloss Font' },
  });

  assert.equal(declared.length, 2);
  assert.equal(declared[0].font, 'Noto Serif Tamil');
  assert.equal(declared[0].tag, 'ta');
  assert.equal(declared[0].name, 'Tamil, Tamil (IPA Phonetics)');
  assert.ok(declared[0].sample.includes('வணக்கம்'));
  assert.equal(declared[1].font, 'Missing French Gloss Font');
  assert.equal(declared[1].name, 'French');
  assert.ok(declared[1].sample.includes('bonjour'));
});

test('fontNoticePlugin renders one dismissible banner, deduplicates dismissals, and updates on hostWs change', () => {
  withDom((dom) => {
    const src = [
      '---',
      'fwmd: 1',
      'vernacular: ar',
      'analysis: en',
      'writing-systems:',
      '  ar:',
      '    font: Scheherazade New',
      '---',
      '',
      '[كتاب]{.v} [book]{.a}',
      '',
    ].join('\n');

    const parsed = parseFwmd(src);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;

    const host = dom.window.document.getElementById('host');
    const missing = new Set(['scheherazade new', 'late missing font']);
    const dismissed = new Set();
    const probes = [];

    const baseState = createFwmdEditorState(parsed.doc);
    const state = baseState.reconfigure({
      plugins: [
        ...baseState.plugins,
        fontNoticePlugin({
          dismissed,
          checkFont: (font, sample) => {
            probes.push({ font, sample });
            return !missing.has(font.toLowerCase());
          },
        }),
      ],
    });

    const view = new EditorView(host, { state });
    try {
      let notice = host.querySelector('.fwmd-font-notice');
      assert.ok(notice, 'expected missing font notice banner');
      assert.equal(notice.getAttribute('role'), 'status');
      assert.match(notice.textContent, /Missing font: "Scheherazade New" \(Arabic\) is not installed on this machine\./);
      assert.ok(probes.some((p) => p.font === 'Scheherazade New' && p.sample.includes('كتاب')));

      // Dismiss hides the notice and records the font key
      notice.querySelector('.fwmd-font-notice-dismiss').click();
      assert.equal(host.querySelector('.fwmd-font-notice'), null);
      assert.ok(dismissed.has('scheherazade new'));

      // Adding a new missing hostWs font shows only the new one (already-dismissed font stays hidden)
      view.dispatch(
        view.state.tr.setMeta(setWritingSystemsMeta, {
          en: { font: 'Late Missing Font' },
        }),
      );
      notice = host.querySelector('.fwmd-font-notice');
      assert.ok(notice, 'expected notice for newly declared missing hostWs font');
      assert.doesNotMatch(notice.textContent, /Scheherazade New/);
      assert.match(notice.textContent, /Missing font: "Late Missing Font" \(English\) is not installed on this machine\./);
    } finally {
      view.destroy();
    }
    assert.equal(host.querySelector('.fwmd-font-notice'), null);
  });
});

test('mounted editor inserts no .fwmd-font-notice in JSDOM (fail-open)', () => {
  const doc = [
    '---',
    'fwmd: 1',
    'vernacular: ar',
    'writing-systems:',
    '  ar:',
    '    font: NonExistentFont',
    '---',
    '',
    '[كتاب]{.v}',
    '',
  ].join('\n');

  const h = mountTestEditor(doc);
  try {
    assert.equal(h.container.querySelector('.fwmd-font-notice'), null);
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});
