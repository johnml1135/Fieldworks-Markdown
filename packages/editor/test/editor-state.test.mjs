import assert from 'node:assert/strict';
import test from 'node:test';

import { undo } from 'prosemirror-history';
import { EditorState, TextSelection } from 'prosemirror-state';
import {
  LineIndex,
  createFwmdEditor,
  createFwmdEditorState,
  createWsResolver,
  currentSourcePlugin,
  currentSourcePluginKey,
  diagnosticsPlugin,
  diagnosticsPluginKey,
  escapeCssFontName,
  exampleNumbersPlugin,
  exitWritingSystem,
  extractFwmdAttrs,
  formatAttrBlock,
  formatAttrValue,
  formatShortcut,
  fwmdSchema,
  getActiveWritingSystemFromState,
  getDiagnosticsAtPos,
  getExampleGroupNumber,
  getExampleNumber,
  insertGlossExample,
  isMacPlatform,
  parseFwmd,
  serializeFwmd,
  setCurrentSourceModeMeta,
  setDiagnosticsMeta,
  setIgnoreDiagnosticSourcesMeta,
  setWritingSystemsMeta,
  toDomFwmdAttrs,
  toggleWritingSystem,
  wsDecorationsPlugin,
  wsDecorationsPluginKey,
} from '@fwmd/editor';
import { computeOverlayPosition } from '../dist/plugins/floating-overlay.js';
import { CustomBlockNodeView } from '../dist/nodeviews/custom-block-nodeview.js';
import { FrontMatterNodeView } from '../dist/nodeviews/front-matter-nodeview.js';
import { GlossNodeView } from '../dist/nodeviews/gloss-nodeview.js';

function findTextOffset(doc, needle) {
  let found = -1;
  doc.descendants((node, pos) => {
    if (found >= 0) return false;
    if (node.isText && node.text) {
      const idx = node.text.indexOf(needle);
      if (idx >= 0) {
        found = pos + idx;
        return false;
      }
    }
    return true;
  });
  return found;
}

test('ws-resolve: front matter > host override > likely-script > script default, per property + fontSizeScale', () => {
  const meta = {
    fwmd: '1',
    vernacular: 'seh',
    analysis: 'en',
    'writing-systems': {
      SEH: { direction: 'ltr', name: 'Sena FM' },
    },
  };
  const hostWs = {
    seh: {
      name: 'Sena Host',
      font: 'Gentium Plus',
      direction: 'rtl',
      fontSizeScale: 1.25,
      keyboard: 'keyman:sena',
    },
    ar: {
      fontSizeScale: 1.35,
    },
  };

  const resolver = createWsResolver(meta, hostWs);
  const seh = resolver.resolve('seh');
  // Front matter wins for direction & name; host wins for font, fontSizeScale, keyboard
  assert.equal(seh.direction, 'ltr');
  assert.equal(seh.name, 'Sena FM');
  assert.equal(seh.font, 'Gentium Plus');
  assert.equal(seh.fontSizeScale, 1.25);
  assert.equal(seh.keyboard, 'keyman:sena');

  // Arabic resolves via langtags/script default + host fontSizeScale
  const ar = resolver.resolve('ar');
  assert.equal(ar.direction, 'rtl');
  assert.equal(ar.font, 'Scheherazade New');
  assert.equal(ar.fontSizeScale, 1.35);

  // Tamil resolves via likely-script -> Taml -> Noto Serif Tamil
  const ta = resolver.resolve('ta');
  assert.equal(ta.direction, 'ltr');
  assert.equal(ta.font, 'Noto Serif Tamil');

  // .v and .a resolve via meta.vernacular & meta.analysis, explicit dir beats all
  const viaV = resolver.resolveElement({ via: 'v', dir: 'rtl' });
  assert.equal(viaV.active?.lang, 'seh');
  assert.equal(viaV.active?.via, 'v');
  assert.equal(viaV.effectiveDir, 'rtl');

  const viaA = resolver.resolveElement({ via: 'a' });
  assert.equal(viaA.active?.lang, 'en');
  assert.equal(viaA.active?.via, 'a');
  assert.equal(viaA.effectiveDir, 'ltr');
});

test('commands & wsDecorationsPlugin: toggleWritingSystem, exitWritingSystem, insertGlossExample, active WS decoration', () => {
  const src = [
    '---',
    'fwmd: 1',
    'vernacular: seh',
    'analysis: en',
    '---',
    '',
    'See [ndapalita]{.v} and plain word.',
  ].join('\n');

  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  let state = EditorState.create({
    schema: fwmdSchema,
    doc: parsed.doc,
    plugins: [
      wsDecorationsPlugin({
        initialHostWs: { seh: { font: 'Gentium Plus', fontSizeScale: 1.2 } },
      }),
    ],
  });

  // Base decoration on [ndapalita]{.v}
  const vPos = findTextOffset(state.doc, 'ndapalita');
  const pluginState0 = wsDecorationsPluginKey.getState(state);
  assert.ok(pluginState0);
  const vDecos = pluginState0.decorations.find(vPos, vPos + 1);
  assert.ok(vDecos.length >= 1);

  // Move caret inside [ndapalita]{.v} -> activeInfo & .fwmd-ws-active
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, vPos + 2)));
  const active1 = getActiveWritingSystemFromState(state);
  assert.equal(active1?.lang, 'seh');
  assert.equal(active1?.via, 'v');
  assert.equal(active1?.font, 'Gentium Plus');
  const activeDecos1 = wsDecorationsPluginKey
    .getState(state)
    .decorations.find(vPos, vPos + 9)
    .filter((d) => d.type?.attrs?.class?.includes('fwmd-ws-active'));
  assert.equal(activeDecos1.length, 1);

  // exitWritingSystem clears storedMarks so active WS becomes null
  let didExit = false;
  exitWritingSystem()(state, (tr) => {
    state = state.apply(tr);
    didExit = true;
  });
  assert.equal(didExit, true);
  assert.equal(getActiveWritingSystemFromState(state), null);

  // Select "plain" and toggleWritingSystem({ lang: 'ar' })
  const plainPos = findTextOffset(state.doc, 'plain');
  state = state.apply(
    state.tr.setSelection(TextSelection.create(state.doc, plainPos, plainPos + 'plain'.length)),
  );
  toggleWritingSystem({ lang: 'ar' })(state, (tr) => {
    state = state.apply(tr);
  });
  const ser1 = serializeFwmd(state.doc, parsed);
  assert.ok(ser1.markdown.includes('[plain]{lang=ar}'));

  // Toggle same again -> removes ws mark
  toggleWritingSystem({ lang: 'ar' })(state, (tr) => {
    state = state.apply(tr);
  });
  const ser2 = serializeFwmd(state.doc, parsed);
  assert.ok(ser2.markdown.includes('and plain word.'));

  // Update host WS via setWritingSystemsMeta
  state = state.apply(state.tr.setMeta(setWritingSystemsMeta, { seh: { font: 'Charis SIL' } }));
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, vPos + 2)));
  assert.equal(getActiveWritingSystemFromState(state)?.font, 'Charis SIL');

  // insertGlossExample inserts a valid gloss_block using front-matter defaults
  insertGlossExample()(state, (tr) => {
    state = state.apply(tr);
  });
  const ser3 = serializeFwmd(state.doc, parsed);
  assert.ok(ser3.markdown.includes('```{.gloss}\n\\tx-seh  word\n\\mb-seh  word\n\\ge-en   gloss'));
});

