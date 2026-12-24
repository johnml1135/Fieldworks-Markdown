// What a node keeps in its attributes rather than as text goes through copy, cut and drag too, and a web
// page that imitates the editor's own HTML brings in no more than the text it shows.
import assert from 'node:assert/strict';
import test, { describe } from 'node:test';

import { undo } from 'prosemirror-history';
import { AllSelection, NodeSelection, TextSelection } from 'prosemirror-state';

import { open } from './_operate.mjs';

const event = (view, name) => new view.dom.ownerDocument.defaultView.Event(name);
const all = (view) => view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));
const copy = (view) => view.serializeForClipboard(view.state.selection.content()).dom.innerHTML;

/** The file an editor holding `source` has after `act`. */
function after(source, act) {
  const h = open(source);
  try {
    act(h.view);
    return h.text();
  } finally {
    h.destroy();
  }
}

/** Everything in `source`, copied into another, empty editor. */
function carried(source) {
  let html;
  after(source, (view) => (all(view), (html = copy(view))));
  return after('', (view) => (all(view), view.pasteHTML(html, event(view, 'paste'))));
}

const end = (view) => view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
const pasteHtml = (html) => after('', (view) => (all(view), view.pasteHTML(html, event(view, 'paste'))));

/** Where the first node of a type is. */
function find(view, type) {
  let at = -1;
  view.state.doc.descendants((node, pos) => {
    if (at < 0 && node.type.name === type) at = pos;
  });
  assert.ok(at >= 0, `no ${type}`);
  return at;
}

// Leading spaces, tabs, blank lines, trailing spaces, Tamil and what HTML would escape.
const BODY = '\n  \\lx a\tb  \n\n\n\t\\ge தமிழ் <x> &amp; & y\n\n';

describe('copy and paste keep what a node holds in its attributes', () => {
  const cases = {
    'a gloss block with attributes': `\`\`\`{#g1 .gloss lang=ta k="a b"}\n${BODY}\n\`\`\``,
    'a fenced gloss': `\`\`\`gloss\n${BODY}\n\`\`\``,
    'a fenced gloss with more on its first line': '~~~~gloss extra info\nx\n~~~~',
    'a bare gloss fence with a space': '``` gloss\n  x\n```',
    'a bare gloss fence with attributes': '```gloss {#g2 lang=ta}\n  x\n```',
    'a gloss block with a tilde fence': '~~~~{.gloss}\n  x\n~~~~',
    'a gloss block in a quote': '> ```{.gloss}\n>   a\n> \n> b\n> ```',
    'a gloss block in a list item': '- ```{.gloss}\n    a\n  ```',
    'a gloss block in a div': '::: {.box}\n\n```{.gloss}\n  a\n```\n\n:::',
    'text, gloss and text': 'un\n\n```{.gloss}\n  a\n\n  b\n```\n\ndeux',
    'a code block': '~~~~py title\n  x\n\n\ty\n~~~~',
    'a code block without a language': '```\nx\n\ny\n```',
    'a raw HTML block': '<div class="x">\n  a &amp; <b>b</b>\n</div>',
    'an HTML comment': '<!-- c\n  d -->',
    'raw HTML in a line': 'a <kbd>x</kbd> b <!-- c --> d',
    'front matter alone': '---\ntitle: "<T> & தமிழ்"\n\n  k:\t1\n---',
    'a line of attributes': '{#k lang=fr .z}\n\n- a\n\nfin',
    'attributes after a space': 'Bonjour {lang=fr}\n\nfin',
    'an image with a GUID': '![al *t*](a.png "ti"){#i .c guid=1234 width=3}',
    'an image with a FieldWorks address': '![a](silfw://localhost/a.png){guid=12}',
    'a link with a GUID': '[go](silfw://localhost/link?x=1&y=2){guid=99}',
  };
  for (const [name, source] of Object.entries(cases)) {
    test(name, () => {
      const written = after(source, () => {});
      assert.equal(written, source);
      assert.equal(carried(source), source);
    });
  }

  const gloss = `\`\`\`{#g1 .gloss lang=ta}\n${BODY}\n\`\`\``;

  test('a gloss block cut and pasted', () => {
    const text = after(`${gloss}\n\nfin`, (view) => {
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, find(view, 'gloss_block'))));
      const html = copy(view);
      view.dispatch(view.state.tr.deleteSelection());
      end(view);
      view.pasteHTML(html, event(view, 'paste'));
    });
    assert.equal(text, `fin\n\n${gloss}`);
  });

  test('a gloss block copied in the same document does not repeat its id', () => {
    const text = after(`${gloss}\n\nfin`, (view) => {
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, find(view, 'gloss_block'))));
      const html = copy(view);
      end(view);
      view.pasteHTML(html, event(view, 'paste'));
    });
    assert.equal(text, `${gloss}\n\nfin\n\n${gloss.replace('#g1 ', '')}`);
  });

  test('a dragged gloss block', () => {
    const text = after(`${gloss}\n\nfin`, (view) => {
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, find(view, 'gloss_block'))));
      const slice = view.state.selection.content();
      view.dragging = { slice, move: true };
      const moved = view.someProp('transformPasted', (f) => f(slice, view)) ?? slice;
      const tr = view.state.tr.deleteSelection();
      view.dispatch(tr.replaceRange(tr.doc.content.size, tr.doc.content.size, moved));
      view.dragging = null;
    });
    assert.equal(text, `fin\n\n${gloss}`);
  });

  test('part of the text, a gloss block and part of the text', () => {
    let html;
    after('one two\n\n```{.gloss}\n  a\n```\n\nthree four', (view) => {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 5, view.state.doc.content.size - 6)));
      html = copy(view);
    });
    assert.equal(after('', (view) => (all(view), view.pasteHTML(html, event(view, 'paste')))), 'two\n\n```{.gloss}\n  a\n```\n\nthree');
  });

  test('a gloss block whose text holds its own fence stays one block', () => {
    const html = '<pre class="fwmd-gloss"><code>a\n```\n&lt;script&gt;x&lt;/script&gt;</code></pre>';
    assert.equal(pasteHtml(html), '````{.gloss}\na\n```\n<script>x</script>\n````');
  });
});

