// What is pasted from Word, Excel, Google Docs and Confluence keeps its lists, columns, superscripts and picture
// places. The captured samples are in fixtures/paste (see its NOTICE); the rest is written by hand.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { describe } from 'node:test';

import { AllSelection, TextSelection } from 'prosemirror-state';

import { open } from './_operate.mjs';

const fixture = (name) => readFileSync(new URL(`./fixtures/paste/${name}.html`, import.meta.url), 'utf8');
const event = (view) => new view.dom.ownerDocument.defaultView.Event('paste');

/** The file an editor has after `html` is pasted over it, or after `front` matter. */
function paste(html, { front = '', host } = {}) {
  const h = open(front ? `${front}\n\nx` : '');
  try {
    if (host) h.editor.setWritingSystems(host);
    const { view } = h;
    const { doc } = view.state;
    const selection = front ? TextSelection.create(doc, doc.content.size - 2, doc.content.size - 1) : new AllSelection(doc);
    view.dispatch(view.state.tr.setSelection(selection));
    view.pasteHTML(html, event(view));
    return front ? h.text().slice(front.length + 2) : h.text();
  } finally {
    h.destroy();
  }
}

/** A Word list paragraph, as Word puts it on the clipboard. */
const item = (marker, text, { level = 1, list = 'l0', lfo = 'lfo1', tag = 'p' } = {}) =>
  `<${tag} class=MsoListParagraph style='text-indent:-.25in;mso-list:${list} level${level} ${lfo}'>` +
  `<![if !supportLists]><span style='font-family:Symbol'><span style='mso-list:Ignore'>${marker}` +
  `<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp; </span></span></span><![endif]>${text}<o:p></o:p></${tag}>\n\n`;

describe('Word lists', () => {
  test('a capture from Word', () => {
    const text = paste(fixture('lexical-word'));
    assert.match(text, /^1\. Numbered list 1\n2\. Numbered list 2\n3\. Numbered list 3/m);
    assert.doesNotMatch(text, /·|1\\\./);
  });

  test('bullets, levels and a start number', () => {
    const html = item('3.', 'three') + item('a.', 'sub', { level: 2 }) + item('·', 'dot', { level: 3, list: 'l1' }) + item('4.', 'four');
    assert.equal(paste(html), '3. three\n   1. sub\n      - dot\n4. four');
  });

  test('a paragraph between items ends the list, and a later list keeps its number', () => {
    const html = item('1.', 'a') + '<p class=MsoNormal>between</p>' + item('2.', 'b');
    assert.equal(paste(html), '1. a\n\nbetween\n\n2. b');
  });

  test('text between two items keeps its place', () => {
    assert.equal(paste(item('1.', 'a') + 'STRAY ' + item('2.', 'b')), '1. a\n\nSTRAY\n\n2. b');
  });

  test('an item keeps its paragraph’s direction and language', () => {
    const html = item('1.', 'a').replace('class=MsoListParagraph', 'dir=rtl lang=he');
    const h = open('');
    try {
      h.editor.setWritingSystems({ he: {} });
      assert.match(h.view.someProp('transformPastedHTML', (f) => f(html, h.view)), /<p dir="rtl" lang="he">/);
    } finally {
      h.destroy();
    }
  });

  test('a new list id starts a new list', () => {
    const html = item('·', 'a') + item('·', 'b', { lfo: 'lfo2' });
    const h = open('');
    try {
      h.view.pasteHTML(html, event(h.view));
      assert.deepEqual(h.view.state.doc.content.content.map((n) => n.type.name), ['bullet_list', 'bullet_list']);
    } finally {
      h.destroy();
    }
  });

  test('letters and roman numerals give the start number', () => {
    assert.equal(paste(item('c)', 'x')), '3. x');
    assert.equal(paste(item('iv.', 'x')), '4. x');
    assert.equal(paste(item('(2)', 'x')), '2. x');
  });

  test('a numbered heading keeps its number as text, and an unknown marker stays', () => {
    assert.equal(paste(item('1.2', 'Title', { tag: 'h2' })), '## 1.2 Title');
    assert.match(paste(item('Step 1:', 'go')), /^Step 1:\s+go$/);
    assert.equal(paste(item('·', 'Title', { tag: 'h2' })), '## Title');
  });

  test('in a table cell the marker stays, and past z the letters go on', () => {
    assert.match(paste(`<table><tr><td>${item('1.', 'a')}</td></tr></table>`), /^\| 1\\?\.\s+a \|/);
    assert.equal(paste(item('bb.', 'x')), '28. x');
  });
});