test('example-numbers plugin: numbers top-level (1), groups (2a)/(2b), skips invalid, renumbers on delete', () => {
  const src = [
    '```{.gloss #g1}',
    '\\tx-seh  mwana',
    "\\ft-en   'child'",
    '```',
    '',
    '```{.gloss #g-bad}',
    'not a valid gloss',
    '```',
    '',
    '::: {.example #grp}',
    '',
    '```{.gloss #g2a}',
    '\\tx-seh  bukhu',
    '```',
    '',
    '```{.gloss #g2b-bad}',
    '\\mb-seh  x',
    '```',
    '',
    '```{.gloss #g2b}',
    '\\tx-seh  izolo',
    '```',
    '',
    ':::',
    '',
    '::: {.example #grp-empty}',
    '',
    '```{.gloss #g-only-bad}',
    'bad',
    '```',
    '',
    ':::',
    '',
    '```{.gloss #g3}',
    '\\tx-seh  msika',
    '```',
  ].join('\n');

  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  let state = EditorState.create({
    schema: fwmdSchema,
    doc: parsed.doc,
    plugins: [exampleNumbersPlugin()],
  });

  const glossPositions = [];
  const divPositions = [];
  state.doc.descendants((node, pos) => {
    if (node.type.name === 'gloss_block') glossPositions.push({ id: node.attrs.id, pos, node });
    if (node.type.name === 'fenced_div') divPositions.push({ id: node.attrs.id, pos, node });
  });

  const byId = Object.fromEntries(glossPositions.map((g) => [g.id, g.pos]));
  const divById = Object.fromEntries(divPositions.map((d) => [d.id, d.pos]));

  assert.equal(getExampleNumber(state, byId.g1), '(1)');
  assert.equal(getExampleNumber(state, byId['g-bad']), null);
  assert.equal(getExampleGroupNumber(state, divById.grp), '(2)');
  assert.equal(getExampleNumber(state, byId.g2a), '(2a)');
  assert.equal(getExampleNumber(state, byId['g2b-bad']), null);
  assert.equal(getExampleNumber(state, byId.g2b), '(2b)');
  assert.equal(getExampleGroupNumber(state, divById['grp-empty']), null);
  assert.equal(getExampleNumber(state, byId['g-only-bad']), null);
  assert.equal(getExampleNumber(state, byId.g3), '(3)');

  // Delete g1 -> grp becomes (1), g2a becomes (1a), g2b becomes (1b), g3 becomes (2)
  state = state.apply(state.tr.delete(byId.g1, byId.g1 + glossPositions[0].node.nodeSize));
  const afterPos = {};
  state.doc.descendants((node, pos) => {
    if (node.type.name === 'gloss_block' && node.attrs.id) afterPos[node.attrs.id] = pos;
  });
  assert.equal(getExampleNumber(state, afterPos.g2a), '(1a)');
  assert.equal(getExampleNumber(state, afterPos.g2b), '(1b)');
  assert.equal(getExampleNumber(state, afterPos.g3), '(2)');
});

test('diagnostics plugin: maps MD offsets via SourceMap, tracks edits via tr.mapping, drops stale versions', () => {
  const src = [
    'First paragraph here.',
    '',
    'Second paragraph with [badtag]{lang=q q} and [word]{lang=xyz}.',
  ].join('\n');

  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  let state = EditorState.create({
    schema: fwmdSchema,
    doc: parsed.doc,
    plugins: [diagnosticsPlugin()],
  });

  const mdFrom = src.indexOf('word');
  const mdTo = mdFrom + 'word'.length;

  state = state.apply(
    state.tr.setMeta(setDiagnosticsMeta, {
      version: 2,
      sourceMap: parsed.sourceMap,
      diagnostics: [
        {
          code: 'fwmd.ws.undeclared',
          severity: 'warning',
          message: 'Undeclared writing system xyz',
          from: mdFrom,
          to: mdTo,
        },
      ],
    }),
  );

  const initialPm = findTextOffset(state.doc, 'word');
  const found0 = getDiagnosticsAtPos(state, initialPm, initialPm + 4);
  assert.equal(found0.length, 1);
  assert.equal(found0[0].from, initialPm);
  assert.equal(found0[0].to, initialPm + 4);

  // Edit in First paragraph: insert 10 chars -> squiggle shifts forward by 10 via tr.mapping
  const editPos = findTextOffset(state.doc, 'paragraph');
  state = state.apply(state.tr.insertText('edited ', editPos, editPos));
  const shiftedPm = findTextOffset(state.doc, 'word');
  assert.equal(shiftedPm, initialPm + 7);
  const found1 = getDiagnosticsAtPos(state, shiftedPm, shiftedPm + 4);
  assert.equal(found1.length, 1);
  assert.equal(found1[0].from, shiftedPm);
  assert.equal(found1[0].to, shiftedPm + 4);

  // Stale version (1 < 2) must be dropped, keeping existing mapped diagnostics intact
  state = state.apply(
    state.tr.setMeta(setDiagnosticsMeta, {
      version: 1,
      sourceMap: parsed.sourceMap,
      diagnostics: [],
    }),
  );
  assert.equal(diagnosticsPluginKey.getState(state)?.version, 2);
  assert.equal(getDiagnosticsAtPos(state, shiftedPm, shiftedPm + 4).length, 1);
});

test('regression 1: SourceMap mdToPm / mdRangeToPm inside front_matter and gloss_block never spills to next block or EOF', () => {
  const src = [
    '---',
    'fwmd: 1',
    'vernacular: seh',
    '---',
    '',
    'Paragraph before.',
    '',
    '```{.gloss #g1}',
    '\\tx-seh  ndapalita',
    '\\mb-seh  nda- pa- lit -a',
    '\\ge-en   1SG- PST- buy -FV',
    '```',
    '',
    '::: {.example #grp}',
    '',
    '```{.gloss #g2a}',
    '\\tx-seh  mwana',
    '```',
    '',
    ':::',
    '',
    '```{.gloss #g-eof}',
    '\\tx-seh  bukhu',
    '\\mb-seh  bukhu',
    '\\ge-en   book',
    '```',
  ].join('\n');

  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  const sm = parsed.sourceMap;
  const fmPm = 0; // front_matter at pos 0, nodeSize 1
  const fmVern = src.indexOf('vernacular: seh');
  assert.equal(sm.mdToPm(fmVern), fmPm);
  assert.deepEqual(sm.mdRangeToPm(fmVern, fmVern + 'vernacular'.length), {
    from: fmPm,
    to: fmPm + 1,
  });

  let g1Pm = -1;
  let g2aPm = -1;
  let gEofPm = -1;
  parsed.doc.descendants((node, pos) => {
    if (node.type.name === 'gloss_block') {
      if (node.attrs.id === 'g1') g1Pm = pos;
      if (node.attrs.id === 'g2a') g2aPm = pos;
      if (node.attrs.id === 'g-eof') gEofPm = pos;
    }
  });
  assert.ok(g1Pm > 0 && g2aPm > g1Pm && gEofPm > g2aPm);

  // Inside middle gloss_block \mb tier -> must map to g1Pm (not g1Pm + 1 = next paragraph/div)
  const g1Mb = src.indexOf('\\mb-seh  nda-');
  assert.equal(sm.mdToPm(g1Mb), g1Pm);
  assert.deepEqual(sm.mdRangeToPm(g1Mb, g1Mb + 7), { from: g1Pm, to: g1Pm + 1 });

  // Inside nested gloss_block in .example fenced_div -> must map to g2aPm
  const g2aTx = src.indexOf('\\tx-seh  mwana');
  assert.equal(sm.mdToPm(g2aTx), g2aPm);
  assert.deepEqual(sm.mdRangeToPm(g2aTx, g2aTx + 7), { from: g2aPm, to: g2aPm + 1 });

  // Inside EOF gloss_block -> must map to gEofPm (never EOF = doc.content.size)
  const gEofGe = src.indexOf('\\ge-en   book');
  assert.equal(sm.mdToPm(gEofGe), gEofPm);
  assert.ok(sm.mdToPm(gEofGe) < parsed.doc.content.size);
  assert.deepEqual(sm.mdRangeToPm(gEofGe, gEofGe + 6), {
    from: gEofPm,
    to: gEofPm + 1,
  });
});

