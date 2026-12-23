// A gloss copied out arrives as an aligned table and as readable plain text, and comes back into the editor exactly.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test, { describe } from 'node:test';

import { AllSelection, NodeSelection } from 'prosemirror-state';

import { open } from './_operate.mjs';

const event = (view, name) => new view.dom.ownerDocument.defaultView.Event(name);
const select = (view, selection) => view.dispatch(view.state.tr.setSelection(selection));
const all = (view) => select(view, new AllSelection(view.state.doc));

/** An editor holding `source`, for as long as `act` runs. */
function using(source, act) {
  const h = open(source);
  try {
    return act(h.view, h);
  } finally {
    h.destroy();
  }
}

/** What Copy puts on the clipboard for everything in `source`. */
const copied = (source) =>
  using(source, (view) => {
    all(view);
    const { dom, text } = view.serializeForClipboard(view.state.selection.content());
    return { html: dom.innerHTML, dom: dom.cloneNode(true), text };
  });

const pasted = (html) =>
  using('', (view, h) => {
    all(view);
    view.pasteHTML(html, event(view, 'paste'));
    return { text: h.text(), glosses: glossesOf(view.state.doc) };
  });

const glossesOf = (doc) => {
  const found = [];
  doc.descendants((node) => {
    if (node.type.name === 'gloss_block') found.push(node.attrs);
  });
  return found;
};

const elsewhere = (html) => html.replace(/data-fwmd-own="[^"]*"/g, 'data-fwmd-own="other"');
const rows = (dom) => [...dom.querySelectorAll('tr')].map((tr) => [...tr.children].map((td) => td.textContent));

const META = '---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\n';
const WORDS = [
  '```{#ex1 .gloss}',
  '\\tx-seh  ndapalita mwana',
  '\\mb-seh  nda-pa-lit-a mw-ana',
  '\\ge-en   1SG-PST-buy-FV CL1-child',
  "\\ft-en   'I bought a child.'",
  "\\lt-en   'I-bought child.'",
  '```',
].join('\n');