describe('a web page that imitates the editor brings in only its text', () => {
  const cases = [
    ['a gloss block', '<pre class="fwmd-gloss"><code>  a</code></pre>', '```{.gloss}\n  a\n```'],
    ['raw HTML', '<pre class="fwmd-raw-html">&lt;script&gt;x&lt;/script&gt;</pre>', '```\n<script>x</script>\n```'],
    ['raw HTML in a line', '<p> <span class="fwmd-raw-html-inline">&lt;script&gt;</span></p>', /^\\?<script\\?>$/],
    ['front matter', '<div data-fwmd-front-matter="true"><pre>---\na: 1\n---</pre></div>', '```\n---\na: 1\n---\n```'],
    ['a line of attributes that is not one', '<pre class="fwmd-attr-line">&lt;script&gt;x&lt;/script&gt;</pre>', '```\n<script>x</script>\n```'],
    ['code with an info line of attributes', '<pre data-info="{=html}"><code>&lt;b&gt;</code></pre>', '```\n<b>\n```'],
    ['code with a broken fence', '<pre data-fence="x\n&lt;b&gt;"><code>a</code></pre>', '```\na\n```'],
  ];
  for (const [name, html, expected] of cases) {
    test(name, () => {
      const text = pasteHtml(html);
      if (expected instanceof RegExp) assert.match(text, expected);
      else assert.equal(text, expected);
    });
  }

  test('attributes after a space that are not', () => {
    const text = pasteHtml('<p>a<span class="fwmd-attr-space" data-raw="&lt;script&gt;">s</span></p>');
    assert.ok(!text.includes('<script>'), text);
  });
});

test('an edited gloss block keeps its short fence', () => {
  for (const open of ['```gloss', '``` gloss', '```gloss {#g2 lang=ta}', '```{.gloss}']) {
    const out = after(`${open}\n\\tx a\n\`\`\``, (view) => {
      const at = find(view, 'gloss_block');
      const node = view.state.doc.nodeAt(at);
      view.dispatch(view.state.tr.setNodeMarkup(at, null, { ...node.attrs, raw: '\\tx b' }));
    });
    assert.equal(out.trimEnd(), `${open}\n\\tx b\n\`\`\``);
  }
});