function createFakeDom() {
  class FakeClassList {
    constructor(el) {
      this.el = el;
      this.set = new Set();
    }
    _sync() {
      this.el._className = [...this.set].join(' ');
    }
    add(...names) {
      for (const n of names) if (n) this.set.add(n);
      this._sync();
    }
    remove(...names) {
      for (const n of names) this.set.delete(n);
      this._sync();
    }
    toggle(name, force) {
      if (force === undefined) {
        if (this.set.has(name)) this.set.delete(name);
        else this.set.add(name);
      } else if (force) {
        this.set.add(name);
      } else {
        this.set.delete(name);
      }
      this._sync();
    }
    contains(name) {
      return this.set.has(name);
    }
  }

  class FakeElement {
    constructor(tagName, ownerDocument) {
      this.tagName = tagName.toUpperCase();
      this.ownerDocument = ownerDocument;
      this.children = [];
      this.parentNode = null;
      this.style = {};
      this.attrs = {};
      this._className = '';
      this.classList = new FakeClassList(this);
      this.hidden = false;
      this.readOnly = false;
      this.contentEditable = 'inherit';
      this.value = '';
      this._textContent = '';
      this.title = '';
      this.spellcheck = false;
      this.rows = 0;
      this.type = '';
      this.tabIndex = 0;
      this.listeners = new Map();
    }
    get className() {
      return this._className;
    }
    set className(val) {
      this._className = val;
      this.classList.set = new Set(String(val).split(/\s+/).filter(Boolean));
    }
    get textContent() {
      if (this.children.length > 0) {
        return this.children.map((c) => c.textContent).join('');
      }
      return this._textContent;
    }
    set textContent(val) {
      this.children = [];
      this._textContent = String(val ?? '');
    }
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    remove() {
      if (this.parentNode) {
        this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
        this.parentNode = null;
      }
    }
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    }
    getAttribute(k) {
      return this.attrs[k] ?? null;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (list) this.listeners.set(type, list.filter((f) => f !== fn));
    }
    contains(other) {
      if (!other) return false;
      if (other === this) return true;
      return this.children.some((c) => c.contains(other));
    }
    querySelectorAll(selector) {
      const cls = selector.startsWith('.') ? selector.slice(1) : null;
      const out = [];
      const walk = (el) => {
        for (const c of el.children) {
          if (cls && c.classList.contains(cls)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
  }

  const doc = {
    activeElement: null,
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    getSelection() {
      return null;
    },
  };
  doc.body = doc.createElement('body');
  return doc;
}

test('regression 2: setEditable(false) updates NodeViews via listener contract and guards applyEdits / updateBody', () => {
  const doc = createFakeDom();
  const src = [
    '---',
    'fwmd: 1',
    'vernacular: seh',
    'analysis: en',
    '---',
    '',
    '```{.gloss #g1}',
    '\\tx-seh  ndapalita',
    '\\mb-seh  nda-pa-lit-a',
    '\\ge-en   1SG-PST-buy-FV',
    '```',
    '',
    '```motif-query',
    'SELECT * FROM lexicon',
    '```',
  ].join('\n');

  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  const state = createFwmdEditorState(parsed.doc);
  const dispatches = [];
  const fakeView = {
    dom: { ownerDocument: doc },
    state,
    dispatch(tr) {
      dispatches.push(tr);
      fakeView.state = fakeView.state.apply(tr);
    },
  };

  let editable = true;
  const listeners = new Set();
  const subscribeEditable = (cb) => {
    listeners.add(cb);
    return () => listeners.delete(cb);
  };
  const setEditableFlag = (next) => {
    editable = next;
    for (const cb of listeners) cb();
  };

  let fmNode;
  let fmPos = -1;
  let glossNode;
  let glossPos = -1;
  let codeNode;
  let codePos = -1;
  state.doc.descendants((node, pos) => {
    if (node.type.name === 'front_matter') { fmNode = node; fmPos = pos; }
    if (node.type.name === 'gloss_block') { glossNode = node; glossPos = pos; }
    if (node.type.name === 'code_block') { codeNode = node; codePos = pos; }
  });

  const fmNv = new FrontMatterNodeView(fmNode, fakeView, () => fmPos, () => editable, subscribeEditable);
  const glossNv = new GlossNodeView(
    glossNode,
    fakeView,
    () => glossPos,
    {},
    () => editable,
    [],
    subscribeEditable,
  );

  const customUpdates = [];
  let capturedUpdateBody;
  const customNv = new CustomBlockNodeView(
    codeNode,
    fakeView,
    () => codePos,
    {
      renderCustomBlock(ctx) {
        capturedUpdateBody = ctx.updateBody;
        customUpdates.push(ctx.editable);
        return {
          dom: doc.createElement('div'),
          update(_body, nextEditable) {
            customUpdates.push(nextEditable);
          },
        };
      },
    },
    () => editable,
    subscribeEditable,
  );

  assert.equal(listeners.size, 3);
  assert.equal(fmNv.dom.querySelectorAll('.fwmd-fm-textarea')[0].readOnly, false);
  assert.equal(glossNv.dom.querySelectorAll('.fwmd-gloss-raw-toggle')[0].hidden, false);
  assert.ok(glossNv.dom.querySelectorAll('.fwmd-flex-cell-input').every((c) => c.contentEditable === 'true'));

  // Flip to read-only via listener (no ProseMirror doc change)
  setEditableFlag(false);
  assert.equal(fmNv.dom.querySelectorAll('.fwmd-fm-textarea')[0].readOnly, true);
  assert.equal(glossNv.dom.querySelectorAll('.fwmd-gloss-raw-toggle')[0].hidden, true);
  assert.ok(glossNv.dom.querySelectorAll('.fwmd-flex-cell-input').every((c) => c.contentEditable === 'false'));
  assert.deepEqual(customUpdates, [true, false]);

  // CustomBlockNodeView updateBody is ignored when read-only
  const beforeDispatches = dispatches.length;
  capturedUpdateBody('MUTATED');
  assert.equal(dispatches.length, beforeDispatches);

  // Destroy unsubscribes cleanly
  fmNv.destroy();
  glossNv.destroy();
  customNv.destroy();
  assert.equal(listeners.size, 0);

  // FwmdEditor.applyEdits guard when editable: false (using conflict path that avoids DOM EditorView)
  let changeCalls = 0;
  const roEditor = createFwmdEditor(doc.createElement('div'), '<<<<<<< HEAD\na\n=======\nb\n>>>>>>> c\n', {
    editable: false,
    onError() {},
    onChange() {
      changeCalls++;
    },
  });
  roEditor.applyEdits([{ from: 0, to: 100, insert: 'clean text' }]);
  assert.equal(changeCalls, 0);
  assert.ok(roEditor.getText().includes('<<<<<<< HEAD'));
  roEditor.destroy();
});

test('regression 3: editing a fenced_div preserves fwmd-ws-div on an adjacent fenced_div', () => {
  const src = [
    '::: {lang=ar dir=rtl}',
    '',
    'First div text.',
    '',
    ':::',
    '',
    '::: {lang=seh}',
    '',
    'Second div text.',
    '',
    ':::',
  ].join('\n');

  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  let state = EditorState.create({
    schema: fwmdSchema,
    doc: parsed.doc,
    plugins: [wsDecorationsPlugin()],
  });

  const firstDiv = state.doc.child(0);
  const firstDivEnd = firstDiv.nodeSize;

  // Edit inside the second fenced_div
  const editPos = findTextOffset(state.doc, 'Second');
  assert.ok(editPos > firstDivEnd);
  state = state.apply(state.tr.insertText('Edited ', editPos, editPos));

  const decos = wsDecorationsPluginKey.getState(state).decorations;
  const firstDivDecos = decos
    .find(0, firstDivEnd)
    .filter((d) => d.from === 0 && d.to === firstDivEnd && d.type?.attrs?.class?.includes('fwmd-ws-div'));
  assert.equal(firstDivDecos.length, 1);
  assert.equal(firstDivDecos[0].type.attrs.lang, 'ar');
  assert.equal(firstDivDecos[0].type.attrs.dir, 'rtl');
});

test("regression 4: font-family CSS escaping strips what could leave the font name", () => {
  assert.equal(escapeCssFontName("Foo\\Bar'Baz"), 'FooBarBaz');
  assert.equal(escapeCssFontName("X';color:red\f\u0000</style>"), 'Xcolor:red/style');
  assert.equal(escapeCssFontName('Noto Sans Tamil'), 'Noto Sans Tamil');

  const src = 'Text [word]{lang=seh}.';
  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  const state = EditorState.create({
    schema: fwmdSchema,
    doc: parsed.doc,
    plugins: [
      wsDecorationsPlugin({
        initialHostWs: { seh: { font: "Charis\\Test'Font" } },
      }),
    ],
  });

  const wPos = findTextOffset(state.doc, 'word');
  const decos = wsDecorationsPluginKey.getState(state).decorations.find(wPos, wPos + 4);
  assert.equal(decos.length, 1);
  assert.ok(decos[0].type.attrs.style.includes("font-family: 'CharisTestFont'"));
});

test('regression 5: external setText resets history state so undo returns false and cannot revert onto synced text', () => {
  const initial = 'Alpha paragraph.';
  const synced = 'Synced external paragraph.';
  const p1 = parseFwmd(initial);
  const p2 = parseFwmd(synced);
  assert.equal(p1.ok, true);
  assert.equal(p2.ok, true);
  if (!p1.ok || !p2.ok) return;

  // Edit at boundary pos 1 (inside paragraph starting at 0)
  let state = createFwmdEditorState(p1.doc);
  state = state.apply(state.tr.insertText('Edited ', 1, 1));
  assert.equal(state.doc.textContent, 'Edited Alpha paragraph.');
  assert.equal(undo(state), true);

  // External setText replaces EditorState via createFwmdEditorState(p2.doc)
  const resetState = createFwmdEditorState(p2.doc);
  assert.equal(undo(resetState), false);
  assert.equal(resetState.doc.textContent, 'Synced external paragraph.');
});

test('regression 6: ws-decorations with cursor inside .v/.a/lang= survives repeated metadata transactions without null crash', () => {
  const src = [
    '---',
    'fwmd: 1',
    'vernacular: ta',
    'analysis: en',
    '---',
    '',
    'Text [vword]{.v} and [aword]{.a} and [arab]{lang=ar}.',
  ].join('\n');

  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  let state = createFwmdEditorState(parsed.doc, {
    withUiPlugins: true,
    isEditable: () => true,
  });

  for (const word of ['vword', 'aword', 'arab']) {
    const pos = findTextOffset(state.doc, word) + 1;
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos)));
    const activeBefore = wsDecorationsPluginKey.getState(state).activeInfo;
    assert.ok(activeBefore, `expected activeInfo inside ${word}`);

    // Dispatch metadata-only transactions (like Rich <-> Current mode switches)
    state = state.apply(state.tr.setMeta(setCurrentSourceModeMeta, 'current'));
    state = state.apply(state.tr.setMeta(setCurrentSourceModeMeta, 'rich'));
    state = state.apply(state.tr.setMeta(setCurrentSourceModeMeta, 'current'));
    state = state.apply(state.tr.setMeta(setCurrentSourceModeMeta, 'rich'));

    const activeAfter = wsDecorationsPluginKey.getState(state).activeInfo;
    assert.deepEqual(activeAfter, activeBefore);
    assert.equal(
      wsDecorationsPluginKey.getState(state).activeDecorations.every(Boolean),
      true,
    );
  }
});