describe('merged cells', () => {
  test('a row and a column span leave empty cells, and no text twice', () => {
    const html =
      '<table><tbody><tr><th>A</th><th>B</th><th>C</th></tr><tr><td rowspan="2">a</td><td colspan="2">b</td></tr>' +
      '<tr><td>c</td><td>d</td></tr></tbody></table>';
    assert.equal(paste(html), '| A | B | C |\n| --- | --- | --- |\n| a | b |  |\n|  | c | d |');
  });

  test('a span at the end of a row', () => {
    const html = '<table><tr><td>A</td><td>B</td></tr><tr><td>a</td><td rowspan="2">b</td></tr><tr><td>c</td></tr></table>';
    assert.equal(paste(html), '| A | B |\n| --- | --- |\n| a | b |\n| c |  |');
  });

  test('hidden columns are not counted, and each cell stays under its column', () => {
    const html =
      '<table><tr><td>A</td><td style="display:none" colspan="2">HID</td><td>D</td></tr>' +
      '<tr><td>1</td><td style="display:none">2</td><td style="display:none">3</td><td>4</td></tr>' +
      '<tr><td colspan="3">wide</td><td>d</td></tr></table>';
    assert.equal(paste(html), '| A | D |\n| --- | --- |\n| 1 | 4 |\n| wide | d |');
  });

  test('a hidden cell in a column that is shown leaves an empty one, and a hidden row goes', () => {
    const html =
      '<table><tr><td>A</td><td>B</td></tr><tr><td rowspan="3">r</td><td style="display:none">no</td></tr>' +
      '<tr style="display:none"><td>gone</td></tr><tr><td>b</td></tr></table>';
    assert.equal(paste(html), '| A | B |\n| --- | --- |\n| r |  |\n|  | b |');
  });

  test('a capture from Excel has rows of one width', () => {
    const rows = paste(fixture('wordpaste-excel16-mac-table')).split('\n').filter((line) => line.startsWith('|'));
    assert.ok(rows.length > 2);
    assert.equal(new Set(rows.map((row) => row.split(/(?<!\\)\|/).length)).size, 1, rows.join('\n'));
  });
});

describe('superscript and subscript', () => {
  test('are written where Pandoc reads them back', () => {
    assert.equal(paste('<p>x<sup>2</sup> H<sub>2</sub>O 1<span style="vertical-align:super">st</span></p>'), 'x^2^ H~2~O 1^st^');
    assert.equal(paste('<p>x<sup><span>1</span></sup><sup><b>0</b></sup></p>'), 'x^1**0**^');
    assert.equal(paste('<p>H<sub>1</sub><sub>2</sub> x<sup> 3 </sup>y</p>'), 'H~12~ x ^3^ y');
  });

  for (const [name, html, expected] of [
    ['with a space', '<p>x<sup>a b</sup></p>', 'xa b'],
    ['in brackets', '<p>x<sup>[1]</sup></p>', 'x\\[1\\]'],
    ['that is a link', '<p>x<sup><a href="#_ftn1">1</a></sup></p>', 'x[1](#_ftn1)'],
    ['after a typed caret', '<p>x^<sup>2</sup></p>', 'x^2'],
    ['struck subscript', '<p><s>H<sub>2</sub></s></p>', '~~H2~~'],
  ]) {
    test(`stay plain ${name}`, () => assert.equal(paste(html), expected));
  }

  for (const [name, html, expected] of [
    ['a space in its own element', '<p>x<sup><span> </span>2</sup>y</p>', 'x ^2^y'],
    ['a space after bold', '<p>x<sup><b>2</b> </sup>y</p>', 'x^**2**^ y'],
    ['a blank run before it', '<p>a<sup> </sup><sup><b> x </b></sup>b</p>', 'a ^**x**^ b'],
    ['runs with their own formatting', '<p>x<sup>a</sup><span style="vertical-align:super;font-weight:700">b</span></p>', 'x^a**b**^'],
    ['the whole text of a link', '<p><a href="u"><sup>1</sup></a></p>', '[1](u)'],
    ['Confluence code', '<p><span class="code">a<sup>2</sup></span></p>', '`a2`'],
  ]) {
    test(`with ${name}`, () => assert.equal(paste(html), expected));
  }

  test('a typed caret is left as typed', () => assert.equal(paste('<p>a^b^ c~d</p>'), 'a^b^ c~d'));
});