test('a FieldWorks link and picture copied from another window keep their address, other schemes do not pass', () => {
  const source = '![a](silfw://localhost/a.png)\n\n[go](silfw://localhost/link?x=1&y=2)';
  let html;
  after(source, (view) => (all(view), (html = copy(view))));
  // another window has its own mark on what it copies
  assert.equal(pasteHtml(html.replace(/data-fwmd-own="[^"]*"/g, 'data-fwmd-own="other"')), source);
  assert.equal(pasteHtml('<p><a href="javascript:alert(1)">x</a> <a href="file:///c">y</a> <img src="SILFW:\u0001"></p>'), 'x y');
});

describe('copying as plain text loses nothing', () => {
  /** `text/plain` of everything in `source`. */
  const plain = (source) => {
    let text;
    after(source, (view) => (all(view), (text = view.serializeForClipboard(view.state.selection.content()).text)));
    return text;
  };
  const gloss = '```{.gloss}\n\\tx a\n\\ge b\n```';
  const cases = {
    'a gloss block gives its source': [`a\n\n${gloss}\n\nb`, `a\n\n${gloss}\n\nb`],
    'raw HTML gives its source': ['a\n\n<div>raw</div>\n\nb', 'a\n\n<div>raw</div>\n\nb'],
    'front matter alone gives its source': ['---\ntitle: t\n---', '---\ntitle: t\n---\n\n'],
    'a rule gives ---': ['a\n\n---\n\nb', 'a\n\n---\n\nb'],
    'a hard break gives a line break': ['x  \ny', 'x\ny'],
    'what already had text keeps it': ['a <kbd>k</kbd>[^n] ![p](q.png)\n\n[^n]: note', 'a <kbd>k</kbd>[^n] ![p](q.png)\n\n[^n]: note'],
  };
  for (const [name, [source, expected]] of Object.entries(cases)) {
    test(name, () => assert.equal(plain(source), expected));
  }
});

describe('the metadata block stays with its document', () => {
  const meta = '---\nfwmd: 1\nvernacular: seh\n---';
  const source = `${meta}\n\none **two**\n\nthree`;
  const body = 'one **two**\n\nthree';
  const other = '---\nfwmd: 1\nvernacular: sw\n---';
  const copied = () => {
    let out;
    after(source, (view) => (all(view), (out = view.serializeForClipboard(view.state.selection.content()))));
    return { html: out.dom.innerHTML, text: out.text };
  };
  const cut = (view) => {
    const data = {};
    const e = new view.dom.ownerDocument.defaultView.Event('cut', { bubbles: true, cancelable: true });
    e.clipboardData = { clearData() {}, setData: (type, value) => (data[type] = value) };
    view.dom.dispatchEvent(e);
    return { html: data['text/html'], text: data['text/plain'] };
  };
  const paste = (view, html) => view.pasteHTML(html, event(view, 'paste'));
  const noMeta = ({ html, text }) => {
    assert.equal(text, 'one two\n\nthree');
    assert.doesNotMatch(html, /fwmd: 1|vernacular|front-matter/);
    assert.match(html, /three/);
  };

  test('a copy of everything leaves it out, in HTML and in plain text', () => noMeta(copied()));

  test('pasted into another document, it keeps one block, its own', () => {
    const { html } = copied();
    const text = after(`${other}\n\nfin`, (view) => (end(view), paste(view, html)));
    assert.ok(text.startsWith(`${other}\n\n`), text);
    assert.equal(text.match(/fwmd: 1/g).length, 1);
  });

  test('pasted over everything in another document, it keeps its block', () => {
    const { html } = copied();
    assert.equal(after(`${other}\n\nfin`, (view) => (all(view), paste(view, html))), `${other}\n\n${body}`);
    assert.equal(after(other, (view) => (all(view), paste(view, html))), `${other}\n\n${body}`);
  });

  test('a cut of everything keeps it in the document, and undo brings the rest back', () => {
    const text = after(source, (view) => {
      all(view);
      noMeta(cut(view));
      assert.equal(view.state.doc.firstChild.type.name, 'front_matter');
      assert.equal(view.state.doc.textContent, '');
      undo(view.state, view.dispatch);
    });
    assert.equal(text, source);
  });

  test('a cut of everything, then paste, is the document again', () => {
    assert.equal(after(source, (view) => (all(view), paste(view, cut(view).html))), source);
    assert.equal(after(source, (view) => {
      all(view);
      const { html } = cut(view);
      all(view);
      paste(view, html);
    }), source);
  });

  test('a drop that would take it away does not', () => {
    const text = after(source, (view) => {
      all(view);
      view.dispatch(view.state.tr.deleteSelection().setMeta('uiEvent', 'drop'));
    });
    assert.equal(text.trimEnd(), meta);
  });

  test('selected by itself it is copied and cut', () => {
    after(meta, (view) => {
      all(view);
      assert.equal(view.serializeForClipboard(view.state.selection.content()).text.trimEnd(), meta);
      assert.equal(cut(view).text.trimEnd(), meta);
      assert.notEqual(view.state.doc.firstChild.type.name, 'front_matter');
    });
    after(source, (view) => {
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 0)));
      const out = view.serializeForClipboard(view.state.selection.content());
      assert.equal(out.text, meta);
      assert.match(out.dom.innerHTML, /vernacular: seh/);
    });
  });
});

describe('text pasted from a word processor keeps its bold, italic and strikethrough', () => {
  // The shape of Google Docs' clipboard, from the table pasted in facebook/lexical (MIT),
  // packages/lexical-playground/__tests__/e2e/CopyAndPaste/html/TablesHTMLCopyAndPaste.spec.mjs. The text is made up.
  const span = (text, { weight = 400, style = 'normal', line = 'none' } = {}) =>
    `<span style="font-size:11pt;font-family:Arial;color:#000000;background-color:transparent;font-weight:${weight};font-style:${style};font-variant:normal;text-decoration:${line};vertical-align:baseline;white-space:pre;white-space:pre-wrap;">${text}</span>`;
  const para = (...spans) => `<p dir="ltr" style="line-height:1.2;margin-top:0pt;margin-bottom:0pt;">${spans.join('')}</p>`;

  test('from Google Docs', () => {
    const html =
      `<meta charset='utf-8'><meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-225f7a7a-7fff-443e-8b2c-f0b1bb6cdc1c">` +
      `<h2 dir="ltr">${span('Past tense')}</h2>` +
      para(
        span('plain '),
        span('bold', { weight: 700 }),
        span(' '),
        span('italic', { style: 'italic' }),
        span(' '),
        span('struck', { line: 'line-through' }),
        span(' '),
        span('all', { weight: 700, style: 'italic', line: 'underline line-through' }),
      ) +
      `<ul><li dir="ltr">${para(span('item'))}</li></ul></b>`;
    assert.equal(pasteHtml(html), '## Past tense\n\nplain **bold** *italic* ~~struck~~ ***~~all~~***\n\n- item');
  });

  // Written by hand in the shape of Word's clipboard.
  test('from Word', () => {
    const html =
      `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns="http://www.w3.org/TR/REC-html40"><body lang=EN-US><!--StartFragment-->` +
      `<p class=MsoNormal>plain <b style='mso-bidi-font-weight:normal'>bold</b> <i>italic</i> <s>struck</s> ` +
      `<span style='font-weight:bold;font-style:italic'>both</span> <span style='text-decoration:line-through'>gone</span><o:p></o:p></p>` +
      `<p class=MsoNormal><b>bold <span style='font-weight:normal'>not</span></b> <i><span style='font-style:normal'>upright</span></i> ` +
      `<span lang=SW>neno</span><o:p></o:p></p><!--EndFragment--></body></html>`;
    assert.equal(
      pasteHtml(html),
      'plain **bold** *italic* ~~struck~~ ***both*** ~~gone~~\n\n**bold** not upright neno',
    );
  });

  // A browser writes what it computed into the HTML it copies.
  test('from a web page, whose headings and header cells are bold by their style', () => {
    const bold = 'style="font-weight:600"';
    const html =
      `<h2 ${bold}>Web head</h2><h3><span ${bold}>inner</span> <b>own</b> <strong>strong</strong></h3>` +
      `<table><tbody><tr><th style="font-weight:bold"><span style="font-weight:700">H</span></th></tr>` +
      `<tr><td><span ${bold}>cell</span></td></tr></tbody></table>`;
    assert.equal(pasteHtml(html), '## Web head\n\n### inner **own** **strong**\n\n| H |\n| --- |\n| **cell** |');
  });

  test('a light `<b>` is not bold, and the long name of line-through is read', () => {
    const html =
      '<p><b style="font-weight:400">a</b> <b style="font-weight:300">b</b> <b style="font-weight:lighter">c</b> ' +
      '<span style="text-decoration-line:line-through">d</span></p>';
    assert.equal(pasteHtml(html), 'a b c ~~d~~');
  });
});

