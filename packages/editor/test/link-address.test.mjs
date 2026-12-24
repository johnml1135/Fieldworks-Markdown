// #185: the parser gives back an address percent-encoded, and the document holds it as typed.
import assert from 'node:assert/strict';
import test, { describe } from 'node:test';

import { DOMParser as PmDOMParser } from 'prosemirror-model';
import { TextSelection } from 'prosemirror-state';

import {
  CUSTOM_BLOCK_HTML_POLICY,
  fwmdSchema,
  getActiveLinkAttrs,
  parseFwmd,
  serializeFwmd,
  setLink,
  toggleBold,
} from '../dist/index.js';
import { sanitizeUrl } from '../dist/html-sanitize.js';
import { isSafePastedNoteDef } from '../dist/notes.js';
import { getPlainParser } from '../dist/parse.js';
import { captionText } from '../dist/serialize.js';
import { JSDOM } from 'jsdom';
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

/** The addresses that `<address>` cannot say. */
const NOT_AUTOLINKS = ['https://example.org/a b', 'https://example.org/<x>'];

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

  for (const href of ['javascript:alert(1)', 'data:text/html,x', 'vbscript:msgbox(1)', 'file:///etc/passwd', 'java\tscript:alert(1)', '&#x01;javascript:alert(1)']) {
    test(`${JSON.stringify(href)}, which the parser refuses, is reported`, () => {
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

describe('#192: editing beside a link or image keeps its address as written', () => {
  const rows = [
    { name: 'IDN host', source: 'see [w](https://é.org/x) tail\n', expectedAddr: 'https://é.org/x', expectedWritten: '[w](https://é.org/x)' },
    { name: 'bare percent', source: 'see [w](https://example.org/%) tail\n', expectedAddr: 'https://example.org/%', expectedWritten: '[w](https://example.org/%)' },
    { name: 'brackets', source: 'see [w](https://example.org/[x]) tail\n', expectedAddr: 'https://example.org/[x]', expectedWritten: '[w](https://example.org/[x])' },
    { name: 'percent-encoded UTF-8', source: 'see [w](https://example.org/%C3%A9) tail\n', expectedAddr: 'https://example.org/%C3%A9', expectedWritten: '[w](https://example.org/%C3%A9)' },
    { name: 'space in angle brackets', source: 'see [w](<a b>) tail\n', expectedAddr: 'a b', expectedWritten: '[w](<a b>)' },
    { name: 'unbalanced paren in angle brackets', source: 'see [w](<a(b>) tail\n', expectedAddr: 'a(b', expectedWritten: '[w](<a(b>)' },
    { name: 'IDN autolink', source: 'see <https://é.org/x> tail\n', expectedAddr: 'https://é.org/x', expectedWritten: '<https://é.org/x>' },
    { name: 'percent-encoded autolink', source: 'see <https://example.org/%C3%A9> tail\n', expectedAddr: 'https://example.org/%C3%A9', expectedWritten: '<https://example.org/%C3%A9>' },
    { name: 'punycode autolink', source: 'see <https://xn--9ca.org/> tail\n', expectedAddr: 'https://xn--9ca.org/', expectedWritten: '<https://xn--9ca.org/>' },
  ];

  for (const row of rows) {
    test(`${row.name}: typing, bolding beside, and link box keep address as written`, () => {
      const h = open(row.source);
      try {
        // Place caret inside the link first and verify the link box shows the unencoded address.
        let linkPos;
        h.view.state.doc.descendants((node, pos) => {
          if (linkPos === undefined && node.isText && node.marks.some((m) => m.type.name === 'link')) linkPos = pos;
        });
        assert.ok(linkPos !== undefined);
        h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, linkPos, linkPos + 1)));
        assert.equal(getActiveLinkAttrs(h.view.state)?.href, row.expectedAddr);

        // Type beside the link.
        let tailPos;
        h.view.state.doc.descendants((node, pos) => {
          if (tailPos === undefined && node.isText && node.text.includes('tail')) tailPos = pos + node.text.indexOf('tail');
        });
        h.view.dispatch(h.view.state.tr.insertText('new ', tailPos));
        assert.deepEqual(h.rewrites, []);
        assert.ok(h.text().includes(row.expectedWritten), `expected ${row.expectedWritten} in ${h.text()}`);

        // Structural edit: bold the word beside the link.
        let newTailPos;
        h.view.state.doc.descendants((node, pos) => {
          if (newTailPos === undefined && node.isText && node.text.includes('tail')) newTailPos = pos + node.text.indexOf('tail');
        });
        h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, newTailPos, newTailPos + 4)));
        toggleBold()(h.view.state, h.view.dispatch, h.view);
        assert.deepEqual(h.rewrites, []);
        assert.ok(h.text().includes(row.expectedWritten), `after bold: expected ${row.expectedWritten} in ${h.text()}`);
        assert.deepEqual(addressesIn(h.text()), [row.expectedAddr]);
      } finally {
        h.destroy();
      }
    });
  }

  test('images, tables, captions, and reference links keep addresses as written', () => {
    const imgCases = [
      ['![alt](https://é.org/100%.png) tail\n', '![alt](https://é.org/100%.png)'],
      ['![alt](<a b/é.png>) tail\n', '![alt](<a b/é.png>)'],
      ['![alt](https://example.org/%C3%A9.png) tail\n', '![alt](https://example.org/%C3%A9.png)'],
    ];
    for (const [source, expected] of imgCases) {
      const h = open(source);
      try {
        let tailPos;
        h.view.state.doc.descendants((node, pos) => {
          if (tailPos === undefined && node.isText && node.text.includes('tail')) tailPos = pos + node.text.indexOf('tail');
        });
        h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, tailPos, tailPos + 4)));
        toggleBold()(h.view.state, h.view.dispatch, h.view);
        assert.deepEqual(h.rewrites, []);
        assert.ok(h.text().includes(expected), `expected ${expected} in ${h.text()}`);
      } finally {
        h.destroy();
      }
    }

    // Table cell
    const tableSrc = '| Link |\n| --- |\n| [w](https://é.org/x) [s](<a b>) tail |\n';
    const th = open(tableSrc);
    try {
      let tailPos;
      th.view.state.doc.descendants((node, pos) => {
        if (tailPos === undefined && node.isText && node.text.includes('tail')) tailPos = pos + node.text.indexOf('tail');
      });
      th.view.dispatch(th.view.state.tr.setSelection(TextSelection.create(th.view.state.doc, tailPos, tailPos + 4)));
      toggleBold()(th.view.state, th.view.dispatch, th.view);
      assert.deepEqual(th.rewrites, []);
      assert.ok(th.text().includes('[w](https://é.org/x)'), th.text());
      assert.ok(th.text().includes('[s](<a b>)'), th.text());
    } finally {
      th.destroy();
    }

    // Caption
    const capParsed = parseFwmd('See [w](https://é.org/x) and [s](<a b>) and [p](https://example.org/%C3%A9).\n');
    assert.ok(capParsed.ok);
    const cap = captionText(capParsed.doc.firstChild);
    assert.equal(cap, 'See [w](https://é.org/x) and [s](<a b>) and [p](https://example.org/%C3%A9).');

    // Reference link
    const rh = open('see [w][r] tail\n\n[r]: https://é.org/x\n');
    try {
      let linkPos;
      rh.view.state.doc.descendants((node, pos) => {
        if (linkPos === undefined && node.isText && node.marks.some((m) => m.type.name === 'link')) linkPos = pos;
      });
      rh.view.dispatch(rh.view.state.tr.setSelection(TextSelection.create(rh.view.state.doc, linkPos, linkPos + 1)));
      assert.equal(getActiveLinkAttrs(rh.view.state)?.href, 'https://é.org/x');
      let tailPos;
      rh.view.state.doc.descendants((node, pos) => {
        if (tailPos === undefined && node.isText && node.text.includes('tail')) tailPos = pos + node.text.indexOf('tail');
      });
      rh.view.dispatch(rh.view.state.tr.setSelection(TextSelection.create(rh.view.state.doc, tailPos, tailPos + 4)));
      toggleBold()(rh.view.state, rh.view.dispatch, rh.view);
      assert.deepEqual(rh.rewrites, []);
      assert.ok(rh.text().includes('https://é.org/x'), rh.text());
    } finally {
      rh.destroy();
    }
  });
});

