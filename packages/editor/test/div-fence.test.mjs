// A `:::` line in a code block closes a div whose fence is no longer than it, so the div is written with a
// longer one (#98, seed 44).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TextSelection } from 'prosemirror-state';
import { open } from './_operate.mjs';

function edited(source, word, act) {
  const h = open(source);
  try {
    assert.equal(h.text(), source);
    let at = -1;
    h.view.state.doc.descendants((node, pos) => {
      if (at < 0 && node.isText && node.text.includes(word)) at = pos + node.text.indexOf(word);
    });
    h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, at + word.length)));
    act(h);
    const out = h.text();
    const again = open(out);
    try {
      assert.equal(again.view.state.doc.textContent, h.view.state.doc.textContent);
      assert.equal(again.view.state.doc.childCount, h.view.state.doc.childCount);
    } finally {
      again.destroy();
    }
    return out;
  } finally {
    h.destroy();
  }
}

test('::: typed as a line of code in a div lengthens the div fence', () => {
  const source = '::: {lang=ar}\n\n```\nun\n```\n\ndeux\n\n:::\n';
  const out = edited(source, 'un', (h) => h.view.dispatch(h.view.state.tr.insertText('\n:::')));
  assert.equal(out, ':::: {lang=ar}\n\n```\nun\n:::\n```\n\ndeux\n\n::::\n');
});

test('Enter before ::: text in a code line inside a div lengthens the fence, of nested divs too', () => {
  const source = '::: {lang=ar}\n::: {.note}\n```\nx::::\n```\n:::\n\nfin\n:::\n';
  const out = edited(source, 'x', (h) => h.pressKey(h.pmEl(), 'Enter'));
  assert.equal(out, '::::: {lang=ar}\n\n::::: {.note}\n\n```\nx\n::::\n```\n\n:::::\n\nfin\n\n:::::\n');
});

test('a ::: line in code inside a quote does not lengthen the fence', () => {
  const source = '::: {lang=ar}\n\n> ```\n> un\n> ```\n\n:::\n';
  const out = edited(source, 'un', (h) => h.view.dispatch(h.view.state.tr.insertText('\n:::')));
  assert.equal(out, '::: {lang=ar}\n\n> ```\n> un\n> :::\n> ```\n\n:::\n');
});