describe('cross-window footnotes, glosses, and divs', () => {
  const elsewhere = (html) => html.replace(/data-fwmd-own="[^"]*"/g, 'data-fwmd-own="other"');
  const copiedFrom = (source) => {
    let html;
    after(source, (view) => (all(view), (html = copy(view))));
    return html;
  };
  const pasteInto = (target, html, { replaceAll = false } = {}) =>
    after(target, (view) => {
      if (replaceAll) {
        all(view);
      } else {
        end(view);
      }
      view.pasteHTML(html, event(view, 'paste'));
    });
  const noteTypes = (source) => {
    const refs = [];
    const defs = [];
    after(source, (view) => {
      view.state.doc.descendants((node) => {
        if (node.type.name === 'note_ref') refs.push(node.attrs.raw);
        if (node.type.name === 'note_def') defs.push(node.textContent);
      });
    });
    return { refs, defs };
  };

  test('single ref and def copied across windows stay a footnote', () => {
    const source = 'See[^a].\n\n[^a]: first note';
    const out = pasteHtml(elsewhere(copiedFrom(source)));
    assert.equal(out, source);
    assert.deepEqual(noteTypes(out), { refs: ['[^a]'], defs: ['[^a]: first note'] });
  });

  test('multi-line def copied across windows stays a footnote', () => {
    const source = 'Word[^long].\n\n[^long]: first line\n    second line\n\n    - item one\n    - item two';
    const out = pasteHtml(elsewhere(copiedFrom(source)));
    assert.equal(out, source);
    assert.deepEqual(noteTypes(out), {
      refs: ['[^long]'],
      defs: ['[^long]: first line\n    second line\n\n    - item one\n    - item two'],
    });
  });

  test('multiple footnotes copied across windows stay footnotes', () => {
    const source = 'One[^a] and two[^b].\n\n[^a]: alpha\n\n[^b]: beta';
    const out = pasteHtml(elsewhere(copiedFrom(source)));
    assert.equal(out, source);
    assert.deepEqual(noteTypes(out), { refs: ['[^a]', '[^b]'], defs: ['[^a]: alpha', '[^b]: beta'] });
  });

  test('ref-only copy across windows keeps its label as-is', () => {
    let refHtml;
    after('Word[^a].\n\n[^a]: existing', (view) => {
      const pos = find(view, 'note_ref');
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos, pos + 1)));
      refHtml = elsewhere(copy(view));
    });
    const out = after('Other[^a].\n\n[^a]: target note', (view) => {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.doc.child(0).nodeSize - 1)));
      view.pasteHTML(refHtml, event(view, 'paste'));
    });
    assert.match(out, /^Other\[\^a\]\.\[\^a\]\n\n/);
    assert.deepEqual(noteTypes(out), { refs: ['[^a]', '[^a]'], defs: ['[^a]: target note'] });
  });

  test('def-only copy across windows without collision keeps its label', () => {
    let defHtml;
    after('Word[^b].\n\n[^b]: beta note', (view) => {
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, find(view, 'note_def'))));
      defHtml = elsewhere(copy(view));
    });
    const out = pasteInto('Doc[^a].\n\n[^a]: alpha note', defHtml);
    assert.deepEqual(noteTypes(out), { refs: ['[^a]'], defs: ['[^a]: alpha note', '[^b]: beta note'] });
  });

  test('def-only collision renames the pasted definition without touching target', () => {
    let defHtml;
    after('Word[^a].\n\n[^a]: pasted note', (view) => {
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, find(view, 'note_def'))));
      defHtml = elsewhere(copy(view));
    });
    const out = pasteInto('Orig[^a].\n\n[^a]: target note', defHtml);
    assert.deepEqual(noteTypes(out), {
      refs: ['[^a]'],
      defs: ['[^a]: target note', '[^a-2]: pasted note'],
    });
  });

  test('named ref+def collision renames both pasted ref and def across windows and same window', () => {
    const target = 'Orig[^a].\n\n[^a]: original';
    const html = copiedFrom('Pasted[^a].\n\n[^a]: new note');
    for (const clip of [html, elsewhere(html)]) {
      const out = pasteInto(target, clip);
      assert.deepEqual(noteTypes(out), {
        refs: ['[^a]', '[^a-2]'],
        defs: ['[^a]: original', '[^a-2]: new note'],
      });
    }
    const targetWith2 = 'Orig[^a] and[^a-2].\n\n[^a]: original\n\n[^a-2]: second';
    const out3 = pasteInto(targetWith2, elsewhere(html));
    assert.deepEqual(noteTypes(out3), {
      refs: ['[^a]', '[^a-2]', '[^a-3]'],
      defs: ['[^a]: original', '[^a-2]: second', '[^a-3]: new note'],
    });
  });

  test('numeric ref+def collision picks the next unused integer without clobbering sibling defs', () => {
    const target = 'Orig[^1].\n\n[^1]: first';
    const html = elsewhere(copiedFrom('Pasted[^1].\n\n[^1]: pasted one'));
    const out = pasteInto(target, html);
    assert.deepEqual(noteTypes(out), {
      refs: ['[^1]', '[^2]'],
      defs: ['[^1]: first', '[^2]: pasted one'],
    });

    const target12 = 'Orig[^1] and[^2].\n\n[^1]: first\n\n[^2]: second';
    const out3 = pasteInto(target12, html);
    assert.deepEqual(noteTypes(out3), {
      refs: ['[^1]', '[^2]', '[^3]'],
      defs: ['[^1]: first', '[^2]: second', '[^3]: pasted one'],
    });

    const multi = elsewhere(copiedFrom('P[^1] Q[^2].\n\n[^1]: p1\n\n[^2]: p2'));
    const outMulti = pasteInto(target, multi);
    assert.deepEqual(noteTypes(outMulti), {
      refs: ['[^1]', '[^3]', '[^2]'],
      defs: ['[^1]: first', '[^3]: p1', '[^2]: p2'],
    });
  });

  test('case-insensitive and NFC/NFD collisions are detected deterministically', () => {
    const upper = pasteInto('Orig[^A].\n\n[^A]: upper', elsewhere(copiedFrom('Low[^a].\n\n[^a]: lower')));
    assert.deepEqual(noteTypes(upper), {
      refs: ['[^A]', '[^a-2]'],
      defs: ['[^A]: upper', '[^a-2]: lower'],
    });

    const nfd = 'Orig[^\u00e9].\n\n[^\u00e9]: nfc';
    const pasted = elsewhere(copiedFrom('Low[^e\u0301].\n\n[^e\u0301]: nfd'));
    const out = pasteInto(nfd, pasted);
    const { refs, defs } = noteTypes(out);
    assert.equal(refs.length, 2);
    assert.equal(defs.length, 2);
    assert.equal(defs[0], '[^\u00e9]: nfc');
    assert.match(defs[1], /^\[\^e\u0301-2\]: nfd$/);
    assert.equal(refs[1], '[^e\u0301-2]');
  });

  test('multiple colliding defs inside a slice rename deterministically without hijacking', () => {
    const html = elsewhere(copiedFrom('X[^a].\n\n[^a]: first pasted\n\n[^a]: second pasted'));
    const out = pasteInto('Orig[^a].\n\n[^a]: orig', html);
    assert.deepEqual(noteTypes(out), {
      refs: ['[^a]', '[^a-2]'],
      defs: ['[^a]: orig', '[^a-2]: first pasted', '[^a-3]: second pasted'],
    });

    const noTargetCollision = pasteHtml(html);
    assert.deepEqual(noteTypes(noTargetCollision), {
      refs: ['[^a]'],
      defs: ['[^a]: first pasted', '[^a-2]: second pasted'],
    });

    // Orphan ref label inside the pasted slice is also reserved so the rename does not steal it.
    const withOrphan =
      '<p>P<span class="fwmd-note-ref" data-fwmd-own="other">[^a]</span> ' +
      '<span class="fwmd-note-ref" data-fwmd-own="other">[^a-2]</span></p>' +
      '<pre class="fwmd-note-def" data-fwmd-own="other"><code>[^a]: pasted</code></pre>';
    const outOrphan = after('Orig[^a].\n\n[^a]: orig', (view) => {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.doc.child(0).nodeSize - 1)));
      view.pasteHTML(withOrphan, event(view, 'paste'));
    });
    assert.ok(outOrphan.includes('[^a-2]'), outOrphan);
    assert.deepEqual(noteTypes(outOrphan), {
      refs: ['[^a]', '[^a-3]'],
      defs: ['[^a-3]: pasted', '[^a]: orig'],
    });
  });

  test('replacing the entire target document preserves the pasted label', () => {
    const html = elsewhere(copiedFrom('New[^a].\n\n[^a]: new note'));
    const out = pasteInto('Old[^a].\n\n[^a]: old note', html, { replaceAll: true });
    assert.equal(out, 'New[^a].\n\n[^a]: new note');
  });

  test('cross-window note_def allows safe https and silfw links', () => {
    const source = 'See[^a].\n\n[^a]: [docs](https://example.com) and [fw](silfw://localhost/item?x=1)';
    const out = pasteHtml(elsewhere(copiedFrom(source)));
    assert.equal(out, source);
    assert.deepEqual(noteTypes(out), {
      refs: ['[^a]'],
      defs: ['[^a]: [docs](https://example.com) and [fw](silfw://localhost/item?x=1)'],
    });
  });

  test('gloss block and fenced_div round-trip cleanly across windows', () => {
    const gloss = '```{#g1 .gloss lang=ta}\n\\tx-ta  நூல்\n\\ge-en  book\n```';
    assert.equal(pasteHtml(elsewhere(copiedFrom(gloss))), gloss);

    const div = '::: {#d1 .note lang=fr dir=ltr}\n\nBonjour *monde*\n\n:::';
    assert.equal(pasteHtml(elsewhere(copiedFrom(div))), div);

    const viaDiv = '::: {.v}\n\nneno\n\n:::';
    assert.equal(pasteHtml(elsewhere(copiedFrom(viaDiv))), viaDiv);
  });
});

