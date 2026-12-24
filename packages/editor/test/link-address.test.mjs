// #185: the parser gives back an address percent-encoded, and the document holds it as typed.
import assert from 'node:assert/strict';
import test, { describe } from 'node:test';

import { TextSelection } from 'prosemirror-state';

import { getActiveLinkAttrs, parseFwmd, serializeFwmd, setLink } from '../dist/index.js';
import { getPlainParser } from '../dist/parse.js';
import { open } from './_operate.mjs';

const ADDRESSES = [
  'https://example.org/é',
  'https://example.org/a b',
  'https://example.org/[x]',
  'https://example.org/<x>',
  'https://example.org/100%',
  'https://example.org/%',
  'https://é.org/',
  'https://דוגמה.org/x',
  'https://example.org/שלום',
  'https://example.org/ខ្មែរ?q=ü#ß',
  'mailto:é@é.org',
  '/lexicon/é',
  'a\\b',
];

/** The addresses that `<address>` cannot say, or would show as other text. */
const NOT_AUTOLINKS = ['https://example.org/a b', 'https://example.org/<x>', 'https://example.org/%C3%A9', 'https://xn--9ca.org/'];

/** Sets `href` on the word `word`, or with `typed` at a caret, where the address is also the text. */
function link(source, href, typed) {
  const h = open(source);
  let at;
  h.view.state.doc.descendants((node, pos) => {
    if (at === undefined && node.isText && node.text.includes('word')) at = pos + node.text.indexOf('word');
  });
  h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, at + 1)));
  if (typed) h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, at + 4)));
  setLink(href)(h.view.state, h.view.dispatch, h.view);
  return h;
}

const addressesIn = (markdown) => {
  const out = [];
  parseFwmd(markdown).doc.descendants((node) => {
    for (const mark of node.marks) if (mark.type.name === 'link') out.push(mark.attrs.href);
  });
  return out;
};

describe('an address set in the link box', () => {
  for (const href of ADDRESSES) {
    for (const typed of /[ <]/.test(href) ? [false] : [false, true]) {
      test(`${href}${typed ? ' as its own text' : ''}`, () => {
        const h = link(typed ? 'see word here\n' : 'see [word](https://example.org/x) here\n', href, typed);
        try {
          assert.deepEqual(h.rewrites, []);
          assert.equal(getActiveLinkAttrs(h.view.state)?.href ?? href, href, 'the box shows it as typed');
          assert.equal(addressesIn(h.text()).length, 1, h.text());
        } finally {
          h.destroy();
        }
      });
    }
  }

  test('is written no less plainly than one in plain letters', () => {
    for (const href of ['https://example.org/e', 'https://example.org/é']) {
      const h = link('# T\nsee [word](https://example.org/x)\n', href);
      assert.equal(h.text(), `# T\nsee [word](${href})\n`);
      h.destroy();
    }
  });

  for (const href of ['javascript:alert(1)', 'data:text/html,x']) {
    test(`${href}, which the parser refuses, is reported`, () => {
      const h = link('see [word](https://example.org/x) here\n', href);
      assert.equal(h.rewrites.length, 1);
      h.destroy();
    });
  }
});

describe('a written text that reads as shown', () => {
  test('a picture with such an address is not reported', () => {
    const prev = parseFwmd('x\n');
    const { schema } = prev.doc.type;
    for (const src of ['é.png', 'a b/שלום.png', 'https://é.org/100%.png']) {
      const picture = schema.nodes.image.create({ src, alt: 'p' });
      const doc = schema.nodes.doc.create(null, schema.nodes.paragraph.create(null, picture));
      assert.deepEqual(serializeFwmd(doc, prev).rewritten, [], src);
    }
  });

  test('a reference link and its definition stay quiet', () => {
    const prev = parseFwmd('[word][r] here\n\n[r]: https://é.org/ខ្មែរ\n');
    const { doc } = prev;
    const changed = doc.type.create(null, [doc.child(0).copy(doc.child(0).content.addToEnd(doc.type.schema.text(' too')))]);
    assert.deepEqual(serializeFwmd(changed, prev).rewritten, []);
  });
});

describe('an address put in as its own text, which `<address>` cannot say', () => {
  for (const href of NOT_AUTOLINKS) {
    test(href, () => {
      const h = link('see word here\n', href, true);
      try {
        assert.deepEqual(h.rewrites, []);
        assert.ok(h.text().includes(`](`) && h.text().includes('https://'), h.text());
        const shown = [];
        parseFwmd(h.text()).doc.descendants((node) => {
          if (node.marks.some((m) => m.type.name === 'link')) shown.push(node.text);
        });
        assert.deepEqual(shown, [href]);
      } finally {
        h.destroy();
      }
    });
  }
});

describe('a text that reads back with another address', () => {
  const md = getPlainParser();
  let swap = null;
  md.core.ruler.push('test_swap', (state) => {
    if (swap === null) return;
    for (const block of state.tokens) {
      for (const t of block.children ?? []) if (t.type === 'link_open') t.attrSet('href', md.normalizeLink(swap));
      for (const t of block.children ?? []) if (t.type === 'image') t.attrSet('src', md.normalizeLink(swap));
    }
  });
  const prev = parseFwmd('x\n');
  const { schema } = prev.doc.type;
  const linked = (href) => schema.text('word', [schema.marks.link.create({ href })]);
  const picture = (src) => schema.nodes.image.create({ src, alt: 'p' });

  /** Writes a paragraph holding `shown`, which reads back with the address `read`. */
  function reported(shown, read, make) {
    swap = read;
    try {
      const doc = schema.nodes.doc.create(null, schema.nodes.paragraph.create(null, make(shown)));
      return serializeFwmd(doc, prev).rewritten.length;
    } finally {
      swap = null;
    }
  }

  for (const [name, make] of [['link', linked], ['picture', picture]]) {
    test(`is reported for a ${name}`, () => {
      assert.equal(reported('a/é', 'a/é', make), 0);
      assert.equal(reported('a/é', 'a/e', make), 1);
      assert.equal(reported('a%2Fb', 'a/b', make), 1);
      assert.equal(reported('a/é', '', make), 1);
    });
  }
});
