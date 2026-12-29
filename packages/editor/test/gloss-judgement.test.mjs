import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { parseFwmd, serializeFwmd } from '@fwmd/editor';
import { open } from './_operate.mjs';

const DOC = [
  '---',
  'fwmd: 1',
  'vernacular: tr',
  'analysis: en',
  '---',
  '',
  '```{.gloss #ex-tur-no judgement="*"}',
  '\\tx-tr  evda',
  '\\mb-tr  ev   -da',
  '\\ge-en  house -LOC',
  '\\nt-en  back vowel after ev',
  '```',
  '',
  '```{.gloss #ex-tur-hash judgement=#}',
  '\\tx-tr  evde',
  '```',
  '',
].join('\n');

describe('gloss judgement attribute in @fwmd/editor', () => {
  test('round-trips judgement attribute untouched and after editing a gloss body', () => {
    const parsed = parseFwmd(DOC);
    const out = serializeFwmd(parsed.doc, parsed).markdown;
    assert.match(out, /```\{\.gloss #ex-tur-no judgement="\*"\}/);
    assert.match(out, /```\{\.gloss #ex-tur-hash judgement=#\}/);
    assert.equal(out, DOC);

    // Edit the first gloss block's raw body and verify judgement stays intact when serialized.
    let firstPos = -1;
    parsed.doc.forEach((node, offset) => {
      if (firstPos < 0 && node.type.name === 'gloss_block') firstPos = offset;
    });
    const firstNode = parsed.doc.nodeAt(firstPos);
    const updatedNode = firstNode.type.create({
      ...firstNode.attrs,
      raw: firstNode.attrs.raw.replace('back vowel after ev', 'front/back vowel harmony'),
    });
    const editedDoc = parsed.doc.copy(parsed.doc.content.replaceChild(1, updatedNode));
    const editedOut = serializeFwmd(editedDoc, parsed).markdown;
    assert.match(editedOut, /```\{#ex-tur-no \.gloss judgement="\*"\}/);
    assert.match(editedOut, /front\/back vowel harmony/);
  });

  test('GlossNodeView displays judgement badge before words and updates when changed', () => {
    const h = open(DOC);
    try {
      const glosses = h.view.dom.querySelectorAll('.fwmd-gloss');
      assert.equal(glosses.length, 2);

      const first = glosses[0];
      assert.equal(first.getAttribute('data-judgement'), '*');
      const badge = first.querySelector('.fwmd-gloss-judgement');
      assert.ok(badge);
      assert.equal(badge.textContent, '*');
      assert.equal(badge.contentEditable, 'false');
      const line = first.querySelector('.fwmd-flex-line');
      assert.equal(badge.parentElement, line);
      const words = first.querySelector('.fwmd-flex-words');
      assert.equal(badge.nextElementSibling, words);

      const second = glosses[1];
      assert.equal(second.getAttribute('data-judgement'), '#');
      assert.equal(second.querySelector('.fwmd-gloss-judgement')?.textContent, '#');

      // Update first gloss judgement from '*' to '??' and verify live badge update.
      let firstPos = -1;
      h.view.state.doc.forEach((node, offset) => {
        if (firstPos < 0 && node.type.name === 'gloss_block') firstPos = offset;
      });
      const node = h.view.state.doc.nodeAt(firstPos);
      const tr = h.view.state.tr.setNodeMarkup(firstPos, undefined, {
        ...node.attrs,
        extraAttrs: [['judgement', '??']],
      });
      h.view.dispatch(tr);
      assert.equal(h.view.dom.querySelectorAll('.fwmd-gloss')[0].getAttribute('data-judgement'), '??');
      assert.equal(h.view.dom.querySelectorAll('.fwmd-gloss')[0].querySelector('.fwmd-gloss-judgement')?.textContent, '??');

      // Remove judgement and verify badge is removed.
      const tr2 = h.view.state.tr.setNodeMarkup(firstPos, undefined, {
        ...node.attrs,
        extraAttrs: [],
      });
      h.view.dispatch(tr2);
      assert.equal(h.view.dom.querySelectorAll('.fwmd-gloss')[0].getAttribute('data-judgement'), null);
      assert.equal(h.view.dom.querySelectorAll('.fwmd-gloss')[0].querySelector('.fwmd-gloss-judgement'), null);
    } finally {
      h.destroy();
    }
  });
});