describe('hostile external HTML posing as footnotes is rejected', () => {
  const nodeTypes = (html) => {
    const types = [];
    after('', (view) => {
      all(view);
      view.pasteHTML(html, event(view, 'paste'));
      view.state.doc.descendants((node) => {
        if (node.type.name === 'note_def' || node.type.name === 'note_ref' || node.type.name === 'raw_html_block' || node.type.name === 'raw_html_inline') {
          types.push(node.type.name);
        }
      });
    });
    return types;
  };

  const hostileDefs = [
    ['raw script tag', '<pre class="fwmd-note-def"><code>[^a]: &lt;script&gt;alert(1)&lt;/script&gt;</code></pre>'],
    ['raw img onerror', '<pre class="fwmd-note-def"><code>[^a]: &lt;img src=x onerror=alert(1)&gt;</code></pre>'],
    ['trailing raw HTML block', '<pre class="fwmd-note-def"><code>[^a]: ok\n\n&lt;script&gt;alert(1)&lt;/script&gt;</code></pre>'],
    ['javascript link', '<pre class="fwmd-note-def"><code>[^a]: [x](javascript:alert(1))</code></pre>'],
    ['entity-obfuscated javascript link', '<pre class="fwmd-note-def"><code>[^a]: [x](java&amp;#x73;cript:alert(1))</code></pre>'],
    ['C0 hex entity javascript link (0x01)', '<pre class="fwmd-note-def"><code>[^a]: [x](&amp;#x01;javascript:alert(1))</code></pre>'],
    ['C0 dec entity javascript link (1)', '<pre class="fwmd-note-def"><code>[^a]: [x](&amp;#1;javascript:alert(1))</code></pre>'],
    ['C0 hex entity javascript link (0x0e)', '<pre class="fwmd-note-def"><code>[^a]: [x](&amp;#x0e;javascript:alert(1))</code></pre>'],
    ['C0 entity inside silfw url', '<pre class="fwmd-note-def"><code>[^a]: [x](silfw://a&amp;#x01;b)</code></pre>'],
    ['javascript image', '<pre class="fwmd-note-def"><code>[^a]: ![x](javascript:alert(1))</code></pre>'],
    ['raw html inline inside image alt', '<pre class="fwmd-note-def"><code>[^a]: ![`&lt;script&gt;alert(1)&lt;/script&gt;`{=html}](https://example.com/a.png)</code></pre>'],
    ['javascript image inside image alt', '<pre class="fwmd-note-def"><code>[^a]: ![![y](javascript:alert(1))](https://example.com/a.png)</code></pre>'],
    ['raw img tag inside image alt', '<pre class="fwmd-note-def"><code>[^a]: ![&lt;img src=x onerror=alert(1)&gt;](https://example.com/a.png)</code></pre>'],
    ['onclick span inside image alt', '<pre class="fwmd-note-def"><code>[^a]: ![[x]{onclick="alert(1)"}](https://example.com/a.png)</code></pre>'],
    ['javascript autolink', '<pre class="fwmd-note-def"><code>[^a]: &lt;javascript:alert(1)&gt;</code></pre>'],
    ['file link', '<pre class="fwmd-note-def"><code>[^a]: [x](file:///etc/passwd)</code></pre>'],
    ['data html link', '<pre class="fwmd-note-def"><code>[^a]: [x](data:text/html,&lt;script&gt;1&lt;/script&gt;)</code></pre>'],
    ['link reference def with javascript', '<pre class="fwmd-note-def"><code>[link]: javascript:alert(1)</code></pre>'],
    ['link reference def with https', '<pre class="fwmd-note-def"><code>[link]: https://example.com</code></pre>'],
    ['nested link ref def with javascript', '<pre class="fwmd-note-def"><code>[^a]: note\n\n    [link]: javascript:alert(1)</code></pre>'],
    ['nested link ref def with https', '<pre class="fwmd-note-def"><code>[^a]: note\n\n    [link]: https://example.com</code></pre>'],
    ['raw HTML fence inside note', '<pre class="fwmd-note-def"><code>[^a]:\n    ```{=html}\n    &lt;script&gt;1&lt;/script&gt;\n    ```</code></pre>'],
    ['raw HTML inline attr inside note', '<pre class="fwmd-note-def"><code>[^a]: `&lt;b&gt;`{=html}</code></pre>'],
    ['onclick attribute on span inside note', '<pre class="fwmd-note-def"><code>[^a]: [x]{onclick="alert(1)"}</code></pre>'],
    ['href attribute line inside note', '<pre class="fwmd-note-def"><code>[^a]:\n    {href="javascript:alert(1)"}\n    hi</code></pre>'],
    ['src attribute line inside note', '<pre class="fwmd-note-def"><code>[^a]:\n    {src="javascript:alert(1)"}\n    hi</code></pre>'],
    ['unsafe nested footnote def', '<pre class="fwmd-note-def"><code>[^a]:\n    [^b]: &lt;script&gt;1&lt;/script&gt;</code></pre>'],
    ['child element injected beside code', '<pre class="fwmd-note-def"><code>[^a]: ok</code><img src=x onerror=alert(1)></pre>'],
    ['non-footnote content', '<pre class="fwmd-note-def"><code>just a code block</code></pre>'],
  ];

  for (const [name, html] of hostileDefs) {
    test(`rejects note_def with ${name}`, () => {
      assert.deepEqual(nodeTypes(html), [], html);
    });
  }

  const hostileRefs = [
    ['whitespace in label', '<p>a<span class="fwmd-note-ref">[^a b]</span></p>'],
    ['newline in label', '<p>a<span class="fwmd-note-ref">[^a\nb]</span></p>'],
    ['bracket in label', '<p>a<span class="fwmd-note-ref">[^a[b]]</span></p>'],
    ['empty label', '<p>a<span class="fwmd-note-ref">[^]</span></p>'],
    ['trailing HTML text', '<p>a<span class="fwmd-note-ref">[^a]&lt;script&gt;</span></p>'],
    ['injected child element', '<p>a<span class="fwmd-note-ref">[^a]<img src=x onerror=alert(1)></span></p>'],
    ['plain text', '<p>a<span class="fwmd-note-ref">not-a-ref</span></p>'],
  ];

  for (const [name, html] of hostileRefs) {
    test(`rejects note_ref with ${name}`, () => {
      assert.deepEqual(nodeTypes(html), [], html);
    });
  }
});