test('regression 7: current-source falls back to first body block when cursor starts on front_matter', () => {
  const src = ['---', 'fwmd: 1', 'vernacular: ta', '---', '', 'Body paragraph.'].join('\n');
  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  let state = createFwmdEditorState(parsed.doc, {
    withUiPlugins: false,
  });
  state = state.reconfigure({
    plugins: [
      ...state.plugins,
      currentSourcePlugin({
        initialMode: 'rich',
        isEditable: () => true,
        getSerialized: () => parsed,
      }),
    ],
  });

  // Selection starts at pos 0 (front_matter)
  state = state.apply(state.tr.setMeta(setCurrentSourceModeMeta, 'current'));
  const ps = currentSourcePluginKey.getState(state);
  assert.equal(ps?.activeBlock?.index, 1);
  assert.equal(ps?.activeBlock?.node.textContent, 'Body paragraph.');
});

test('diagnosticsPlugin suppresses cSpell in vernacular/gloss/front-matter/non-analysis spans while keeping English prose and Vern spell/fwmd', () => {
  const src = [
    '---',
    'fwmd: 1',
    'vernacular: ta',
    'analysis: en',
    '---',
    '',
    'English teh typo and marked [உலகத்தை]{.v} and bare உலகத்தை word.',
    '',
    '```{.gloss #g1}',
    '\\tx-ta  உலகத்தை',
    '\\mb-ta  உலகத்-தை',
    '\\ge-en  world-ACC',
    '```',
    '',
    '::: {lang=ta}',
    '',
    'தமிழ் உரை.',
    '',
    ':::',
  ].join('\n');

  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  let state = createFwmdEditorState(parsed.doc, {
    ignoreDiagnosticSourcesInVernacular: ['cSpell'],
  });

  const mdRangeFor = (needle, occurrence = 1) => {
    let idx = -1;
    let from = 0;
    for (let k = 0; k < occurrence; k++) {
      idx = src.indexOf(needle, from);
      assert.ok(idx >= 0, `expected "${needle}" (#${occurrence}) in src`);
      from = idx + needle.length;
    }
    return { from: idx, to: idx + needle.length };
  };

  const rTypo = mdRangeFor('teh');
  const rMarkedTa = mdRangeFor('உலகத்தை', 1);
  const rBareTa = mdRangeFor('உலகத்தை', 2);
  const rGloss = mdRangeFor('உலகத்-தை');
  const rFm = mdRangeFor('vernacular: ta');
  const rDivTa = mdRangeFor('தமிழ்');

  const diags = [
    { id: 'c1', severity: 'info', message: '"teh": Unknown word.', source: 'cSpell', ...rTypo },
    { id: 'c2', severity: 'info', message: '"உலகத்தை": Unknown word.', source: 'cSpell', ...rMarkedTa },
    { id: 'c3', severity: 'info', message: '"உலகத்தை": Unknown word.', source: 'cSpell', ...rBareTa },
    { id: 'c4', severity: 'info', message: '"உலகத்-தை": Unknown word.', source: 'cSpell', ...rGloss },
    { id: 'c5', severity: 'info', message: '"vernacular": Unknown word.', source: 'cSpell', ...rFm },
    { id: 'c6', severity: 'info', message: '"தமிழ்": Unknown word.', source: 'cSpell', ...rDivTa },
    { id: 'v1', severity: 'warning', message: 'Check Tamil spelling.', source: 'Vern spell', ...rMarkedTa },
    {
      id: 'f1',
      severity: 'error',
      code: 'fwmd.lang.invalid-tag',
      message: 'Bad tag.',
      source: 'fwmd',
      ...rMarkedTa,
    },
  ];

  state = state.apply(
    state.tr.setMeta(setDiagnosticsMeta, {
      diagnostics: diags,
      version: 1,
      sourceMap: parsed.sourceMap,
    }),
  );

  const activeIds = () =>
    diagnosticsPluginKey
      .getState(state)
      .decorations.find()
      .map((d) => d.spec?.diagnostic?.id)
      .sort();

  assert.deepEqual(
    activeIds(),
    ['c1', 'f1', 'v1'],
    'cSpell must stay on English typo (c1) and be suppressed on vernacular/gloss/front_matter/div/bare Tamil; Vern spell & fwmd never suppressed',
  );

  // Verify getDiagnosticsAtPos on [உலகத்தை]{.v} omits cSpell and keeps Vern spell + fwmd
  const markedPm = parsed.sourceMap.mdRangeToPm(rMarkedTa.from, rMarkedTa.to);
  const atMarked = getDiagnosticsAtPos(state, markedPm.from, markedPm.to).map(
    (d) => d.diagnostic.id,
  );
  assert.deepEqual(atMarked.sort(), ['f1', 'v1']);

  // Live config update: disabling suppression restores cSpell squiggles cleanly
  state = state.apply(state.tr.setMeta(setIgnoreDiagnosticSourcesMeta, []));
  // Not c5: a finding about a word of the front matter does not mark the whole block (#61).
  assert.deepEqual(activeIds(), ['c1', 'c2', 'c3', 'c4', 'c6', 'f1', 'v1']);

  // Re-enabling (case-insensitive) suppresses them again
  state = state.apply(state.tr.setMeta(setIgnoreDiagnosticSourcesMeta, ['CSPELL']));
  assert.deepEqual(activeIds(), ['c1', 'f1', 'v1']);
});

test('serialize: whitespace-in-mark normalization and nested .v + strong + em + strike + special chars', () => {
  const dummyPrev = parseFwmd('placeholder');
  assert.equal(dummyPrev.ok, true);
  if (!dummyPrev.ok) return;

  // 1. Leading/trailing spaces inside em/strong/strike move outside delimiters; whitespace-only bold drops delimiters
  const wsDoc = fwmdSchema.node('doc', null, [
    fwmdSchema.node('paragraph', null, [
      fwmdSchema.text('a'),
      fwmdSchema.text(' bold ', [fwmdSchema.marks.strong.create()]),
      fwmdSchema.text('b'),
      fwmdSchema.text(' italic ', [fwmdSchema.marks.em.create()]),
      fwmdSchema.text('c'),
      fwmdSchema.text(' strike ', [fwmdSchema.marks.strike.create()]),
      fwmdSchema.text('d'),
      fwmdSchema.text('   ', [fwmdSchema.marks.strong.create()]),
      fwmdSchema.text('e'),
    ]),
  ]);
  const wsSer = serializeFwmd(wsDoc, dummyPrev);
  assert.equal(wsSer.markdown, 'a **bold** b *italic* c ~~strike~~ d   e');
  const wsReparsed = parseFwmd(wsSer.markdown);
  assert.equal(wsReparsed.ok, true);
  if (wsReparsed.ok) {
    assert.equal(wsReparsed.doc.textContent, 'a bold b italic c strike d   e');
  }

  // 2. Nested .v + bold + italic + strike + special chars *_`[]~~\| in paragraph and table cell
  const specialText = '*_`[]~~\\|';
  const nestedMarks = [
    fwmdSchema.marks.ws.create({ via: 'v' }),
    fwmdSchema.marks.strong.create(),
    fwmdSchema.marks.em.create(),
    fwmdSchema.marks.strike.create(),
  ];
  const nestedDoc = fwmdSchema.node('doc', null, [
    fwmdSchema.node('paragraph', null, [fwmdSchema.text(specialText, nestedMarks)]),
    fwmdSchema.node('table', null, [
      fwmdSchema.node('table_row', null, [
        fwmdSchema.node('table_header', null, [
          fwmdSchema.node('paragraph', null, [fwmdSchema.text(specialText, nestedMarks)]),
        ]),
      ]),
    ]),
  ]);
  const nestedSer = serializeFwmd(nestedDoc, dummyPrev);
  const nestedReparsed = parseFwmd(nestedSer.markdown);
  assert.equal(nestedReparsed.ok, true);
  if (!nestedReparsed.ok) return;

  const p0 = nestedReparsed.doc.child(0);
  assert.equal(p0.textContent, specialText);
  const p0Marks = p0.firstChild.marks.map((m) => m.type.name).sort();
  assert.deepEqual(p0Marks, ['em', 'strike', 'strong', 'ws']);

  const cellPara = nestedReparsed.doc.child(1).child(0).child(0).child(0);
  assert.equal(cellPara.textContent, specialText);
  const cellMarks = cellPara.firstChild.marks.map((m) => m.type.name).sort();
  assert.deepEqual(cellMarks, ['em', 'strike', 'strong', 'ws']);
});

