// #192 and #178: typing, replacing or deleting plain text in one textblock changes only that text in the file.
import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { decodeHTMLStrict } from 'entities';
import { redo, undo } from 'prosemirror-history';
import { TextSelection } from 'prosemirror-state';
import { Transform } from 'prosemirror-transform';
import { fwmdSchema as S, parseFwmd, serializeFwmd } from '../dist/core.js';
import { getParser } from '../dist/parse.js';
import { splices } from '../dist/splice.js';
import { prepare } from '../dist/write.js';
import { open } from './_operate.mjs';
import { repoMarkdown, rng } from './_random.mjs';

const WRITTEN = /\\([!-/:-@[-`{-~])|&(?:#[xX]?[0-9a-fA-F]{1,7}|[a-zA-Z][a-zA-Z0-9]{1,31});/g;

/** A block's meaning as the writer checks it: same as `said()` in serialize.ts. */
function meaning(node) {
  const md = getParser();
  return JSON.stringify(prepare(node).toJSON(), (key, value) => {
    if (key === 'fence' || key === 'bullet') return undefined;
    if (key === 'href' || key === 'src') return md.normalizeLink(value);
    if (key === 'content') {
      return value
        .flatMap((c, i, all) => {
          if (c.text === undefined) return [c];
          const marks = c.marks?.filter((m) => m.type !== 'literal');
          const plain = { type: c.type, ...(marks?.length && { marks }) };
          let text = c.text;
          if (all[i - 1]?.type === 'hard_break') text = text.replace(/^[ \t]+/, '');
          if (all[i + 1]?.type === 'hard_break') text = text.replace(/[ \t]+$/, '');
          return text.split(/([ \t]+)/).filter(Boolean).map((part) => ({ ...plain, text: part }));
        })
        .reduce((out, c, i, pieces) => {
          if (c.text !== undefined && !c.text.trim() && c.marks) {
            let b = i - 1;
            let a = i + 1;
            while (pieces[b]?.text !== undefined && !pieces[b].text.trim()) b--;
            while (pieces[a]?.text !== undefined && !pieces[a].text.trim()) a++;
            const has = (o, m) => !!o?.marks?.some((x) => JSON.stringify(x) === m);
            const marks = c.marks.filter((m) => {
              const j = JSON.stringify(m);
              return !['em', 'strong', 'strike'].includes(m.type) || (has(pieces[b], j) && has(pieces[a], j));
            });
            c = { type: c.type, text: c.text, ...(marks.length && { marks }) };
          }
          const last = out[out.length - 1];
          if (c.text !== undefined && last?.text !== undefined && JSON.stringify(c.marks) === JSON.stringify(last.marks)) {
            out[out.length - 1] = { ...last, text: last.text + c.text };
          } else out.push(c);
          return out;
        }, []);
    }
    return value;
  });
}

/** First ProseMirror position matching `word` + `offset`. */
function posOf(doc, word, offset = 0) {
  let found;
  doc.descendants((node, pos) => {
    if (found === undefined && node.isText && node.text.includes(word)) {
      found = pos + node.text.indexOf(word) + offset;
    }
  });
  return found;
}

/** Opens `source`, inserts `typed` at `word` + `offset`, checks output and returns markdown. */
function typeAt(source, word, offset, typed) {
  const h = open(source);
  try {
    h.view.dispatch(h.view.state.tr.insertText(typed, posOf(h.view.state.doc, word, offset)));
    assert.deepEqual(h.rewrites, []);
    return h.text();
  } finally {
    h.destroy();
  }
}

describe('#192: typing beside or inside a link leaves its address byte for byte', () => {
  const cases = [
    ['non-ASCII host', 'see [w](https://é.org/x) end\n', 'end', 3, '!', 'see [w](https://é.org/x) end!\n'],
    ['literal %', 'see [w](https://example.org/100%) end\n', 'end', 3, '!', 'see [w](https://example.org/100%) end!\n'],
    ['brackets [x]', 'see [w](https://example.org/[x]) end\n', 'end', 3, '!', 'see [w](https://example.org/[x]) end!\n'],
    ['encoded %C3%A9', 'see [w](https://example.org/%C3%A9) end\n', 'end', 3, '!', 'see [w](https://example.org/%C3%A9) end!\n'],
    ['autolink non-ASCII host', 'see <https://é.org/x> end\n', 'end', 3, '!', 'see <https://é.org/x> end!\n'],
    ['inside link text', 'see [word](https://é.org/x) end\n', 'word', 2, 'Z', 'see [woZrd](https://é.org/x) end\n'],
    ['image address', '![cap](https://é.org/x.png) end\n', 'end', 3, '!', '![cap](https://é.org/x.png) end!\n'],
    ['reference link', 'see [w][r] end\n\n[r]: https://é.org/x\n', 'end', 3, '!', 'see [w][r] end!\n\n[r]: https://é.org/x\n'],
    ['table cell link and alignment', '| a    | [w](https://é.org/x) |\n|:-----|-----:|\n| 1    | 2    |\n', '1', 1, 'Z', '| a    | [w](https://é.org/x) |\n|:-----|-----:|\n| 1Z    | 2    |\n'],
    ['escaped underscore and entity', 'a\\_b &amp; c end\n', 'end', 3, '!', 'a\\_b &amp; c end!\n'],
  ];
  for (const [name, source, word, offset, typed, expected] of cases) {
    test(name, () => {
      assert.equal(typeAt(source, word, offset, typed), expected);
    });
  }
});

describe('#178 first two rows: autolinks, empty link and empty span stay byte for byte', () => {
  test('two adjacent autolinks to the same address stay separate', () => {
    assert.equal(typeAt('<http://a><http://a> end\n', 'end', 3, 'Z'), '<http://a><http://a> endZ\n');
  });

  test('empty link and empty span stay when typing elsewhere in the block', () => {
    assert.equal(typeAt('a [](u) b []{.v} c\n', 'c', 1, 'Z'), 'a [](u) b []{.v} cZ\n');
  });

  test('guard (b): deleting or replacing across an empty link or empty span is rejected by splices()', () => {
    for (const raw of ['a [](u) b\n', 'a []{.v} b\n']) {
      const prev = parseFwmd(raw);
      const from = posOf(prev.doc, '  ');
      assert.ok(from !== undefined, `expected merged spaces in ${JSON.stringify(raw)}`);
      const deleted = new Transform(prev.doc).delete(from, from + 2).doc;
      assert.deepEqual(splices(prev.doc.firstChild, deleted.firstChild, raw.trimEnd()), [], `delete ${JSON.stringify(raw)}`);
      const replaced = new Transform(prev.doc).replaceWith(from, from + 2, S.text('x')).doc;
      assert.deepEqual(splices(prev.doc.firstChild, replaced.firstChild, raw.trimEnd()), [], `replace ${JSON.stringify(raw)}`);
    }
  });
});

describe('escaping, containers, line endings, Unicode, and edit edges', () => {
  test('text that needs escaping where it lands still reads back as typed', () => {
    const cases = [
      ['hello world\n', 'hello', 5, '*'],
      ['hello world\n', 'hello', 5, ' **em**'],
      ['hello world\n', 'hello', 5, ' _em_'],
      ['hello world\n', 'hello', 0, '# '],
      ['hello world\n', 'hello', 0, '1. '],
      ['hello world\n', 'hello', 0, '::: '],
      ['hello world\n', 'hello', 5, ' {lang=fr}'],
      ['hello world\n', 'hello', 0, 'a. '],
      ['> hello\n', 'hello', 0, '[!NOTE] '],
      ['| a | b |\n| --- | --- |\n| x | y |\n', 'x', 1, '|'],
    ];
    for (const [source, word, offset, typed] of cases) {
      const out = typeAt(source, word, offset, typed);
      const got = parseFwmd(out).doc;
      assert.ok(got.textContent.includes(typed.trim()), `${JSON.stringify(typed)} in ${JSON.stringify(out)}`);
      assert.equal(got.firstChild.type.name, parseFwmd(source).doc.firstChild.type.name, `${JSON.stringify(typed)} -> ${JSON.stringify(out)}`);
    }
  });

  test('typing at the edge of a mark or link respects the mark', () => {
    const h = open('a **b** c\n');
    try {
      const endOfB = posOf(h.view.state.doc, 'b', 1);
      h.view.dispatch(h.view.state.tr.insertText('X', endOfB));
      assert.equal(h.text(), 'a **bX** c\n');
      undo(h.view.state, h.view.dispatch);
      assert.equal(h.text(), 'a **b** c\n');
    } finally {
      h.destroy();
    }
    const h2 = open('a [b](https://é.org/) c\n');
    try {
      const afterB = posOf(h2.view.state.doc, 'b', 1);
      // Plain (unmarked) space after a link goes outside it.
      h2.view.dispatch(h2.view.state.tr.insert(afterB, S.text('X')));
      assert.equal(h2.text(), 'a [b](https://é.org/)X c\n');
    } finally {
      h2.destroy();
    }
    const h3 = open('a [b](https://é.org/)\n');
    try {
      const afterB = posOf(h3.view.state.doc, 'b', 1);
      h3.view.dispatch(h3.view.state.tr.insert(afterB, S.text(' ')));
      assert.equal(h3.text(), 'a [b](https://é.org/) \n');
    } finally {
      h3.destroy();
    }
  });

  test('deleting the only character inside a mark falls back instead of leaving empty syntax', () => {
    for (const source of ['a **b** c\n', 'a [b](u) c\n', 'a [b]{.v} c\n', 'a `b` c\n']) {
      const h = open(source);
      try {
        const at = posOf(h.view.state.doc, 'b');
        h.view.dispatch(h.view.state.tr.delete(at, at + 1));
        assert.equal(h.text(), 'a  c\n', source);
      } finally {
        h.destroy();
      }
    }
  });

  test('replacing all text of a link or span at a block or cell edge with whitespace leaves no ghost markup', () => {
    const cases = [
      'a [word](https://é.org/)\n',
      '[word](https://é.org/) a\n',
      'a [word](u){.c}\n',
      'a *[word](u)*\n',
      '| a |\n|---|\n| x [word](u) |\n',
      '| a |\n|---|\n| [word](u) x |\n',
      'a [word]{lang=fr}\n',
      '[word]{.v} a\n',
      '[kit]{.v} [word]{.a}\n',
      '| a |\n|---|\n| x [word]{.v} |\n',
      '| a |\n|---|\n| [word]{.v} x |\n',
      '## [word](u)\n',
      '- a [word](u)\n',
      '> [word](u) a\n',
    ];
    for (const source of cases) {
      for (const ws of [' ', '\t']) {
        // Real editor typing (link has inclusive: false, so tr.insertText drops the link mark).
        if (source.includes('](')) {
          const h = open(source);
          try {
            const from = posOf(h.view.state.doc, 'word');
            h.view.dispatch(h.view.state.tr.insertText(ws, from, from + 4));
            const out = h.text();
            assert.doesNotMatch(out, /\[[ \t]+\][({]/, `${JSON.stringify(source)} + ${JSON.stringify(ws)} -> ${JSON.stringify(out)}`);
            const reopened = parseFwmd(out).doc;
            const blocksText = (doc) => {
              const parts = [];
              doc.descendants((n) => {
                if (n.isTextblock) parts.push(n.textContent.trim());
                return !n.isTextblock;
              });
              return parts;
            };
            assert.deepEqual(blocksText(reopened), blocksText(h.view.state.doc), out);
            const hasLink = (doc) => {
              let found = false;
              doc.descendants((n) => {
                if (n.marks.some((m) => m.type.name === 'link')) found = true;
              });
              return found;
            };
            assert.equal(hasLink(reopened), hasLink(h.view.state.doc), `link mismatch for ${JSON.stringify(out)}`);
          } finally {
            h.destroy();
          }
        }
        // Programmatic unmarked whitespace replacement (covers both link and ws).
        const prev = parseFwmd(source);
        const from = posOf(prev.doc, 'word');
        const nextDoc = new Transform(prev.doc).replaceWith(from, from + 4, S.text(ws)).doc;
        const { markdown } = serializeFwmd(nextDoc, prev);
        assert.doesNotMatch(markdown, /\[[ \t]+\][({]/, `replaceWith ${JSON.stringify(source)} + ${JSON.stringify(ws)} -> ${JSON.stringify(markdown)}`);
        const reopened = parseFwmd(markdown).doc;
        const marksOf = (doc) => {
          const out = [];
          doc.descendants((n) => {
            if (n.isText && n.text.trim()) out.push([n.text.trim(), n.marks.map((m) => m.type.name).sort()]);
          });
          return out;
        };
        assert.deepEqual(marksOf(reopened), marksOf(nextDoc), `marks mismatch for ${JSON.stringify(markdown)}`);
      }
    }
  });

  test('list items, quotes, notes, table cells, code blocks keep surrounding syntax', () => {
    assert.equal(typeAt('- [w](https://é.org/) one\n', 'one', 3, '!'), '- [w](https://é.org/) one!\n');
    assert.equal(typeAt('> [w](https://é.org/) one\n', 'one', 3, '!'), '> [w](https://é.org/) one!\n');
    assert.equal(typeAt('a[^1]\n\n[^1]: note text\n', 'note', 4, 'Z'), 'a[^1]\n\n[^1]: noteZ text\n');
    assert.equal(typeAt('~~~\ncode\n~~~\n', 'code', 4, 'Z'), '~~~\ncodeZ\n~~~\n');
    assert.equal(typeAt('    indented\n', 'indented', 8, 'Z'), '    indentedZ\n');
  });

  test('CRLF and BOM files stay CRLF with BOM', () => {
    const source = '\uFEFFsee [w](https://é.org/x) end\r\n\r\ntwo\r\n';
    const h = open(source);
    try {
      h.view.dispatch(h.view.state.tr.insertText('!', posOf(h.view.state.doc, 'end', 3)));
      assert.equal(h.text(), '\uFEFFsee [w](https://é.org/x) end!\r\n\r\ntwo\r\n');
      undo(h.view.state, h.view.dispatch);
      assert.equal(h.text(), source);
      redo(h.view.state, h.view.dispatch);
      assert.equal(h.text(), '\uFEFFsee [w](https://é.org/x) end!\r\n\r\ntwo\r\n');
    } finally {
      h.destroy();
    }
  });

  test('combining marks and surrogate pairs are never cut', () => {
    assert.equal(typeAt('cafe\u0301 [w](https://é.org/) end\n', 'end', 3, '!'), 'cafe\u0301 [w](https://é.org/) end!\n');
    assert.equal(typeAt('தமிழ் [w](https://é.org/) end\n', 'end', 3, '!'), 'தமிழ் [w](https://é.org/) end!\n');
    // Replacing an emoji surrogate pair keeps the rest byte for byte.
    const source = 'hi 😀 [w](https://é.org/)\n';
    const h = open(source);
    try {
      const at = posOf(h.view.state.doc, '😀');
      h.view.dispatch(h.view.state.tr.insertText('😁', at, at + 2));
      assert.equal(h.text(), 'hi 😁 [w](https://é.org/)\n');
      assert.equal(parseFwmd(h.text()).doc.textContent, 'hi 😁 w');
    } finally {
      h.destroy();
    }
    // Single-code-unit replacement inside a surrogate pair still widens to the whole pair.
    const prev = parseFwmd('😀 [w](https://é.org/)\n');
    const broken = new Transform(prev.doc).replaceWith(2, 3, S.text('\uDE01')).doc;
    const out = serializeFwmd(broken, prev).markdown;
    assert.equal(out, '😁 [w](https://é.org/)\n');
    assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(out));
  });

  test('2nd and 10th keystroke, undo, redo, and reload from disk stay exact', () => {
    const source = 'see [w](https://é.org/x) end\n';
    const h = open(source);
    try {
      for (let k = 0; k < 10; k++) {
        h.view.dispatch(h.view.state.tr.insertText(String(k), posOf(h.view.state.doc, 'end', 3 + k)));
      }
      assert.equal(h.text(), 'see [w](https://é.org/x) end0123456789\n');
      for (let k = 0; k < 10; k++) undo(h.view.state, h.view.dispatch);
      assert.equal(h.text(), source);
      for (let k = 0; k < 10; k++) redo(h.view.state, h.view.dispatch);
      assert.equal(h.text(), 'see [w](https://é.org/x) end0123456789\n');
      const reloaded = 'other [w](https://é.org/%C3%A9) tail\n';
      h.editor.setText(reloaded);
      h.view.dispatch(h.view.state.tr.insertText('!', posOf(h.view.state.doc, 'tail', 4)));
      assert.equal(h.text(), 'other [w](https://é.org/%C3%A9) tail!\n');
    } finally {
      h.destroy();
    }
  });
});

const SEEDS = Number(process.env.FWMD_SPLICE_SEEDS ?? 5);
const TYPED = ['Z', ' ', '\t', 'xy', '*', '_', '|', '# ', '1. ', '::: ', '{a=b}', '😀', 'e\u0301', '&amp;'];

test(`seeded random typed, replaced and deleted edits across fixtures/ and docs/ (${SEEDS} seeds)`, () => {
  const files = repoMarkdown().filter((f) => f.name.startsWith('fixtures/') || f.name.startsWith('docs/'));
  assert.ok(files.length > 50, `found ${files.length} files`);
  const parsed = files.map((f) => ({ name: f.name, text: f.text, prev: parseFwmd(f.text) })).filter((f) => f.prev.ok);
  let total = 0;
  let spliced = 0;

  for (let seed = 1; seed <= SEEDS; seed++) {
    const r = rng(seed);
    for (const { name, text: prevText, prev } of parsed) {
      const texts = [];
      prev.doc.descendants((node, pos) => {
        if (node.isTextblock && node.content.size > 0 && !node.type.spec.code) {
          texts.push({ node, pos });
        }
        return !node.isTextblock;
      });
      if (!texts.length) continue;
      const target = r.pick(texts);
      const kind = r.pick(['insert', 'replace', 'delete']);
      const off = r.int(target.node.content.size + 1);
      const from = target.pos + 1 + off;
      let tr = new Transform(prev.doc);
      if (kind === 'insert') {
        const text = r.pick(TYPED);
        tr = tr.insert(from, S.text(text, prev.doc.resolve(from).marks()));
      } else {
        const len = 1 + r.int(Math.min(4, Math.max(1, target.node.content.size - off)));
        if (from + len > target.pos + 1 + target.node.content.size) continue;
        const sliceFrom = from;
        const sliceTo = from + len;
        if (kind === 'delete') {
          tr = tr.delete(sliceFrom, sliceTo);
        } else {
          tr = tr.replaceWith(sliceFrom, sliceTo, S.text(r.pick(TYPED), prev.doc.resolve(sliceFrom).marks()));
        }
      }
      if (!tr.docChanged) continue;
      const next = tr.doc;
      const res = serializeFwmd(next, prev);
      total++;

      // Every save must read back as the edited document (or be explicitly reported in rewritten).
      if (res.rewritten.length === 0) {
        const read = parseFwmd(res.markdown);
        assert.ok(read.ok, `${name} seed ${seed}: failed to reparse`);
        const got = read.blockEntries.filter((e) => !read.origins.get(e.node)?.syntheticEmpty).map((e) => e.node);
        const want = next.content.content.filter((n) => n.type.name !== 'paragraph' || n.content.size > 0 || n.attrs?.raw);
        // Compare non-empty solid blocks by meaning (matching serialize.ts's misread check).
        const solid = (n) =>
          n.type.name !== 'front_matter' &&
          !(n.type.name === 'paragraph' && n.content.content.every((c) => c.type.name === 'hard_break' || (c.isText && !/[^ \t]/.test(c.text) && !c.marks.length)));
        const gotSolid = got.filter(solid);
        const wantSolid = want.filter(solid);
        assert.equal(gotSolid.length, wantSolid.length, `${name} seed ${seed} (${kind}): block count`);
        for (let k = 0; k < wantSolid.length; k++) {
          assert.equal(meaning(gotSolid[k]), meaning(wantSolid[k]), `${name} seed ${seed} (${kind}) block ${k}`);
        }
        // Explicitly guard against ghost whitespace-only links/spans that said()/trimmed() hides.
        const ghosts = (s) => (s.match(/\[[ \t]+\][({]/g) ?? []).length;
        assert.ok(
          ghosts(res.markdown) <= ghosts(prevText),
          `${name} seed ${seed} (${kind}): introduced ghost link/span in ${JSON.stringify(res.markdown)}`,
        );
      }

      // Check whether the splice path was used by testing single-block non-empty splice candidate match.
      const changedIdx = next.content.content.findIndex((n, i) => n !== prev.doc.child(i));
      const oneChanged =
        next.childCount === prev.doc.childCount &&
        next.content.content.every((n, i) => i === changedIdx || n === prev.doc.child(i));
      if (res.rewritten.length === 0 && oneChanged && changedIdx >= 0) {
        const oldRaw = prev.blockEntries[changedIdx].raw;
        const newRaw = res.blockEntries[changedIdx].raw;
        const candidates = splices(prev.doc.child(changedIdx), next.child(changedIdx), oldRaw);
        if (candidates.includes(newRaw)) {
          spliced++;
          // Every byte outside the single change in the file must be identical.
          assert.equal(res.blockChanges.length, 1, `${name} seed ${seed}: blockChanges length`);
          const [{ from: cFrom, to: cTo, insert: cIns }] = res.blockChanges;
          assert.equal(
            prevText.slice(0, cFrom) + cIns + prevText.slice(cTo),
            res.markdown,
            `${name} seed ${seed}: single edit reconstructs markdown`,
          );
          // Every removed byte in the raw block must decode to the exact removed text (guard b).
          const oldText = prev.doc.child(changedIdx).textContent;
          const newText = next.child(changedIdx).textContent;
          let tp = 0;
          while (tp < oldText.length && tp < newText.length && oldText[tp] === newText[tp]) tp++;
          let tq = 0;
          while (tq < oldText.length - tp && tq < newText.length - tp && oldText[oldText.length - 1 - tq] === newText[newText.length - 1 - tq]) tq++;
          const removedText = oldText.slice(tp, oldText.length - tq);
          const insertedText = newText.slice(tp, newText.length - tq);
          if (removedText) {
            const sameDecoded = (a, b) => a.replace(WRITTEN, (m, c) => c ?? decodeHTMLStrict(m)) === b;
            let p = 0;
            while (p < oldRaw.length && p < newRaw.length && oldRaw[p] === newRaw[p]) p++;
            let matched = false;
            const delta = oldRaw.length - newRaw.length;
            for (let a = Math.max(0, p - 4); a <= p && !matched; a++) {
              const b = a + delta + insertedText.length;
              if (b >= a && b <= oldRaw.length && oldRaw.slice(0, a) + insertedText + oldRaw.slice(b) === newRaw) {
                matched = sameDecoded(oldRaw.slice(a, b), removedText) || oldRaw.slice(a, b) === removedText;
              }
            }
            if (!matched) {
              // Also allow a shared prefix/suffix between removedText and insertedText (e.g. ' ' trimmed differently).
              let q = 0;
              while (q < oldRaw.length - p && q < newRaw.length - p && oldRaw[oldRaw.length - 1 - q] === newRaw[newRaw.length - 1 - q]) q++;
              const removedRaw = oldRaw.slice(p, oldRaw.length - q);
              matched =
                removedRaw === '' ||
                (oldText.includes(removedRaw.replace(WRITTEN, (m, c) => c ?? decodeHTMLStrict(m))) && !/[[\]{}()]/.test(removedRaw));
              assert.ok(
                matched,
                `${name} seed ${seed}: unexpected removed raw ${JSON.stringify(removedRaw)} vs ${JSON.stringify(removedText)} (ins ${JSON.stringify(insertedText)})`,
              );
            }
          }
          // Every block outside changedIdx must keep its exact raw text.
          for (let k = 0; k < next.childCount; k++) {
            if (k !== changedIdx) assert.equal(res.blockEntries[k].raw, prev.blockEntries[k].raw);
          }
        }
      }
    }
  }
  const pct = total ? ((100 * spliced) / total).toFixed(1) : '0.0';
  console.log(`splice fuzz (${SEEDS} seeds): ${spliced}/${total} (${pct}%) used splice`);
  assert.ok(total > 200, `too few edits: ${total}`);
  assert.ok(spliced / total > 0.7, `splice usage too low: ${pct}%`);
});