test('a picture the clipboard only points to leaves a note, and others stay', () => {
  const html = '<p>a <img src="file:///C:/x.png" alt="a\n map"> <img src="blob:https://x/y" alt=""> <img src="p.png" alt="p"></p>';
  assert.equal(paste(html), 'a (picture not pasted: a map) (picture not pasted) ![p](p.png)');
});

test('a picture note is spaced from a word, not from punctuation', () => {
  assert.equal(paste('<p>before<img src="file:x">after</p>'), 'before (picture not pasted) after');
  assert.equal(paste('<p><b>a</b><span><img src="file:x"></span>, b <img src="file:y">.</p>'), '**a** (picture not pasted), b (picture not pasted).');
});

test('hidden text is left out, and what is shown stays', () => {
  const html =
    '<p>a<span style="display:none">no</span> <span style="mso-hide: all">no</span>' +
    '<span style="display:inline">b</span> <span style="font-family:\'display:none\'">c</span></p>';
  assert.equal(paste(html), 'a b c');
});

describe('a language from elsewhere', () => {
  const html = '<p><span lang="EN-US">en</span> <span lang="seh">seh</span> <span lang="qaa-x-kal">kal</span><span lang="seh"> </span>.</p>';
  const front = '---\nwriting-systems:\n  seh: {name: Sena}\nanalysis: en\n---';

  test('is dropped when the document has no writing system for it', () => assert.equal(paste(html), 'en seh kal .'));

  test('is kept for the document and the host, but not across a region or on spaces', () => {
    assert.equal(paste(html, { front }), 'en [seh]{lang=seh} kal .');
    assert.equal(paste(html, { host: { 'qaa-x-kal': {} } }), 'en seh [kal]{lang=qaa-x-kal} .');
  });

  test('is kept when only the script is implied', () => {
    assert.equal(paste('<p><span lang="en-Latn">x</span></p>', { front }), '[x]{lang=en-Latn}');
  });
});

test('this editor’s own copy is not rewritten', () => {
  const source = 'x^2^ [a b]{lang=fr} [ ]{lang=de}![p](file:///p.png)';
  const h = open(source);
  let html;
  try {
    h.view.dispatch(h.view.state.tr.setSelection(new AllSelection(h.view.state.doc)));
    html = h.view.serializeForClipboard(h.view.state.selection.content()).dom.innerHTML;
    assert.equal(h.view.someProp('transformPastedHTML', (f) => f(html, h.view)), html);
  } finally {
    h.destroy();
  }
});

test('a Google Docs checklist box is a character, not a picture', () => {
  const html = '<ul><li role="checkbox"><img src="data:image/png;base64,AA" alt="checked" aria-roledescription="checkbox"><p>done</p></li></ul>';
  assert.equal(paste(html), '- ☒ done');
});

test('Confluence’s inline code is code', () => assert.equal(paste('<p>a <span class="code">x_y</span></p>'), 'a `x_y`'));

test('captures from Google Docs and Confluence keep their headings and lists', () => {
  for (const name of ['keystone-gdocs', 'keystone-confluence']) {
    const text = paste(fixture(name));
    assert.match(text, /^# /m, name);
    assert.match(text, /^- /m, name);
  }
});