test('serialize: editing inside fenced_div, blockquote, bullet_list, or table keeps sibling blocks byte-identical with minimal blockChanges', () => {
  const fmBlock = [
    '---',
    '# preserve comment',
    'fwmd: 1',
    'vernacular: ta',
    '---',
  ].join('\n');
  const headingBlock = '# Heading  with   custom *spacing*  {#h1}';
  const untouchedDiv = '::: {.aside}\n\nUntouched _emphasis_ and   spaces.\n\n:::';
  const editableDiv = '::: {.note}\n\nDiv target _one_.\n\nDiv sibling *two*.\n\n:::';
  const quoteBlock = '> Quote   first.\n> Quote   second.';
  const listBlock = '* Bullet   one\n* Bullet   two';
  const tableBlock = '| ColA   | ColB |\n| :---   | ---: |\n| cell1  | cell2 |';
  const tailBlock = 'Trailing __underscores__ untouched.';

  const src = [
    fmBlock,
    headingBlock,
    untouchedDiv,
    editableDiv,
    quoteBlock,
    listBlock,
    tableBlock,
    tailBlock,
  ].join('\n\n');

  const p0 = parseFwmd(src);
  assert.equal(p0.ok, true);
  if (!p0.ok) return;

  const allBlocks = [
    { key: 'fm', text: fmBlock },
    { key: 'heading', text: headingBlock },
    { key: 'untouchedDiv', text: untouchedDiv },
    { key: 'editableDiv', text: editableDiv },
    { key: 'quote', text: quoteBlock },
    { key: 'list', text: listBlock },
    { key: 'table', text: tableBlock },
    { key: 'tail', text: tailBlock },
  ];

  const applyChanges = (text, changes) => {
    let out = text;
    for (const c of [...changes].sort((a, b) => b.from - a.from)) {
      out = out.slice(0, c.from) + c.insert + out.slice(c.to);
    }
    return out;
  };

  const cases = [
    { targetKey: 'editableDiv', needle: 'Div target' },
    { targetKey: 'quote', needle: 'Quote   first' },
    { targetKey: 'list', needle: 'Bullet   one' },
    { targetKey: 'table', needle: 'cell1' },
  ];

  for (const { targetKey, needle } of cases) {
    const state = createFwmdEditorState(p0.doc);
    const pos = findTextOffset(state.doc, needle);
    assert.ok(pos >= 0, `Expected "${needle}"`);
    const next = state.apply(state.tr.insertText('EDITED_', pos, pos));
    const ser = serializeFwmd(next.doc, p0);

    assert.equal(ser.blockChanges.length, 1, `${targetKey}: expected 1 minimal blockChange`);
    assert.equal(
      applyChanges(src, ser.blockChanges),
      ser.markdown,
      `${targetKey}: applying blockChanges must reproduce serialized markdown`,
    );

    const targetStart = src.indexOf(allBlocks.find((b) => b.key === targetKey).text);
    const targetEnd = targetStart + allBlocks.find((b) => b.key === targetKey).text.length;
    assert.ok(
      ser.blockChanges[0].from >= targetStart && ser.blockChanges[0].to <= targetEnd,
      `${targetKey}: blockChange [${ser.blockChanges[0].from}, ${ser.blockChanges[0].to}] must stay inside [${targetStart}, ${targetEnd}]`,
    );

    for (const blk of allBlocks) {
      if (blk.key === targetKey) continue;
      assert.ok(
        ser.markdown.includes(blk.text),
        `${targetKey}: untouched sibling block "${blk.key}" must remain byte-for-byte identical`,
      );
    }
  }
});

test('SourceMap: aligns escaped punctuation, HTML entities, blockquote breaks, padded code spans, and containers', () => {
  const src = [
    'A \\*star\\* and \\[brack\\] and pipe\\|end &amp; &mdash; &#x2014; tail',
    '',
    '> first',
    '> second  ',
    '> third\\',
    '> fourth',
    '',
    'Before ` code ` and `` `tick` `` after',
    '',
    '::: {.note}',
    '',
    'Inside div word.',
    '',
    ':::',
    '',
    '| H1 | H2 |',
    '| --- | --- |',
    '| cellA | cellB |',
    '',
    '```{.gloss #g1}',
    '\\tx  kata',
    '\\mb  kata',
    '\\ge  word',
    '```',
  ].join('\n');

  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  const sm = parsed.sourceMap;

  // Text tokens after/inside escaped punctuation, entities, blockquote breaks, padded code spans, fenced_div, table
  for (const needle of [
    'star',
    'brack',
    'pipe',
    'tail',
    'first',
    'second',
    'third',
    'fourth',
    'code',
    'tick',
    'after',
    'Inside div',
    'div word',
    'cellA',
    'cellB',
  ]) {
    const mdFrom = src.indexOf(needle);
    const mdTo = mdFrom + needle.length;
    const pmRange = sm.mdRangeToPm(mdFrom, mdTo);
    assert.equal(parsed.doc.textBetween(pmRange.from, pmRange.to, '\n', ' '), needle, `mdRangeToPm "${needle}"`);
    assert.deepEqual(sm.pmRangeToMd(pmRange.from, pmRange.to), { from: mdFrom, to: mdTo }, `pmRangeToMd "${needle}"`);
  }

  // Forward mdRangeToPm on non-1:1 escapes, entities, and breaks
  const escStarFrom = src.indexOf('\\*');
  const escStarPm = sm.mdRangeToPm(escStarFrom, escStarFrom + 2);
  assert.equal(parsed.doc.textBetween(escStarPm.from, escStarPm.to), '*');

  const ampFrom = src.indexOf('&amp;');
  const ampPm = sm.mdRangeToPm(ampFrom, ampFrom + 5);
  assert.equal(parsed.doc.textBetween(ampPm.from, ampPm.to), '&');

  const mdashFrom = src.indexOf('&mdash;');
  const mdashPm = sm.mdRangeToPm(mdashFrom, mdashFrom + 7);
  assert.equal(parsed.doc.textBetween(mdashPm.from, mdashPm.to), '\u2014');

  const hexFrom = src.indexOf('&#x2014;');
  const hexPm = sm.mdRangeToPm(hexFrom, hexFrom + 8);
  assert.equal(parsed.doc.textBetween(hexPm.from, hexPm.to), '\u2014');

  // gloss_block atom mapping in both directions
  let glossPos = -1;
  parsed.doc.descendants((node, pos) => {
    if (node.type.name === 'gloss_block') {
      glossPos = pos;
      return false;
    }
    return true;
  });
  assert.ok(glossPos > 0);
  const glossStartMd = src.indexOf('```{.gloss #g1}');
  const glossEndMd = src.length;
  const kataFrom = src.indexOf('kata');
  assert.deepEqual(sm.mdRangeToPm(kataFrom, kataFrom + 4), { from: glossPos, to: glossPos + 1 });
  assert.deepEqual(sm.pmRangeToMd(glossPos, glossPos + 1), { from: glossStartMd, to: glossEndMd });
});

