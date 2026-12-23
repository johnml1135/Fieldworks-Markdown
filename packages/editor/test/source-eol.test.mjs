// Source mode keeps the line endings of the file, #136.
import assert from 'node:assert/strict';
import test, { describe } from 'node:test';

import { parseFwmd } from '../dist/index.js';
import { mountTestEditor } from './_dom-harness.mjs';

const texts = {
  LF: 'one\ntwo\n\nthree\n',
  CRLF: 'one\r\ntwo\r\n\r\nthree\r\n',
  mixed: 'one\ntwo\r\n\r\nthree\r\n',
  'CRLF with a BOM and front matter': '\uFEFF---\r\nfwmd: 1\r\n---\r\n\r\none\r\n',
};

const box = (h) => h.container.querySelector('textarea.fwmd-full-source');

describe('Source mode', () => {
  for (const [name, source] of Object.entries(texts)) {
    test(`and back without typing sends nothing and changes nothing: ${name}`, () => {
      const h = mountTestEditor(source);
      try {
        h.editor.setMode('source');
        assert.equal(h.editor.getText(), source);
        h.editor.setMode('rich');
        assert.equal(h.editor.getText(), source);
        assert.equal(h.changes.length, 0);
      } finally {
        h.destroy();
      }
    });
  }

  for (const [name, source] of Object.entries(texts)) {
    for (const back of [true, false]) {
      test(`typing changes only what was typed${back ? ', after going back' : ''}: ${name}`, () => {
        const h = mountTestEditor(source);
        try {
          h.editor.setMode('source');
          const textarea = box(h);
          h.typeIn(textarea, textarea.value.replace('one', 'on\nne'));
          if (back) h.editor.setMode('rich');
          // A new line takes the ending the editor writes for this file.
          const { eol } = parseFwmd(source);
          const expected = source.replace('one', `on${eol}ne`);
          assert.equal(h.editor.getText(), expected);
          assert.equal(h.changes.at(-1).text, expected);
        } finally {
          h.destroy();
        }
      });
    }
  }
});
