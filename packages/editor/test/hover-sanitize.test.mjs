import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import {
  HOVER_HTML_POLICY,
  renderHoverContent,
  renderSanitizedHtml,
  sanitizeHtmlToFragment,
} from '../dist/index.js';

// A policy with classes, images, data images and relative links, which the sanitizer still offers its callers.
const RICH_HTML_POLICY = {
  allowedTags: new Set(['a', 'b', 'br', 'code', 'div', 'img', 'p', 'span', 'table', 'tbody', 'td', 'th', 'thead', 'tr']),
  dropTags: new Set(['script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'textarea', 'input', 'select', 'button', 'form', 'meta', 'link', 'base', 'template', 'noscript']),
  allowClass: true,
  allowLangAndDir: true,
  allowTableAttrs: true,
  allowImages: true,
  allowDataImageSrc: true,
  allowRelativeUrls: true,
};

const newDoc = () => new JSDOM('<!doctype html><body></body>').window.document;
const findAll = (root, tag) => Array.from(root.querySelectorAll(tag));
const click = (el) => {
  const event = new el.ownerDocument.defaultView.MouseEvent('click', { bubbles: true, cancelable: true });
  el.dispatchEvent(event);
  return event;
};

const VERN_TAMIL_HOVER =
  '<div><div style="color:var(--vscode-descriptionForeground)"><small>parsed (1)</small></div>' +
  '<table><tr><th align="left">Morpheme</th><th align="left" colspan="2">Gloss</th></tr>' +
  '<tr><td title="root">வீடு</td><td align="center">house</td><td>N</td></tr></table>' +
  '<table><tr><td>வீட்டிலிருந்து</td><td>house-ABL</td></tr></table>' +
  '<div><a href="command:vern.showAnalysis?%5B%22123%22%5D" style="color:var(--vscode-textLink-foreground)">Open in panel</a></div></div>';

test('renderHoverContent renders Vern Tamil HTML safely when trusted: true', () => {
  const doc = newDoc();
  const clicked = [];
  const frag = renderHoverContent(
    doc,
    { contents: VERN_TAMIL_HOVER, isHtml: true, trusted: true },
    (uri) => clicked.push(uri),
  );

  const tables = findAll(frag, 'table');
  assert.equal(tables.length, 2, 'expected 2 rendered tables');

  const styledDiv = findAll(frag, 'div[style]')[0];
  assert.ok(styledDiv);
  assert.equal(styledDiv.getAttribute('style'), 'color:var(--vscode-descriptionForeground)');

  const thColspan = findAll(frag, 'th[colspan]')[0];
  assert.equal(thColspan.getAttribute('colspan'), '2');
  assert.equal(thColspan.getAttribute('align'), 'left');

  const tdTitled = findAll(frag, 'td[title]')[0];
  assert.equal(tdTitled.getAttribute('title'), 'root');

  const link = findAll(frag, 'a')[0];
  assert.ok(link);
  assert.equal(link.getAttribute('href'), 'command:vern.showAnalysis?%5B%22123%22%5D');
  assert.equal(link.getAttribute('style'), 'color:var(--vscode-textLink-foreground)');

  let bubbled = false;
  const holder = doc.createElement('div');
  holder.appendChild(frag);
  holder.addEventListener('click', () => {
    bubbled = true;
  });
  assert.equal(click(link).defaultPrevented, true);
  assert.equal(bubbled, false, 'the click stops at the link');
  assert.deepEqual(clicked, ['command:vern.showAnalysis?%5B%22123%22%5D']);
});

test('renderHoverContent drops command: links when trusted is false and strips XSS vectors', () => {
  const doc = newDoc();
  const clicked = [];
  const malicious =
    '<div onclick="alert(1)"><script>alert(1)</script>' +
    '<iframe src="https://evil.test"></iframe>' +
    '<img src="x" onerror="alert(2)">' +
    '<svg onload="alert(3)"><circle /></svg>' +
    '<a href="javascript:alert(4)">bad-js</a>' +
    '<a href="command:vern.showAnalysis?%5B%5D">untrusted-cmd</a>' +
    '<a href="https://example.com" style="background:url(https://evil); color:red; position:fixed">good</a>' +
    '</div>';

  const frag = renderHoverContent(
    doc,
    { contents: malicious, isHtml: true, trusted: false },
    (uri) => clicked.push(uri),
  );

  assert.equal(findAll(frag, 'script').length, 0);
  assert.equal(findAll(frag, 'iframe').length, 0);
  assert.equal(findAll(frag, 'img').length, 0);
  assert.equal(findAll(frag, 'svg').length, 0);

  const divs = findAll(frag, 'div');
  assert.equal(divs[0].getAttribute('onclick'), null);

  const links = findAll(frag, 'a');
  assert.equal(links[0].getAttribute('href'), null, 'javascript: href must be dropped');
  assert.equal(links[1].getAttribute('href'), null, 'untrusted command: href must be dropped');
  assert.equal(links[2].getAttribute('href'), 'https://example.com');
  assert.equal(links[2].getAttribute('target'), '_blank');
  assert.equal(links[2].getAttribute('rel'), 'noopener noreferrer');
  assert.equal(links[2].getAttribute('style'), 'color:red', 'unsafe style props/url() must be dropped');

  click(links[1]);
  assert.deepEqual(clicked, []);
});

test('renderHoverContent renders plain Markdown safely when isHtml is false', () => {
  const doc = newDoc();
  const frag = renderHoverContent(doc, {
    contents: '**bold** *italic* `code` [docs](https://example.com) <div>literal</div>',
    isHtml: false,
  });

  assert.equal(findAll(frag, 'strong')[0].textContent, 'bold');
  assert.equal(findAll(frag, 'em')[0].textContent, 'italic');
  assert.equal(findAll(frag, 'code')[0].textContent, 'code');
  const a = findAll(frag, 'a')[0];
  assert.equal(a.getAttribute('href'), 'https://example.com');
  assert.equal(findAll(frag, 'div').length, 0, 'raw HTML tags must stay literal text');
  assert.ok(frag.textContent.includes('<div>literal</div>'));
});

function createSanitizeEngines() {
  const domDoc = newDoc();
  return [
    {
      name: 'DOMParser',
      doc: domDoc,
      createTarget: () => domDoc.createElement('div'),
      queryAll: findAll,
      childCount: (el) => el.childNodes.length,
    },
  ];
}

test('sanitizeHtmlToFragment: out-of-range and lone-surrogate numeric entities never throw RangeError', () => {
  const entitySamples = [
    '&#x9999999;',
    '&#99999999;',
    '&#xD800;',
    '&#xDFFF;',
  ];
  const html =
    `<p title="attr ${entitySamples.join(' ')}">text ${entitySamples.join(' ')} ` +
    `<a href="https://example.com/?q=&#x9999999;&#99999999;&#xD800;&#xDFFF;">link</a>` +
    `<img src="data:image/png;base64,iVBORw0KGgo=" alt="img &#xD800; &#x9999999;"></p>`;

  for (const engine of createSanitizeEngines()) {
    for (const policy of [HOVER_HTML_POLICY, RICH_HTML_POLICY]) {
      let frag;
      assert.doesNotThrow(
        () => {
          frag = sanitizeHtmlToFragment(engine.doc, html, policy);
        },
        `${engine.name}: must not throw RangeError on out-of-range or surrogate entities`,
      );
      const links = engine.queryAll(frag, 'a');
      assert.equal(links.length, 1, `${engine.name}: safe link around entities should render`);
      assert.ok(links[0].getAttribute('href')?.startsWith('https://example.com/?q='));
    }

    const target = engine.createTarget();
    assert.doesNotThrow(() => {
      renderSanitizedHtml(target, html, RICH_HTML_POLICY);
    }, `${engine.name}: renderSanitizedHtml must not throw RangeError`);
    assert.ok(target.textContent.includes('text '), `${engine.name}: surrounding text preserved`);
  }
});

test('sanitizeHtmlToFragment: control-char URL obfuscation is strictly rejected on both a[href] and img[src]', () => {
  const obfuscatedUrls = [
    '\x7fjavascript:alert(1)',
    '\u0085javascript:alert(1)',
    '\t\n javascript:alert(1)',
    '\x00data:text/html,<script>1</script>',
    'java\t\nscript:alert(1)',
    '&#x7f;javascript:alert(1)',
    '&#x85;javascript:alert(1)',
    '&#9;&#10; javascript:alert(1)',
    '&#0;data:text/html,evil',
  ];

  for (const engine of createSanitizeEngines()) {
    for (const badUrl of obfuscatedUrls) {
      // Test with RICH_HTML_POLICY (allows both <img> and relative URLs)
      const customHtml = `<a href="${badUrl}">click</a><img src="${badUrl}" alt="pic">`;
      const customFrag = sanitizeHtmlToFragment(engine.doc, customHtml, RICH_HTML_POLICY);
      const customA = engine.queryAll(customFrag, 'a')[0];
      const customImg = engine.queryAll(customFrag, 'img')[0];
      assert.ok(customA, `${engine.name}: <a> element present for ${JSON.stringify(badUrl)}`);
      assert.equal(
        customA.getAttribute('href'),
        null,
        `${engine.name} (RICH): must reject obfuscated a[href] ${JSON.stringify(badUrl)}`,
      );
      assert.ok(customImg, `${engine.name}: <img> element present for ${JSON.stringify(badUrl)}`);
      assert.equal(
        customImg.getAttribute('src'),
        null,
        `${engine.name} (RICH): must reject obfuscated img[src] ${JSON.stringify(badUrl)}`,
      );
      assert.equal(engine.queryAll(customFrag, 'script').length, 0);

      // Test with HOVER_HTML_POLICY as well
      const hoverHtml = `<a href="${badUrl}">click</a><img src="${badUrl}" alt="pic">`;
      const hoverFrag = sanitizeHtmlToFragment(engine.doc, hoverHtml, HOVER_HTML_POLICY);
      const hoverA = engine.queryAll(hoverFrag, 'a')[0];
      assert.equal(
        hoverA.getAttribute('href'),
        null,
        `${engine.name} (HOVER): must reject obfuscated a[href] ${JSON.stringify(badUrl)}`,
      );
      assert.equal(engine.queryAll(hoverFrag, 'img').length, 0, `${engine.name} (HOVER): drops img`);
    }
  }
});

test('RICH_HTML_POLICY and renderSanitizedHtml allow safe media/links and strip dangerous tags/attrs', () => {
  const html =
    '<div class="chart-wrap" lang="ta" dir="ltr" onclick="alert(1)" onmouseover="alert(2)">' +
    '<img src="data:image/png;base64,iVBORw0KGgo=" alt="chart" onerror="alert(3)">' +
    '<img src="data:text/html,<script>1</script>" alt="bad-script-data">' +
    '<img src="data:text/html,evil" alt="bad-html-data">' +
    '<svg onload="alert(4)"><circle cx="5" cy="5" r="5"></circle></svg>' +
    '<script>window.__xss = 1;</script>' +
    '<style>body { display: none; }</style>' +
    '<iframe src="https://evil.example"></iframe>' +
    '<a href="https://example.com/docs" onclick="alert(5)">docs</a>' +
    '<a href="#section">jump</a>' +
    '<a href="command:vern.run">cmd</a>' +
    '</div>';

  for (const engine of createSanitizeEngines()) {
    const target = engine.createTarget();
    target.appendChild(engine.doc.createElement('span'));
    assert.equal(engine.childCount(target), 1);

    renderSanitizedHtml(target, html, RICH_HTML_POLICY);

    // Dangerous tags completely dropped
    assert.equal(engine.queryAll(target, 'svg').length, 0, `${engine.name}: drops <svg>`);
    assert.equal(engine.queryAll(target, 'script').length, 0, `${engine.name}: drops <script>`);
    assert.equal(engine.queryAll(target, 'style').length, 0, `${engine.name}: drops <style>`);
    assert.equal(engine.queryAll(target, 'iframe').length, 0, `${engine.name}: drops <iframe>`);
    assert.equal(engine.queryAll(target, 'span').length, 0, `${engine.name}: clears prior children`);

    // Wrapper attributes preserved except on* handlers
    const divs = engine.queryAll(target, 'div');
    assert.equal(divs.length, 1);
    assert.equal(divs[0].getAttribute('class'), 'chart-wrap');
    assert.equal(divs[0].getAttribute('lang'), 'ta');
    assert.equal(divs[0].getAttribute('dir'), 'ltr');
    assert.equal(divs[0].getAttribute('onclick'), null);
    assert.equal(divs[0].getAttribute('onmouseover'), null);

    // Images: valid PNG data URI kept, data:text/html src rejected, onerror stripped
    const imgs = engine.queryAll(target, 'img');
    assert.equal(imgs.length, 3);
    assert.equal(imgs[0].getAttribute('src'), 'data:image/png;base64,iVBORw0KGgo=');
    assert.equal(imgs[0].getAttribute('alt'), 'chart');
    assert.equal(imgs[0].getAttribute('onerror'), null);
    assert.equal(imgs[1].getAttribute('src'), null, `${engine.name}: rejects data:text/html,<script>1</script>`);
    assert.equal(imgs[2].getAttribute('src'), null, `${engine.name}: rejects data:text/html,evil`);

    // Links: https: and #section allowed, command: rejected under RICH_HTML_POLICY
    const links = engine.queryAll(target, 'a');
    assert.equal(links.length, 3);
    assert.equal(links[0].getAttribute('href'), 'https://example.com/docs');
    assert.equal(links[0].getAttribute('rel'), 'noopener noreferrer');
    assert.equal(links[0].getAttribute('target'), null);
    assert.equal(links[0].getAttribute('onclick'), null);
    assert.equal(links[1].getAttribute('href'), '#section');
    assert.equal(links[1].getAttribute('rel'), 'noopener noreferrer');
    assert.equal(links[1].getAttribute('target'), null);
    assert.equal(links[2].getAttribute('href'), null);
  }
});

test('HOVER_HTML_POLICY enforces hover defaults via renderSanitizedHtml', () => {
  const html =
    '<div class="ignored" style="color:var(--vscode-foreground);position:fixed">' +
    '<img src="data:image/png;base64,iVBORw0KGgo=" alt="no">' +
    '<a href="https://example.com">ext</a>' +
    '<a href="#section">rel</a>' +
    '<a href="command:vern.open">cmd</a>' +
    '</div>';

  for (const engine of createSanitizeEngines()) {
    const target = engine.createTarget();
    renderSanitizedHtml(target, html, HOVER_HTML_POLICY);

    const div = engine.queryAll(target, 'div')[0];
    assert.equal(div.getAttribute('class'), null);
    assert.equal(div.getAttribute('style'), 'color:var(--vscode-foreground)');
    assert.equal(engine.queryAll(target, 'img').length, 0);

    const links = engine.queryAll(target, 'a');
    assert.equal(links[0].getAttribute('href'), 'https://example.com');
    assert.equal(links[0].getAttribute('target'), '_blank');
    assert.equal(links[0].getAttribute('rel'), 'noopener noreferrer');
    assert.equal(links[1].getAttribute('href'), null);
    assert.equal(links[2].getAttribute('href'), null);
  }
});

test('renderHoverContent markdown mode covers headings, lists, hr, fences, multi-line paragraphs, and link security', () => {
  const md = [
    '# Heading *One*',
    '',
    '### Heading `Three`',
    '',
    'First line with **bold**, *italic*, `code`, and \\*escaped\\* text.',
    'Second line with [safe](https://example.com/a), [bad](javascript:alert(1)), and [cmd](command:vern.go).',
    '',
    '- bullet **one**',
    '* bullet *two*',
    '',
    '---',
    '',
    '***',
    '',
    '```ts',
    'const x = 1 < 2;',
    '```',
    '',
    '```',
    'unclosed fence line',
  ].join('\n');

  for (const engine of createSanitizeEngines()) {
    const clicked = [];
    const untrusted = renderHoverContent(
      engine.doc,
      { contents: md, isHtml: false, trusted: false },
      (uri) => clicked.push(uri),
    );

    const h1 = engine.queryAll(untrusted, 'h1');
    const h3 = engine.queryAll(untrusted, 'h3');
    assert.equal(h1.length, 1);
    assert.equal(h3.length, 1);
    assert.equal(engine.queryAll(h1[0], 'em')[0].textContent, 'One');
    assert.equal(engine.queryAll(h3[0], 'code')[0].textContent, 'Three');

    const paragraphs = engine.queryAll(untrusted, 'p');
    assert.equal(paragraphs.length, 1);
    assert.equal(engine.queryAll(paragraphs[0], 'br').length, 1, `${engine.name}: multi-line paragraph emits <br>`);
    assert.equal(engine.queryAll(paragraphs[0], 'strong')[0].textContent, 'bold');

    // CommonMark (`markdown-it`) starts a new <ul> when the bullet marker switches from `-` to `*`.
    const uls = engine.queryAll(untrusted, 'ul');
    assert.equal(uls.length, 2);
    assert.equal(engine.queryAll(uls[0], 'li').length, 1);
    assert.equal(engine.queryAll(uls[1], 'li').length, 1);
    assert.equal(engine.queryAll(uls[0], 'strong')[0].textContent, 'one');
    assert.equal(engine.queryAll(uls[1], 'em')[0].textContent, 'two');

    assert.equal(engine.queryAll(untrusted, 'hr').length, 2);

    const pres = engine.queryAll(untrusted, 'pre');
    assert.equal(pres.length, 2);
    assert.equal(pres[0].textContent, 'const x = 1 < 2;');
    assert.equal(pres[1].textContent, 'unclosed fence line');

    const links = engine.queryAll(untrusted, 'a');
    assert.equal(links.length, 3);
    assert.equal(links[0].getAttribute('href'), 'https://example.com/a');
    assert.equal(links[0].getAttribute('target'), '_blank');
    assert.equal(links[1].getAttribute('href'), null, `${engine.name}: rejects javascript: in markdown mode`);
    assert.equal(links[2].getAttribute('href'), null, `${engine.name}: rejects untrusted command: in markdown mode`);

    // Trusted markdown mode allows command: links and wires onCommand
    const trusted = renderHoverContent(
      engine.doc,
      { contents: '[Run](command:vern.go?1)', isHtml: false, trusted: true },
      (uri) => clicked.push(uri),
    );
    const cmdLink = engine.queryAll(trusted, 'a')[0];
    assert.equal(cmdLink.getAttribute('href'), 'command:vern.go?1');
    click(cmdLink);
    assert.deepEqual(clicked, ['command:vern.go?1']);
  }
});

test('DOMPurify adapter isolates interleaved/re-entrant policies, var(--fwmd-*), mailto:, and table attrs', () => {
  const doc = newDoc();
  let nestedCalled = false;
  const reentrantPolicy = {
    ...RICH_HTML_POLICY,
    get allowClass() {
      if (!nestedCalled) {
        nestedCalled = true;
        // Re-enter with HOVER_HTML_POLICY (allows style, drops class & img)
        const inner = sanitizeHtmlToFragment(
          doc,
          '<div class="drop-me" style="color:var(--fwmd-accent);background-color:var(--evil-var)"><img src="x"></div>',
          HOVER_HTML_POLICY,
        );
        const innerDiv = findAll(inner, 'div')[0];
        assert.equal(innerDiv.getAttribute('class'), null, 'inner hover policy must drop class');
        assert.equal(
          innerDiv.getAttribute('style'),
          'color:var(--fwmd-accent)',
          'inner hover policy keeps var(--fwmd-*) and drops unknown vars',
        );
        assert.equal(findAll(inner, 'img').length, 0, 'inner hover policy drops img');
      }
      return true;
    },
  };

  // Outer call must restore RICH_HTML_POLICY after re-entrant hover call returns
  const outer = sanitizeHtmlToFragment(
    doc,
    '<div class="keep-me" style="color:red" dir="RTL">' +
      '<table><tr><th scope="COL" rowspan="2">H</th></tr></table>' +
      '<img src="data:image/webp;base64,AAAA" alt="ok">' +
      '<img src="mailto:x@example.com" alt="no">' +
      '<a href="mailto:hi@example.com">mail</a>' +
      '<a href="silfw://localhost/link">fw</a>' +
      '<a href="command:vern.nope">cmd</a>' +
      '</div>',
    reentrantPolicy,
  );
  assert.equal(nestedCalled, true);

  const div = findAll(outer, 'div')[0];
  assert.equal(div.ownerDocument, doc, 'returned nodes must be adopted into caller document');
  assert.equal(div.getAttribute('class'), 'keep-me');
  assert.equal(div.getAttribute('style'), null);
  assert.equal(div.getAttribute('dir'), 'rtl');

  const th = findAll(outer, 'th')[0];
  assert.equal(th.getAttribute('scope'), 'col');
  assert.equal(th.getAttribute('rowspan'), '2');

  const imgs = findAll(outer, 'img');
  assert.equal(imgs[0].getAttribute('src'), 'data:image/webp;base64,AAAA');
  assert.equal(imgs[1].getAttribute('src'), null);

  const links = findAll(outer, 'a');
  assert.equal(links[0].getAttribute('href'), 'mailto:hi@example.com');
  assert.equal(links[1].getAttribute('href'), null, 'silfw: is only allowed by schema pastedUrl');
  assert.equal(links[2].getAttribute('href'), null, 'command: is rejected under RICH_HTML_POLICY');

  // Subsequent hover call still honors HOVER_HTML_POLICY and var(--fwmd-*) without leakage
  const hoverAfter = sanitizeHtmlToFragment(
    doc,
    '<span class="ignored" style="background-color:var(--fwmd-surface);color:rgba(1, 2, 3, 0.5)">hi</span>',
    HOVER_HTML_POLICY,
  );
  const span = findAll(hoverAfter, 'span')[0];
  assert.equal(span.getAttribute('class'), null);
  assert.equal(span.getAttribute('style'), 'background-color:var(--fwmd-surface);color:rgba(1, 2, 3, 0.5)');
});