test('SourceMap: pmRangeToMd maps full Markdown span of escaped punctuation, HTML entities, and blockquote breaks', () => {
  const src = [
    'A \\*star\\* and \\[brack\\] and pipe\\|end &amp; &mdash; &#x2014; tail',
    '',
    '> first',
    '> second  ',
    '> third\\',
    '> fourth',
  ].join('\n');

  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  const sm = parsed.sourceMap;

  const assertFullRoundTrip = (mdSnippet, fromIndex = 0) => {
    const mdFrom = src.indexOf(mdSnippet, fromIndex);
    assert.ok(mdFrom >= 0, `Expected ${mdSnippet}`);
    const mdTo = mdFrom + mdSnippet.length;
    const pmRange = sm.mdRangeToPm(mdFrom, mdTo);
    assert.deepEqual(
      sm.pmRangeToMd(pmRange.from, pmRange.to),
      { from: mdFrom, to: mdTo },
      `pmRangeToMd must cover full Markdown span for ${JSON.stringify(mdSnippet)}`,
    );
  };

  assertFullRoundTrip('\\*');
  assertFullRoundTrip('\\[');
  assertFullRoundTrip('\\|');
  assertFullRoundTrip('&amp;');
  assertFullRoundTrip('&mdash;');
  assertFullRoundTrip('&#x2014;');
  assertFullRoundTrip('\n> ', src.indexOf('first'));
  assertFullRoundTrip('  \n> ');
  assertFullRoundTrip('\\\n> ');
});

test('computeOverlayPosition: below/above auto-flip, viewport clamping, and small/zero-size anchors', () => {
  const viewport = { width: 800, height: 600 };
  const overlay = { width: 200, height: 120 };

  // 1. Default below placement when space is available
  assert.deepEqual(
    computeOverlayPosition({ left: 100, top: 50, width: 80, height: 20 }, overlay, viewport),
    { left: 100, top: 74, placement: 'below' },
  );

  // 2. Auto-flip above when overflowing bottom and space above fits
  assert.deepEqual(
    computeOverlayPosition({ left: 100, top: 500, bottom: 520, width: 80, height: 20 }, overlay, viewport),
    { left: 100, top: 376, placement: 'above' },
  );

  // 3. Respects autoFlip: false (stays below, clamped to viewport bottom - padding - height)
  assert.deepEqual(
    computeOverlayPosition(
      { left: 100, top: 500, bottom: 520, width: 80, height: 20 },
      overlay,
      viewport,
      { autoFlip: false },
    ),
    { left: 100, top: 472, placement: 'below' },
  );

  // 4. When both sides overflow, picks the side with larger available space
  assert.deepEqual(
    computeOverlayPosition({ left: 50, top: 140, bottom: 160, width: 40, height: 20 }, { width: 100, height: 150 }, { width: 400, height: 250 }),
    { left: 50, top: 8, placement: 'above' },
  );

  // 5. Auto-flip below when placement is 'above' and overflowing top
  assert.deepEqual(
    computeOverlayPosition(
      { left: 100, top: 40, bottom: 60, width: 80, height: 20 },
      overlay,
      viewport,
      { placement: 'above' },
    ),
    { left: 100, top: 64, placement: 'below' },
  );

  // 6. Keeps 'above' when space above fits
  assert.deepEqual(
    computeOverlayPosition(
      { left: 100, top: 300, bottom: 320, width: 80, height: 20 },
      overlay,
      viewport,
      { placement: 'above' },
    ),
    { left: 100, top: 176, placement: 'above' },
  );

  // 7. Horizontal left/right clamping within viewport (start & center align, plus narrow viewport)
  assert.deepEqual(
    computeOverlayPosition({ left: 750, top: 50, width: 40, height: 20 }, overlay, viewport),
    { left: 592, top: 74, placement: 'below' },
  );
  assert.deepEqual(
    computeOverlayPosition({ left: -20, top: 50, width: 30, height: 20 }, overlay, viewport),
    { left: 8, top: 74, placement: 'below' },
  );
  assert.deepEqual(
    computeOverlayPosition(
      { left: 10, top: 50, width: 20, height: 20 },
      overlay,
      viewport,
      { align: 'center' },
    ),
    { left: 8, top: 74, placement: 'below' },
  );
  assert.deepEqual(
    computeOverlayPosition(
      { left: 780, top: 50, width: 20, height: 20 },
      overlay,
      viewport,
      { align: 'center' },
    ),
    { left: 592, top: 74, placement: 'below' },
  );
  assert.deepEqual(
    computeOverlayPosition({ left: 60, top: 40, width: 10, height: 10 }, { width: 220, height: 140 }, { width: 150, height: 100 }),
    { left: 8, top: 8, placement: 'below' },
  );

  // 8. Small / zero-size / omitted-dimension anchors
  assert.deepEqual(
    computeOverlayPosition({ left: 300, top: 100, width: 0, height: 0 }, overlay, viewport, { align: 'center' }),
    { left: 200, top: 104, placement: 'below' },
  );
  assert.deepEqual(
    computeOverlayPosition({ left: 120, top: 100 }, overlay, viewport),
    { left: 120, top: 104, placement: 'below' },
  );
  assert.deepEqual(
    computeOverlayPosition({ left: 200, top: 100, width: 2, height: 1 }, overlay, viewport, { align: 'center' }),
    { left: 101, top: 105, placement: 'below' },
  );
});