describe('a copied gloss is a table of aligned words', () => {
  test('a column per morpheme, a word over its morphemes, the number in front and the translations below', () => {
    const { dom } = copied(META + WORDS);
    const table = dom.querySelector('table');
    assert.deepEqual(rows(table), [
      ['(1)', 'ndapalita', 'mwana'],
      ['nda-', 'pa-', 'lit-', 'a', 'mw-', 'ana'],
      ['1SG-', 'PST-', 'buy-', 'FV', 'CL1-', 'child'],
      ["'I bought a child.'"],
      ["Lit: 'I-bought child.'"],
    ]);
    const [words, , , free] = table.querySelectorAll('tr');
    assert.deepEqual([...words.children].map((td) => td.getAttribute('colspan')), [null, '4', '2']);
    assert.equal(words.children[0].getAttribute('rowspan'), '5');
    assert.equal(free.children[0].getAttribute('colspan'), '6');
    assert.equal(words.children[1].lang, 'seh');
    assert.equal(free.children[0].lang, 'en');
    assert.match(words.children[1].getAttribute('style'), /border: none/);
    assert.equal(dom.querySelector('style'), null);
    assert.ok(!/\\(tx|mb|ge|ft|lt)/.test(table.textContent), table.textContent);
  });

  test('a right-to-left gloss, with its direction and font', () => {
    const source = readFileSync(new URL('../../../fixtures/l2-gloss-rtl/input.md', import.meta.url), 'utf8');
    const table = copied(source).dom.querySelector('table');
    assert.equal(table.getAttribute('dir'), 'rtl');
    const word = table.querySelector('td[lang="ar"]');
    assert.equal(word.dir, 'rtl');
    assert.match(word.style.fontFamily, /Scheherazade New/);
    assert.equal(table.querySelector('td[lang="en"]').dir, 'ltr');
    assert.equal(table.querySelector('tr').lastElementChild.textContent, '(1)');
  });

  test('a category tier, and text that looks like HTML stays text', () => {
    const source = '```{.gloss}\n\\tx-ta நூல்<b>\n\\mb-ta நூல்\n\\ge-en <i>book</i>\n\\ps-en N\n\\sn *\n```';
    const table = copied(source).dom.querySelector('table');
    assert.deepEqual(rows(table), [['(1)', 'நூல்<b>'], ['நூல்'], ['<i>book</i>'], ['N']]);
    assert.equal(table.querySelector('b, i'), null);
  });

  test('a gloss copied out of a div with a language keeps its number', () => {
    using('::: {lang=ta}\n\n```{.gloss}\n\\tx a\n```\n\n:::', (view) => {
      let at;
      view.state.doc.descendants((node, pos) => {
        if (node.type.name === 'gloss_block') at = pos;
      });
      select(view, NodeSelection.create(view.state.doc, at));
      const { dom } = view.serializeForClipboard(view.state.selection.content());
      assert.equal(dom.querySelector('td[rowspan]')?.textContent, '(1)');
    });
  });

  test('two examples keep their own numbers', () => {
    const one = '```{.gloss}\n\\tx a\n```';
    const { dom, text } = copied(`${one}\n\n${one}`);
    assert.deepEqual([...dom.querySelectorAll('td[rowspan]')].map((td) => td.textContent), ['(1)', '(2)']);
    assert.equal(text, '(1)  a\n\n(2)  a');
  });

  test('a gloss that cannot be read is its source', () => {
    const source = '```{.gloss}\n\\ge b\n```';
    const { dom, text } = copied(source);
    assert.equal(dom.querySelector('table'), null);
    assert.equal(dom.querySelector('pre').textContent, '\\ge b');
    assert.equal(text, source);
  });

  test('a program that gives back the table without our attributes gives an ordinary table with every text', () => {
    const { html } = copied(META + WORDS);
    const plain = pasted(html.replace(/ (class|data-[\w-]+)="[^"]*"/g, ''));
    assert.equal(plain.glosses.length, 0);
    for (const text of ['(1)', 'ndapalita', 'mwana', 'nda-', 'child', "'I bought a child.'", "'I-bought child.'"]) {
      assert.ok(plain.text.includes(text), `${text} in ${plain.text}`);
    }
  });
});

describe('every gloss of the fixtures comes back exactly', () => {
  const fixtures = new URL('../../../fixtures/', import.meta.url);
  const cases = readdirSync(fixtures).flatMap((name) => {
    try {
      const source = readFileSync(new URL(`${name}/input.md`, fixtures), 'utf8');
      return source.includes('gloss') ? [[name, source]] : [];
    } catch {
      return [];
    }
  });
  const extra = [
    ['Tamil', '```{.gloss lang=ta k="a b"}\n\\tx-ta  அவன் வந்தான்\n\\mb-ta  அவன் வா-ந்த்-ஆன்\n\\ge-en  he come-PST-3SGM\n```'],
    ['a fenced gloss with blank lines and tabs', '~~~~gloss extra\n\n\\tx a\tb  \n\n~~~~'],
  ];
  let seen = 0;
  for (const [name, source] of [...cases, ...extra]) {
    test(name, () => {
      using(source, (view) => {
        const found = [];
        view.state.doc.descendants((node, pos) => {
          if (node.type.name === 'gloss_block') found.push([pos, node.attrs]);
        });
        for (const [pos, attrs] of found) {
          seen++;
          select(view, NodeSelection.create(view.state.doc, pos));
          const html = view.serializeForClipboard(view.state.selection.content()).dom.innerHTML;
          for (const from of [html, elsewhere(html)]) {
            const back = pasted(from).glosses;
            assert.equal(back.length, 1, from);
            assert.equal(back[0].raw, attrs.raw);
            assert.deepEqual(back[0], attrs);
          }
        }
      });
    });
  }
  test('the fixtures held glosses', () => assert.ok(seen > 30, String(seen)));

  test('among other blocks, from this window and from another', () => {
    const source = `un\n\n> ${WORDS.replace(/\n/g, '\n> ')}\n\n- ${WORDS.replace('#ex1 ', '').replace(/\n/g, '\n  ')}\n\ndeux`;
    const saved = using(source, (view, h) => h.text());
    const { html } = copied(source);
    assert.equal(pasted(html).text, saved);
    assert.equal(pasted(elsewhere(html)).text, saved);
  });

  test('the `<pre>` an older version copies still comes back', () => {
    const html =
      '<pre class="fwmd-gloss" data-fwmd-attrs="{&quot;id&quot;:&quot;g1&quot;,&quot;classes&quot;:[&quot;gloss&quot;],&quot;lang&quot;:null,&quot;dir&quot;:null,&quot;extraAttrs&quot;:[]}" data-fence="```" data-fwmd-own="old"><code>\\tx a</code></pre>';
    assert.equal(pasted(html).text, '```{#g1 .gloss}\n\\tx a\n```');
  });
});

describe('copying as plain text reads as the page does', () => {
  test('words above their glosses, aligned with spaces', () => {
    assert.equal(
      copied(META + WORDS).text.split('\n\n').at(-1),
      [
        '(1)  ndapalita       mwana',
        '     nda-pa-lit-a    mw-ana',
        '     1SG-PST-buy-FV  CL1-child',
        "     'I bought a child.'",
        "     Lit: 'I-bought child.'",
      ].join('\n'),
    );
  });

  test('lists with their markers, nested and numbered from their start', () => {
    const source = '- a\n  - b\n    1. c\n    2. d\n- e\n\nx\n\n3. f\n4. g';
    assert.equal(copied(source).text, source);
    assert.equal(copied('1. a\n\n   more\n\n2. b').text, '1. a\n\n   more\n\n2. b');
  });

  test('a table row is one line with tabs between the cells', () => {
    assert.equal(copied('x\n\n| A | B |\n| --- | --- |\n| one |  |\n\ny').text, 'x\n\nA\tB\none\t\n\ny');
  });
});