describe('hostile extraAttrs from another window are stripped while safe attributes stay (#207)', () => {
  const hostileAttrs = JSON.stringify({
    extraAttrs: [
      ['onclick', 'alert(1)'],
      ['on\u0000click', 'alert(0)'],
      ['ONMOUSEOVER', 'alert(2)'],
      ['style', 'color:red'],
      ['href', 'javascript:alert(1)'],
      ['src', 'javascript:alert(2)'],
      ['srcdoc', '<script>alert(1)</script>'],
      ['srcset', 'javascript:alert(1)'],
      ['formaction', 'javascript:alert(3)'],
      ['action', 'javascript:alert(4)'],
      ['poster', 'javascript:alert(5)'],
      ['cite', 'javascript:alert(6)'],
      ['data', 'javascript:alert(7)'],
      ['codebase', 'javascript:alert(8)'],
      ['ping', 'https://evil.example'],
      ['usemap', '#evil'],
      ['longdesc', 'javascript:alert(9)'],
      ['background', 'javascript:alert(10)'],
      ['xmlns', 'http://evil.example'],
      ['xlink:href', 'javascript:alert(11)'],
      ['xlink:show', 'new'],
      ['raw', '<b>x</b>'],
      ['=html', '<b>y</b>'],
      ['data-info', '{=html}'],
      ['data-fence', '~~~'],
      ['data-raw', 'evil'],
      ['data-via', 'v'],
      ['data-guid', 'evil-guid'],
      ['data-fwmd-gloss-raw', '\\tx pwned'],
      ['data-fwmd-own', 'forged'],
      ['data-fwmd-front-matter', 'true'],
      ['guid', 'abc'],
      ['data-note', 'ok'],
      ['custom', 'kept'],
    ],
  });
  const encoded = hostileAttrs.replace(/'/g, '&#39;');
  const assertOnlySafeAttrs = (out) => {
    for (const bad of [
      'onclick',
      'on\u0000click',
      'ONMOUSEOVER',
      'style=',
      'href=',
      'src=',
      'srcdoc',
      'srcset',
      'formaction',
      'action=',
      'poster=',
      'cite=',
      'data=',
      'codebase',
      'ping=',
      'usemap',
      'longdesc',
      'background',
      'xmlns',
      'xlink:href',
      'xlink:show',
      'raw=',
      '=html',
      'data-info',
      'data-fence',
      'data-raw',
      'data-via',
      'data-guid',
      'data-fwmd-',
    ]) {
      assert.ok(!out.includes(bad), `unexpected ${bad} in ${out}`);
    }
    assert.ok(out.includes('guid=abc'), `missing guid=abc in ${out}`);
    assert.ok(out.includes('data-note=ok'), `missing data-note=ok in ${out}`);
    assert.ok(out.includes('custom=kept'), `missing custom=kept in ${out}`);
  };

  const cases = [
    ['fenced div', `<div data-fwmd-div="true" data-fwmd-attrs='${encoded}'><p>hi</p></div>`],
    ['fenced div with explicit other window mark', `<div data-fwmd-div="true" data-fwmd-own="other" data-fwmd-attrs='${encoded}'><p>hi</p></div>`],
    ['ws span', `<p><span data-fwmd-ws="true" data-fwmd-attrs='${JSON.stringify({ lang: 'fr', extraAttrs: JSON.parse(hostileAttrs).extraAttrs })}'>hi</span></p>`],
    ['heading', `<h2 data-fwmd-attrs='${encoded}'>hi</h2>`],
    ['paragraph', `<p data-fwmd-attrs='${encoded}'>hi</p>`],
    ['table', `<table data-fwmd-attrs='${encoded}'><tr><th>A</th></tr><tr><td>a</td></tr></table>`],
    ['code block', `<pre data-fwmd-attrs='${encoded}'><code>hi</code></pre>`],
    ['gloss block pre', `<pre class="fwmd-gloss" data-fwmd-own="other" data-fwmd-attrs='${encoded}'><code>\\tx a</code></pre>`],
    ['gloss block table', `<table data-fwmd-gloss-raw="\\tx a" data-fwmd-own="other" data-fwmd-attrs='${encoded}'><tr><td>a</td></tr></table>`],
    ['link', `<p><a href="https://example.com" data-fwmd-own="other" data-fwmd-attrs='${encoded}'>hi</a></p>`],
    ['image', `<p><img src="https://example.com/a.png" alt="a" data-fwmd-own="other" data-fwmd-attrs='${encoded}'></p>`],
  ];

  for (const [name, html] of cases) {
    test(`${name} from another window drops hostile extraAttrs and keeps safe ones`, () => {
      const out = pasteHtml(html);
      assertOnlySafeAttrs(out);
    });
  }

  test('table cell from another window drops hostile extraAttrs and keeps safe ones', () => {
    const html = `<table><tr><th>H</th></tr><tr><td data-fwmd-attrs='${encoded}'>cell</td></tr></table>`;
    let attrs;
    after('', (view) => {
      all(view);
      view.pasteHTML(html, event(view, 'paste'));
      view.state.doc.descendants((node) => {
        if (node.type.name === 'table_cell') attrs = node.attrs.extraAttrs;
      });
    });
    assert.deepEqual(attrs, [
      ['guid', 'abc'],
      ['data-note', 'ok'],
      ['custom', 'kept'],
    ]);
  });

  test('same-window copy keeps all extraAttrs verbatim on divs, spans, headings, tables, code blocks, and glosses', () => {
    const sources = [
      '::: {style=color:red raw=x guid=abc}\n\nhi\n\n:::',
      '[hi]{lang=fr style=color:red raw=x guid=abc}',
      '## hi {style=color:red raw=x guid=abc}',
      '```{style=color:red raw=x guid=abc}\nhi\n```',
      '```{.gloss style=color:red raw=x guid=abc}\n\\tx a\n```',
    ];
    for (const source of sources) {
      assert.equal(carried(source), source);
    }

    // Table with extraAttrs on the table node and a cell.
    let html;
    after('| H |\n| --- |\n| cell |', (view) => {
      const tablePos = find(view, 'table');
      const cellPos = find(view, 'table_cell');
      const extra = [['style', 'color:red'], ['raw', 'x'], ['guid', 'abc']];
      let tr = view.state.tr.setNodeMarkup(tablePos, null, { ...view.state.doc.nodeAt(tablePos).attrs, extraAttrs: extra });
      tr = tr.setNodeMarkup(cellPos, null, { ...tr.doc.nodeAt(cellPos).attrs, extraAttrs: extra });
      view.dispatch(tr.setSelection(new AllSelection(tr.doc)));
      html = copy(view);
    });
    const out = after('', (view) => {
      all(view);
      view.pasteHTML(html, event(view, 'paste'));
    });
    assert.equal(out, '{style=color:red raw=x guid=abc}\n\n| H |\n| --- |\n| [cell]{style=color:red raw=x guid=abc} |');
  });

  test('external data-info and data-fwmd-gloss-raw cannot escalate across a same-window copy/paste', () => {
    const codeHtml = `<pre data-fwmd-attrs='${JSON.stringify({ extraAttrs: [['data-info', '{=html}']] })}'><code>&lt;script&gt;alert(1)&lt;/script&gt;</code></pre>`;
    const recopiedCode = carried(pasteHtml(codeHtml));
    assert.ok(!recopiedCode.includes('data-info'), recopiedCode);
    assert.ok(!recopiedCode.includes('{=html}'), recopiedCode);

    const glossHtml = `<pre class="fwmd-gloss" data-fwmd-own="other" data-fwmd-attrs='${JSON.stringify({ extraAttrs: [['data-info', '{=html}']] })}'><code>\\tx a</code></pre>`;
    const recopiedGloss = carried(pasteHtml(glossHtml));
    assert.ok(!recopiedGloss.includes('data-info'), recopiedGloss);
    assert.ok(!recopiedGloss.includes('{=html}'), recopiedGloss);

    const tableHtml = `<table data-fwmd-attrs='${JSON.stringify({ extraAttrs: [['data-fwmd-gloss-raw', '\\tx pwned']] })}'><tr><th>H</th></tr><tr><td>c</td></tr></table>`;
    const pastedTable = pasteHtml(tableHtml);
    assert.ok(!pastedTable.includes('data-fwmd-gloss-raw'), pastedTable);
    assert.ok(!pastedTable.includes('pwned'), pastedTable);
    let recopiedTypes = [];
    let html;
    after('', (view) => {
      all(view);
      view.pasteHTML(tableHtml, event(view, 'paste'));
      all(view);
      html = copy(view);
    });
    after('', (view) => {
      all(view);
      view.pasteHTML(html, event(view, 'paste'));
      view.state.doc.descendants((node) => {
        if (node.type.name === 'table' || node.type.name === 'gloss_block') recopiedTypes.push(node.type.name);
      });
    });
    assert.deepEqual(recopiedTypes, ['table']);
  });

  test('same-window code block with empty info clears data-info in fenceDom', () => {
    let copiedHtml;
    let infoAfter;
    after('```\nhi\n```', (view) => {
      const at = find(view, 'code_block');
      const node = view.state.doc.nodeAt(at);
      view.dispatch(
        view.state.tr.setNodeMarkup(at, null, { ...node.attrs, info: '', extraAttrs: [['data-info', '{=html}']] }),
      );
      all(view);
      copiedHtml = copy(view);
    });
    assert.ok(!copiedHtml.includes('data-info="{=html}"'), copiedHtml);
    after('', (view) => {
      all(view);
      view.pasteHTML(copiedHtml, event(view, 'paste'));
      infoAfter = view.state.doc.nodeAt(find(view, 'code_block')).attrs.info;
    });
    assert.equal(infoAfter, '');
  });
});