test('attrs & lines edge cases: quoting/escaping, duplicates, mixed EOLs, empty lines, and line/col conversions', () => {
  // attrs.ts: formatAttrValue & formatAttrBlock
  assert.equal(formatAttrValue('plain_tag-1'), 'plain_tag-1');
  assert.equal(formatAttrValue(''), '""');
  assert.equal(formatAttrValue('hello world'), '"hello world"');
  // readers take a quoted value's backslash as itself and read no `\"`
  assert.equal(formatAttrValue('say "hi"'), '"say &quot;hi&quot;"');
  assert.equal(formatAttrValue('a\\b "c" &amp;'), '"a\\b &quot;c&quot; &amp;amp;"');
  assert.equal(formatAttrValue("it's"), '"it\'s"');
  assert.equal(formatAttrValue('k=v'), '"k=v"');
  assert.equal(formatAttrValue('a}b'), '"a}b"');
  // only ASCII letters, digits and - _ . : # / may be bare (R-L0-1)
  assert.equal(formatAttrValue('a/b.c:#d'), 'a/b.c:#d');
  assert.equal(formatAttrValue('50%'), '"50%"');
  assert.equal(formatAttrValue('R&D'), '"R&D"');

  assert.equal(formatAttrBlock({}), '');
  assert.equal(
    formatAttrBlock({
      id: 'ex1',
      classes: ['note', 'note', 'aside'],
      via: 'v',
      lang: 'en US',
      dir: 'ltr',
      guid: 'g-1',
      extraAttrs: [
        ['data-note', 'say "hi"'],
        ['data-note', 'two words'],
      ],
    }),
    '{#ex1 .note .note .aside .v lang="en US" dir=ltr guid=g-1 data-note="say &quot;hi&quot;" data-note="two words"}',
  );

  // attrs.ts: extractFwmdAttrs & toDomFwmdAttrs
  const extracted = extractFwmdAttrs([
    ['id', 'first'],
    ['id', 'second'],
    ['class', 'v dup  dup  tag'],
    ['note', 'quoted "value" \\ here'],
    ['note', 'second note'],
  ]);
  assert.deepEqual(extracted, {
    id: 'second',
    classes: ['dup', 'dup', 'tag'],
    lang: null,
    via: 'v',
    dir: null,
    guid: null,
    extraAttrs: [
      ['note', 'quoted "value" \\ here'],
      ['note', 'second note'],
    ],
  });

  // Conflicting .v + .a or explicit lang disables via and keeps classes intact
  const bothVia = extractFwmdAttrs([['class', 'v a extra']]);
  assert.equal(bothVia.via, null);
  assert.deepEqual(bothVia.classes, ['v', 'a', 'extra']);

  const withExplicitLang = extractFwmdAttrs([
    ['class', 'v'],
    ['lang', 'seh'],
  ]);
  assert.equal(withExplicitLang.via, null);
  assert.equal(withExplicitLang.lang, 'seh');
  assert.deepEqual(withExplicitLang.classes, ['v']);

  // withGuid and omit
  const guidExtracted = extractFwmdAttrs(
    [
      ['guid', '1234'],
      ['lang', 'ta'],
      ['dir', 'ltr'],
      ['skip', 'x'],
      ['keep', 'a b'],
    ],
    { withGuid: true, omit: ['skip'] },
  );
  assert.equal(guidExtracted.guid, '1234');
  assert.equal(guidExtracted.lang, null);
  assert.equal(guidExtracted.dir, null);
  assert.deepEqual(guidExtracted.extraAttrs, [['keep', 'a b']]);

  assert.deepEqual(
    toDomFwmdAttrs(
      {
        id: 'id1',
        classes: ['dup', 'dup'],
        via: 'v',
        lang: 'ta',
        dir: 'ltr',
        guid: 'g1',
        extraAttrs: [
          ['note', 'a "b"'],
          ['data-raw', '1'],
          ['aria-label', 'two words'],
        ],
      },
      'base',
    ),
    {
      class: 'base dup dup fwmd-v',
      'data-via': 'v',
      id: 'id1',
      lang: 'ta',
      dir: 'ltr',
      style: 'unicode-bidi: isolate',
      'data-guid': 'g1',
      'data-note': 'a "b"',
      'data-raw': '1',
      'aria-label': 'two words',
    },
  );

  // parseFwmd + serializeFwmd with quoted spaces and duplicate classes/attrs
  const attrDoc = parseFwmd('[word]{.foo .foo data-x="a b" data-y="c" data-y="d"}');
  assert.equal(attrDoc.ok, true);
  if (attrDoc.ok) {
    const mark = attrDoc.doc.child(0).firstChild.marks[0];
    assert.deepEqual(mark.attrs.classes, ['foo']);
    assert.deepEqual(mark.attrs.extraAttrs, [
      ['data-x', 'a b'],
      ['data-y', 'd'],
    ]);
  }

  // lines.ts: mixed \r\n / \n / bare \r, empty lines, BOM, and line/col conversions
  const mixed = 'ab\r\ncd\nef\rgh\r\n\r\nij';
  const li = LineIndex.fromOriginal(mixed);
  assert.equal(li.eol, '\r\n');
  assert.equal(li.hasBom, false);
  // Bare \r is preserved in norm, while \r\n becomes \n
  assert.equal(li.norm, 'ab\ncd\nef\rgh\n\nij');

  for (let nOff = 0; nOff <= li.normLength; nOff++) {
    const oOff = li.normToOrig(nOff);
    assert.equal(li.origToNorm(oOff), nOff, `round-trip norm->orig->norm at ${nOff}`);
  }
  // Inside the first \r\n pair (index 3 is \n of \r\n): origToNorm clamps to end of line 0 (norm offset 2)
  assert.equal(li.origToNorm(3), 2);
  // Line 3 is "ef\rgh" starting at orig offset 7
  assert.deepEqual(li.offsetToLineChar(7), { line: 2, character: 0 });
  assert.deepEqual(li.offsetToLineChar(10), { line: 2, character: 3 }); // after bare \r
  assert.equal(li.lineCharToOffset(2, 3), 10);
  // Empty line 4 (between \r\n at 12..14 and \r\n at 14..16)
  assert.deepEqual(li.offsetToLineChar(14), { line: 3, character: 0 });
  assert.equal(li.lineCharToOffset(3, 5), 14);
  // Out-of-bounds clamping on lineCharToOffset and offsetToLineChar
  assert.deepEqual(li.offsetToLineChar(-10), { line: 0, character: 0 });
  assert.deepEqual(li.offsetToLineChar(999), { line: 4, character: 2 });
  assert.equal(li.lineCharToOffset(-1, -5), 0);
  assert.equal(li.lineCharToOffset(99, 99), mixed.length);

  // Empty string, single/consecutive empty lines, trailing newline, and BOM-only
  const emptyLi = LineIndex.fromOriginal('');
  assert.equal(emptyLi.normLength, 0);
  assert.deepEqual(emptyLi.offsetToLineChar(0), { line: 0, character: 0 });
  assert.equal(emptyLi.lineCharToOffset(0, 0), 0);
  assert.equal(emptyLi.normToOrig(0), 0);
  assert.equal(emptyLi.origToNorm(0), 0);

  const blanksLi = LineIndex.fromOriginal('\r\n\r\n');
  assert.equal(blanksLi.norm, '\n\n');
  assert.deepEqual(blanksLi.offsetToLineChar(0), { line: 0, character: 0 });
  assert.deepEqual(blanksLi.offsetToLineChar(2), { line: 1, character: 0 });
  assert.deepEqual(blanksLi.offsetToLineChar(4), { line: 2, character: 0 });
  assert.equal(blanksLi.lineCharToOffset(2, 0), 4);

  const bomLi = LineIndex.fromOriginal('\uFEFFone\r\ntwo\n');
  assert.equal(bomLi.hasBom, true);
  assert.equal(bomLi.origToNorm(0), 0);
  assert.equal(bomLi.origToNorm(1), 0);
  assert.equal(bomLi.normToOrig(0), 1);
  assert.equal(bomLi.normToOrig(4), 6); // 't' of 'two'
  assert.deepEqual(bomLi.offsetToLineChar(6), { line: 1, character: 0 });
  assert.equal(bomLi.lineCharToOffset(1, 3), 9);

  const fromNorm = LineIndex.fromNormalized('one\ntwo\n', true, '\r\n');
  assert.equal(fromNorm.origLength, '\uFEFFone\r\ntwo\r\n'.length);
  assert.equal(fromNorm.normToOrig(4), 6);
});

test('example-numbers plugin: nested .example fenced_div numbering, invalid gloss skipping, and renumbering on delete', () => {
  const src = [
    '```{.gloss #top1}',
    '\\tx-seh  mwana',
    '```',
    '',
    ':::: {.example #outer}',
    '',
    '```{.gloss #o1}',
    '\\tx-seh  bukhu',
    '```',
    '',
    '```{.gloss #o-bad}',
    'invalid gloss block',
    '```',
    '',
    '::: {.example #inner}',
    '',
    '```{.gloss #i1}',
    '\\tx-seh  izolo',
    '```',
    '',
    '```{.gloss #i-bad}',
    '\\mb-seh  only-morphemes',
    '```',
    '',
    '```{.gloss #i2}',
    '\\tx-seh  msika',
    '```',
    '',
    ':::',
    '',
    '```{.gloss #o2}',
    '\\tx-seh  nyumba',
    '```',
    '',
    '::::',
    '',
    ':::: {.example #outer-empty}',
    '',
    '::: {.example #inner-only}',
    '',
    '```{.gloss #i3}',
    '\\tx-seh  madzi',
    '```',
    '',
    ':::',
    '',
    '::::',
    '',
    '```{.gloss #top2}',
    '\\tx-seh  moto',
    '```',
  ].join('\n');

  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  let state = EditorState.create({
    schema: fwmdSchema,
    doc: parsed.doc,
    plugins: [exampleNumbersPlugin()],
  });

  const collectPositions = (doc) => {
    const gloss = {};
    const divs = {};
    doc.descendants((node, pos) => {
      if (node.type.name === 'gloss_block' && node.attrs.id) {
        gloss[node.attrs.id] = { pos, node };
      }
      if (node.type.name === 'fenced_div' && node.attrs.id) {
        divs[node.attrs.id] = { pos, node };
      }
    });
    return { gloss, divs };
  };

  let { gloss, divs } = collectPositions(state.doc);
  assert.equal(getExampleNumber(state, gloss.top1.pos), '(1)');
  assert.equal(getExampleGroupNumber(state, divs.outer.pos), '(2)');
  assert.equal(getExampleNumber(state, gloss.o1.pos), '(2a)');
  assert.equal(getExampleNumber(state, gloss['o-bad'].pos), null);
  assert.equal(getExampleNumber(state, gloss.o2.pos), '(2b)');
  assert.equal(getExampleGroupNumber(state, divs.inner.pos), '(3)');
  assert.equal(getExampleNumber(state, gloss.i1.pos), '(3a)');
  assert.equal(getExampleNumber(state, gloss['i-bad'].pos), null);
  assert.equal(getExampleNumber(state, gloss.i2.pos), '(3b)');
  assert.equal(getExampleGroupNumber(state, divs['outer-empty'].pos), null);
  assert.equal(getExampleGroupNumber(state, divs['inner-only'].pos), '(4)');
  assert.equal(getExampleNumber(state, gloss.i3.pos), '(4a)');
  assert.equal(getExampleNumber(state, gloss.top2.pos), '(5)');

  // Delete #i1 inside nested #inner -> #i2 renumbers to (3a); outer & siblings unchanged
  state = state.apply(state.tr.delete(gloss.i1.pos, gloss.i1.pos + gloss.i1.node.nodeSize));
  ({ gloss, divs } = collectPositions(state.doc));
  assert.equal(getExampleNumber(state, gloss.top1.pos), '(1)');
  assert.equal(getExampleGroupNumber(state, divs.outer.pos), '(2)');
  assert.equal(getExampleNumber(state, gloss.o1.pos), '(2a)');
  assert.equal(getExampleNumber(state, gloss.o2.pos), '(2b)');
  assert.equal(getExampleGroupNumber(state, divs.inner.pos), '(3)');
  assert.equal(getExampleNumber(state, gloss['i-bad'].pos), null);
  assert.equal(getExampleNumber(state, gloss.i2.pos), '(3a)');
  assert.equal(getExampleGroupNumber(state, divs['inner-only'].pos), '(4)');
  assert.equal(getExampleNumber(state, gloss.i3.pos), '(4a)');
  assert.equal(getExampleNumber(state, gloss.top2.pos), '(5)');

  // Delete #o1 and #o2 from #outer -> #outer loses its group number, #inner promotes to (2)
  state = state.apply(state.tr.delete(gloss.o2.pos, gloss.o2.pos + gloss.o2.node.nodeSize));
  ({ gloss, divs } = collectPositions(state.doc));
  state = state.apply(state.tr.delete(gloss.o1.pos, gloss.o1.pos + gloss.o1.node.nodeSize));
  ({ gloss, divs } = collectPositions(state.doc));
  assert.equal(getExampleNumber(state, gloss.top1.pos), '(1)');
  assert.equal(getExampleGroupNumber(state, divs.outer.pos), null);
  assert.equal(getExampleGroupNumber(state, divs.inner.pos), '(2)');
  assert.equal(getExampleNumber(state, gloss.i2.pos), '(2a)');
  assert.equal(getExampleGroupNumber(state, divs['inner-only'].pos), '(3)');
  assert.equal(getExampleNumber(state, gloss.i3.pos), '(3a)');
  assert.equal(getExampleNumber(state, gloss.top2.pos), '(4)');
});