describe('security with unencoded href/src', () => {
  const dangerous = [
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'java\tscript:alert(1)',
    'java&#x09;script:alert(1)',
    'java&Tab;script:alert(1)',
    'java&NewLine;script:alert(1)',
    '&#x01;javascript:alert(1)',
    '&#x6a;avascript:alert(1)',
    'da&#x09;ta:text/html,x',
  ];

  for (const url of dangerous) {
    test(`parseFwmd rejects dangerous link/image URL: ${JSON.stringify(url)}`, () => {
      const linkDoc = parseFwmd(`[x](<${url}>)\n`);
      assert.ok(linkDoc.ok);
      assert.deepEqual(addressesIn(`[x](<${url}>)\n`), []);
      const imgDoc = parseFwmd(`![x](<${url}>)\n`);
      assert.ok(imgDoc.ok);
      let imgCount = 0;
      imgDoc.doc.descendants((node) => {
        if (node.type.name === 'image') imgCount++;
      });
      assert.equal(imgCount, 0);
    });
  }

  test('parseFwmd keeps benign non-ASCII, space, silfw:, and data:image URLs', () => {
    for (const url of ['https://é.org/x', 'a b', 'silfw://localhost/item', 'data:image/png;base64,abc']) {
      assert.deepEqual(addressesIn(`[x](<${url}>)\n`), [url]);
    }
  });

  test('cross-window paste, sanitizeUrl, and isSafePastedNoteDef still block dangerous URLs', () => {
    const dom = new JSDOM('');
    const pmParser = PmDOMParser.fromSchema(fwmdSchema);
    const pastedUrl = (url, kind) =>
      /^silfw:[^\u0000-\u001f\u007f]*$/i.test(url.trim()) ? url.trim() : sanitizeUrl(url, kind, CUSTOM_BLOCK_HTML_POLICY);

    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'vbscript:x', 'java\tscript:alert(1)', 'file:///etc/passwd']) {
      assert.equal(sanitizeUrl(bad, 'href', CUSTOM_BLOCK_HTML_POLICY), null, `sanitizeUrl(${JSON.stringify(bad)})`);
      assert.equal(isSafePastedNoteDef(`[^n]: [x](<${bad}>)`, pastedUrl), false, `noteDef(${JSON.stringify(bad)})`);
      const doc = new dom.window.DOMParser().parseFromString(`<p><a href="${bad}">x</a><img src="${bad}" alt="i"></p>`, 'text/html');
      const parsed = pmParser.parse(doc.body);
      let links = 0;
      let imgs = 0;
      parsed.descendants((n) => {
        if (n.marks.some((m) => m.type.name === 'link')) links++;
        if (n.type.name === 'image') imgs++;
      });
      assert.equal(links, 0, `pasted <a href=${JSON.stringify(bad)}>`);
      assert.equal(imgs, 0, `pasted <img src=${JSON.stringify(bad)}>`);
    }

    // Benign unencoded URLs pass
    for (const good of ['https://é.org/x', 'https://example.org/%', 'a b']) {
      assert.equal(sanitizeUrl(good, 'href', CUSTOM_BLOCK_HTML_POLICY), good);
      assert.equal(isSafePastedNoteDef(`[^n]: [x](<${good}>)`, pastedUrl), true, `good noteDef ${good}`);
    }
    assert.equal(isSafePastedNoteDef('[^n]: [x](https://é.org/x)', pastedUrl), true);
    const goodDom = new dom.window.DOMParser().parseFromString(
      '<p><a href="https://é.org/x">a</a><a href="silfw://localhost/item">b</a></p>',
      'text/html',
    );
    const goodHrefs = [];
    pmParser.parse(goodDom.body).descendants((n) => {
      for (const m of n.marks) if (m.type.name === 'link') goodHrefs.push(m.attrs.href);
    });
    assert.deepEqual(goodHrefs, ['https://é.org/x', 'silfw://localhost/item']);
  });
});