test('SourceMap: aligns 1-3 space indented and blockquoted fenced code blocks cleanly', () => {
  const src = [
    '  ```js',
    '  const alpha = 1;',
    '  const beta = 2;',
    '  ```',
    '',
    '   ~~~ts',
    '   let gamma = 3;',
    '   let delta = 4;',
    '   ~~~',
    '',
    '  ```txt',
    'unindented line',
    '  ```',
    '',
    '> ```js',
    '> const quoted1 = 1;',
    '> const quoted2 = 2;',
    '> ```',
    '>',
    '> after quote code',
    '',
    '> > ```',
    '> > nested1',
    '> > nested2',
    '> > ```',
    '',
    '    indented1',
    '    indented2',
  ].join('\n');

  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  for (const needle of [
    'const alpha = 1;',
    'const beta = 2;',
    'let gamma = 3;',
    'let delta = 4;',
    'unindented line',
    'const quoted1 = 1;',
    'const quoted2 = 2;',
    'after quote code',
    'nested1',
    'nested2',
    'indented1',
    'indented2',
  ]) {
    const mdStart = src.indexOf(needle);
    assert.ok(mdStart >= 0, `expected "${needle}" in src`);
    const pmStart = parsed.sourceMap.mdToPm(mdStart);
    const pmEnd = parsed.sourceMap.mdToPm(mdStart + needle.length);
    assert.equal(
      parsed.doc.textBetween(pmStart, pmEnd),
      needle,
      `mdToPm must map "${needle}" accurately`,
    );
    assert.equal(parsed.sourceMap.pmToMd(pmStart), mdStart, `pmToMd start for "${needle}"`);
    assert.equal(
      parsed.sourceMap.pmToMd(pmEnd),
      mdStart + needle.length,
      `pmToMd end for "${needle}"`,
    );
  }
});

test('shortcut.ts: formatShortcut & isMacPlatform handle Mac, iPad, non-Mac, and missing navigator', () => {
  const origDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { platform: 'MacIntel', userAgent: 'Mozilla/5.0' },
    });
    assert.equal(isMacPlatform(), true);
    assert.equal(formatShortcut('Mod+Alt+1'), '⌘+Alt+1');

    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { platform: '', userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0)' },
    });
    assert.equal(isMacPlatform(), true);
    assert.equal(formatShortcut('Mod+Shift+G'), '⌘+Shift+G');

    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { platform: 'Win32', userAgent: 'Windows' },
    });
    assert.equal(isMacPlatform(), false);
    assert.equal(formatShortcut('Mod+B'), 'Ctrl+B');

    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: undefined,
    });
    assert.equal(isMacPlatform(), false);
    assert.equal(formatShortcut('Mod+Z'), 'Ctrl+Z');
  } finally {
    if (origDesc) {
      Object.defineProperty(globalThis, 'navigator', origDesc);
    } else {
      delete globalThis.navigator;
    }
  }
});

test('diagnostics plugin: covers error/warning/info severities, point/atom/cross-block ranges, and suppression options', () => {
  // Empty doc handles diagnostics safely without throwing
  const emptyParsed = parseFwmd('');
  assert.equal(emptyParsed.ok, true);
  if (emptyParsed.ok) {
    let emptyState = EditorState.create({
      schema: fwmdSchema,
      doc: emptyParsed.doc,
      plugins: [diagnosticsPlugin({ ignoreDiagnosticSourcesInVernacular: ['cSpell'] })],
    });
    emptyState = emptyState.apply(
      emptyState.tr.setMeta(setDiagnosticsMeta, {
        version: 1,
        sourceMap: emptyParsed.sourceMap,
        diagnostics: [{ from: 0, to: 0, message: 'empty point', severity: 'error' }],
      }),
    );
    assert.ok(emptyState);
  }

  const src = [
    '---',
    'fwmd: 1',
    'vernacular: ta',
    'analysis: en',
    '---',
    '',
    'Alpha beta.',
    '',
    'Gamma [தமிழ்]{.v}.',
    '',
    '```{.gloss #g1}',
    '\\tx-ta  வீடு',
    '```',
  ].join('\n');

  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  let state = EditorState.create({
    schema: fwmdSchema,
    doc: parsed.doc,
    plugins: [
      wsDecorationsPlugin(),
      diagnosticsPlugin({ ignoreDiagnosticSourcesInVernacular: ['cSpell'] }),
    ],
  });

  const fmStart = 0;
  const alphaStart = src.indexOf('Alpha');
  const betaEnd = src.indexOf('beta.') + 'beta.'.length;
  const glossStart = src.indexOf('```{.gloss');
  const tamilWordStart = src.indexOf('தமிழ்');

  state = state.apply(
    state.tr.setMeta(setDiagnosticsMeta, {
      version: 1,
      sourceMap: parsed.sourceMap,
      diagnostics: [
        { from: fmStart, to: fmStart + 3, message: 'fm error', severity: 'error' },
        { from: alphaStart, to: alphaStart, message: 'point start', severity: 'warning' },
        { from: betaEnd, to: betaEnd, message: 'point end', severity: 'info' },
        {
          from: alphaStart,
          to: glossStart + 5,
          message: 'cross block warning',
          severity: 'warning',
        },
        { from: glossStart + 2, to: glossStart + 4, message: 'gloss err', severity: 'error' },
        {
          from: tamilWordStart,
          to: tamilWordStart + 'தமிழ்'.length,
          message: 'suppressed cSpell',
          severity: 'info',
          source: 'cSpell',
        },
      ],
    }),
  );

  const decos = diagnosticsPluginKey.getState(state).decorations.find();
  const classes = decos.map((d) => d.type.attrs.class);
  assert.ok(classes.includes('fwmd-diag-error'));
  assert.ok(classes.includes('fwmd-diag-warning'));
  assert.ok(classes.includes('fwmd-diag-info'));
  // cSpell on Tamil vernacular span is suppressed
  assert.equal(
    decos.some((d) => d.spec?.diagnostic?.message === 'suppressed cSpell'),
    false,
  );

  // Clearing ignored sources via setIgnoreDiagnosticSourcesMeta un-suppresses cSpell live
  state = state.apply(state.tr.setMeta(setIgnoreDiagnosticSourcesMeta, []));
  assert.equal(
    diagnosticsPluginKey
      .getState(state)
      .decorations.find()
      .some((d) => d.spec?.diagnostic?.message === 'suppressed cSpell'),
    true,
  );

  // Re-enabling cSpell suppression & changing host analysis WS to non-Latin RTL via setWritingSystemsMeta
  state = state.apply(state.tr.setMeta(setIgnoreDiagnosticSourcesMeta, ['cSpell']));
  state = state.apply(state.tr.setMeta(setWritingSystemsMeta, { en: { direction: 'rtl' } }));
  assert.ok(diagnosticsPluginKey.getState(state));
});
