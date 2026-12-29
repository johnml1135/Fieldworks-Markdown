import assert from 'node:assert/strict';
import test from 'node:test';
import { closeHistory, redo, undo } from 'prosemirror-history';
import { TextSelection } from 'prosemirror-state';
import { parseFwmd, serializeBlock, serializeFwmd } from '../dist/index.js';
import { formatAttrBlock } from '../dist/attrs.js';
import { open, operate } from './_operate.mjs';
import { generate, repoMarkdown, rng } from './_random.mjs';

const SEEDS = Number(process.env.FWMD_FUZZ_SEEDS ?? 200);

const isBlank = (node) =>
  node.type.name === 'paragraph' &&
  node.content.content.every((child) => child.type.name === 'hard_break' || (child.isText && !child.text.trim() && !child.marks.length));

/** What a document says, apart from nesting depth, edge spaces and empty paragraphs. */
function meaning(doc) {
  // Markdown cannot say emphasis on a space at its edge, and an edited indented code block may come to be fenced.
  const EMPHASIS = ['em', 'strong', 'strike'];
  /** Emphasis stays on a space only where the text on both sides has it. */
  const spaced = (children) => {
    const pieces = children.flatMap((c) => (c.text === undefined ? [c] : c.text.split(/([ \t]+)/).filter(Boolean).map((text) => ({ ...c, text }))));
    const blank = (c) => c?.text !== undefined && !c.text.trim();
    const out = [];
    pieces.forEach((piece, i) => {
      let c = piece;
      if (blank(c)) {
        let a = i - 1, b = i + 1;
        while (blank(pieces[a])) a--;
        while (blank(pieces[b])) b++;
        const has = (other, mark) => !!other?.marks.some((m) => JSON.stringify(m) === JSON.stringify(mark));
        c = { ...c, marks: c.marks.filter((m) => !EMPHASIS.includes(m[0]) || (has(pieces[a], m) && has(pieces[b], m))) };
      }
      const last = out[out.length - 1];
      if (c.text !== undefined && last?.text !== undefined && JSON.stringify(last.marks) === JSON.stringify(c.marks)) last.text += c.text;
      else out.push({ ...c });
    });
    return out;
  };
  const walk = (node) => {
    const marks = node.marks.map((m) => [m.type.name, { ...m.attrs, nest: 0, stuck: false }]);
    if (node.isText) return { text: node.text, marks };
    const children = [];
    node.forEach((child) => {
      if (isBlank(child)) return;
      const value = walk(child);
      const last = children[children.length - 1];
      if (last?.text !== undefined && value.text !== undefined && JSON.stringify(last.marks) === JSON.stringify(value.marks)) {
        last.text += value.text;
      } else children.push(value);
    });
    // Spaces around a line break are not written either.
    children.forEach((child, i) => {
      if (child.text === undefined) return;
      if (children[i - 1]?.type === 'hard_break') child.text = child.text.replace(/^[ \t]+/, '');
      if (children[i + 1]?.type === 'hard_break') child.text = child.text.replace(/[ \t]+$/, '');
    });
    if (node.isTextblock && !node.type.spec.code) {
      if (children[0]?.text !== undefined) children[0].text = children[0].text.replace(/^[ \t]+/, '');
      const last = children[children.length - 1];
      if (last?.text !== undefined) last.text = last.text.replace(/[ \t]+$/, '');
      // Nor is a line break at either end of a block.
      while (children[0]?.type === 'hard_break') children.shift();
      while (children[children.length - 1]?.type === 'hard_break') children.pop();
    }
    // An edit can bring a definition below a line, which then marks nothing where the editor still shows it (#97).
    const { fence, lineAbove, ...others } = node.attrs;
    const attrs = node.type.name === 'attr_line' ? { raw: node.attrs.raw } : others;
    return { type: node.type.name, attrs, marks, children: spaced(children.filter((c) => c.text !== '')) };
  };
  return JSON.stringify(walk(doc));
}

/** The top-level blocks that the text holds, each with its own text. */
function blocksOf(parsed) {
  return parsed.blockEntries.filter((e) => !isBlank(e.node));
}

const solidOf = (doc) => {
  const out = [];
  doc.forEach((node) => isBlank(node) || out.push(node));
  return out;
};

// those in fenced code are its text
const blankRuns = (text) =>
  (text.replace(/\r\n/g, '\n').replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1.*$/gm, '$1').match(/\n\n\n/g) ?? []).length;

/** The document written afresh, as far as Markdown can say it. */
const canonical = (doc, written = '', references = {}) => {
  const hasLost = (n) => n.type.name === 'attr_line' && n.attrs.lost;
  let text = serializeFwmd(doc, { ...parseFwmd(''), references }).markdown;
  if (written && doc.content.content.some(hasLost)) {
    // Keep a `lost` attr_line detached in `canonical()` only when the real text still has a refdef right below it.
    text = doc.content.content
      .map((n) => {
        // The real text holds nothing for an empty paragraph, not even its own `{...}` line.
        const raw = isBlank(n) ? '' : serializeBlock(n, references);
        if (!raw || !hasLost(n)) return raw;
        const at = written.indexOf(raw);
        const after = at >= 0 ? written.slice(at + raw.length).replace(/^\s+/, '') : '';
        return /^\[[^\]^\n]+\]:/.test(after) ? `${raw}\n\n[_lost]: /_lost` : raw;
      })
      .filter(Boolean)
      .join('\n\n');
  }
  return meaning(parseFwmd(text).doc);
};

/** `text` with a line of only `{...}`, each its own, above some of its blocks. */
function withLines(r, text) {
  let n = 0;
  // Not after a link definition: a list or table before it would take the line, which stays beside it.
  return text.replace(/(\r?\n)\1/g, (gap, nl, at) => {
    if (/\]:[^\n]*$/.test(text.slice(0, at)) || r.next() >= 0.3) return gap;
    return `${gap}{lang=q${n++}}${r.next() < 0.5 ? nl : gap}`;
  });
}

const linesOf = (doc) => {
  const out = [];
  doc.descendants((node) => {
    if (node.type.name === 'attr_line') out.push(node.attrs.raw);
    else if (node.attrs.lineAbove) {
      const raw = formatAttrBlock(node.attrs);
      if (raw) out.push(raw);
    }
  });
  return out;
};

/** The languages each word is shown in: its own span's, else its block's. */
function languages(doc) {
  const out = new Map();
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const $pos = doc.resolve(pos + 1);
    let around = null;
    for (let d = $pos.depth; d > 0 && !around; d--) {
      around = said($pos.node(d).attrs);
    }
    node.forEach((child) => {
      const own = child.marks.map((m) => said(m.attrs)).filter(Boolean).pop();
      for (const [word] of (child.text ?? '').matchAll(/\p{L}{2,}/gu)) {
        const seen = out.get(word) ?? { count: 0, langs: new Set(), inCode: false };
        seen.count++;
        seen.langs.add(own ?? around ?? '');
        if (node.type.spec.code) seen.inCode = true;
        out.set(word, seen);
      }
    });
    return false;
  });
  return out;
}

const said = (attrs) => attrs.lang || attrs.via || null;

/** Edits that do not set languages; after the others a word may be in any. */
const KEEPS_LANGUAGES = new Set(['type', 'delete', 'split', 'break', 'join', 'bold', 'heading', 'removeBlock']);

const TYPING = new Set(['type', 'delete', 'split', 'break', 'join', 'bold', 'heading']);

/** `text` with front matter, and with a link definition and a comment in some of the gaps between its blocks. */
function withAsides(r, text) {
  let n = 0;
  const asides = text.replace(/(\r?\n)\1/g, (gap, nl) => (r.next() < 0.6 ? gap : `${gap}${n++ % 2 ? `<!-- z${n} -->` : `[z${n}]: /z${n}`}${gap}`));
  return `---\ntitle: zfm\n---\n\n[z0]: /z0\n\n${asides}\n\n<!-- z0 -->\n`;
}

const count = (text, part) => text.split(part).length - 1;

/**
 * Each definition `text` had is still in `written`; the front matter and each comment are there as often as the
 * document holds them.
 */
function asidesKept(source, text, written, doc) {
  for (const [definition] of source.matchAll(/\[z\d+\]: \/z\d+/g)) assert.equal(count(written, definition), count(text, definition), `${definition} is kept`);
  const held = [];
  doc.descendants((node) => {
    if (node.type.name === 'front_matter' || /^raw_html/.test(node.type.name)) held.push(node.attrs.raw);
  });
  for (const [aside] of source.matchAll(/title: zfm|<!-- z\d+ -->/g)) {
    assert.equal(count(written, aside), held.filter((raw) => raw.includes(aside)).length, `${aside} is there as often as shown`);
  }
}

function sequence(seed, sources, asides = false) {
  const r = rng(seed);
  let source = seed % 4 === 0 ? sources[seed % sources.length].text : withLines(r, generate(r));
  if (asides) source = withAsides(r, source.replace(/^---\n[\s\S]*?\n---\n/, ''));
  const h = open(source);
  const log = [];
  if (!h.view) return h.destroy();
  let dbg = null;
  try {
    const length = 20 + r.int(31);
    for (let step = 0; step < length; step++) {
      const doc = h.view.state.doc;
      const text = h.text();
      h.view.dispatch(closeHistory(h.view.state.tr));
      const roll = r.int(10);
      let name;
      if (roll === 0) [name] = ['undo', undo(h.view.state, h.view.dispatch)];
      else if (roll === 1) [name] = ['redo', redo(h.view.state, h.view.dispatch)];
      else name = operate(r, h);
      log.push(name);

      const next = h.view.state.doc;
      const written = h.text();
      const read = parseFwmd(written);
      dbg = () => {
        const a = meaning(read.doc), b = meaning(next), c = canonical(next, written, read.references);
        let i = 0; while (i < a.length && a[i] === c[i]) i++;
        let t = 0; while (t < text.length && text[t] === written[t]) t++;
        console.log('SEED', seed, step, name, '\nbefore', JSON.stringify(text.slice(Math.max(0, t - 120), t + 150)), '\nafter ', JSON.stringify(written.slice(Math.max(0, t - 120), t + 150)), '\ngot ', a.slice(Math.max(0,i - 150), i + 80), '\nwant', c.slice(Math.max(0,i - 150), i + 80), '\ncanonEqShown', c === b, '\ncanon', JSON.stringify(serializeFwmd(next, { ...parseFwmd(''), references: read.references }).markdown.slice(0, 600)));
      };
      assert.ok(read.ok, 'the text parses');
      // An edit from outside is to the text itself.
      if (asides && name !== 'outside') asidesKept(source, text, written, next);
      const got = meaning(read.doc);
      if (got !== meaning(next)) assert.equal(got, canonical(next, written, read.references), 'the text says what is shown');

      // Taking a line away on purpose takes the language it said.
      const lineTaken = doc.content.content.some(
        (n, i, all) =>
          n.type.name === 'attr_line' && !next.content.content.includes(n) && next.content.content.includes(all.slice(i + 1).find((b) => !isBlank(b) && b.type.name !== 'attr_line')),
      );
      if (KEEPS_LANGUAGES.has(name) && !lineTaken) {
        const had = languages(doc);
        // A `{...}` at the end of a section marks what comes after it, not a block of its own section: it goes
        // with the section, and marks another block when that one goes (#97).
        const along = new Set();
        next.descendants((n) => {
          if (n !== next && n.lastChild?.type.name === 'attr_line') {
            const m = /lang=([^\s}]+)/.exec(String(n.lastChild.attrs.raw));
            if (m) along.add(m[1]);
          }
        });
        doc.forEach((n) => {
          if (!next.content.content.includes(n)) {
            linesOf(n).forEach((raw) => {
              const m = /lang=([^\s}]+)/.exec(raw);
              if (m) along.add(m[1]);
            });
          }
        });
        // Nor does a line with another line below it mark a block, until that one goes.
        doc.forEach((n, _offset, i) => {
          if (n.type.name === 'attr_line' && doc.maybeChild(i + 1)?.type.name === 'attr_line') {
            const m = /lang=([^\s}]+)/.exec(String(n.attrs.raw));
            if (m) along.add(m[1]);
          }
        });
        for (const [word, now] of languages(next)) {
          // More of a word than there was is new text, which may be anywhere.
          if (!had.has(word) || now.count > had.get(word).count) continue;
          const was = had.get(word).langs;
          for (const lang of now.langs) {
            // What the removed block's lines said may go with them, or show on what they now sit above.
            // A word that stands in several places was in several languages, only one of which the line said.
            if (name === 'removeBlock' && (along.has(lang) || (!lang && [...was].some((l) => along.has(l))))) continue;
            // text joined to a marked block takes its language; code blocks cannot hold ws spans
            const joined = (was.has('') || now.inCode) && (name === 'join' || name === 'delete');
            assert.ok(was.has(lang) || joined, `the language of ${word} stays: ${[...was]} became ${lang}`);
          }
        }
      }

      // No `{...}` line the document holds is left out of the text, or out of order.
      let at = 0;
      const textLines = written.split(/\r?\n/);
      for (const raw of linesOf(next).flatMap((l) => l.split('\n')).filter((l) => l.startsWith('{lang=q'))) {
        // Two touching `{...}` lines merge onto one block's attrs when loaded, so match the `lang=qN` token in order.
        const token = /lang=q\d+/.exec(raw)?.[0] ?? raw;
        at = textLines.findIndex((l, i) => i >= at && (l.endsWith(raw) || l.includes(token))) + 1;
        assert.ok(at > 0, `the line ${raw} is where it was`);
      }
      if (!TYPING.has(name)) continue;
      // A line goes only with its block. Backspace in a document with no text acts on the line itself.
      if (name !== 'delete' && name !== 'join' && doc.textContent) {
        assert.ok(linesOf(doc).every((raw) => linesOf(next).includes(raw)), 'typing removes no line');
      }
      assert.ok(written.length - text.length <= 200, `the file grew by ${written.length - text.length}`);
      assert.ok(blankRuns(written) <= blankRuns(text), 'no blank lines appear');
      const was = blocksOf(parseFwmd(text));
      const now = blocksOf(read);
      const old = solidOf(doc);
      const fresh = solidOf(next);
      if (was.length !== old.length || now.length !== fresh.length) continue;
      fresh.forEach((node, j) => {
        const i = old.indexOf(node);
        if (i >= 0) assert.equal(now[j].raw, was[i].raw, 'an untouched block keeps its text');
      });
    }
    assert.deepEqual(h.uncaughtErrors, []);
  } catch (error) {
    if (process.env.SEQUENCE_DEBUG) dbg?.();
    return { seed, log: log.join(' '), message: error.message.slice(0, 500), source };
  } finally {
    if (process.env.SEQUENCE_DEBUG) for (const w of h.rewrites) console.log('WARN', seed, w.type, JSON.stringify(w.removed), JSON.stringify(w.before.slice(0, 150)), JSON.stringify(w.after.slice(0, 150)));
    h.destroy();
  }
}

// Old editing faults, by the seed that reaches them: https://github.com/johnml1135/Fieldworks-Markdown/issues/98.
// Each also has a test of its own below, since seeds move whenever the generator or the list of edits changes.
const KNOWN = {};

test('long runs of edits keep the text true to the document, and untouched blocks as they were', () => {
  const sources = repoMarkdown().filter((f) => f.text.length < 4000);
  const first = Number(process.env.SEQUENCE_FROM ?? 1);
  const count = Number(process.env.SEQUENCE_COUNT ?? Math.ceil(0.03 * SEEDS));
  const failures = [];
  for (let seed = first; seed < first + count; seed++) {
    const failure = sequence(seed, sources);
    if (failure) failures.push(failure);
  }
  // Exactly the known faults: a new one fails the test, and so does one that is fixed, to be taken off the list.
  const known = Object.entries(KNOWN)
    .map(([seed, message]) => [Number(seed), message])
    .filter(([seed]) => seed >= first && seed < first + count);
  const unknown = failures.filter((f) => !f.message.startsWith(KNOWN[f.seed] ?? '\0'));
  assert.deepEqual(unknown.slice(0, 3), [], `${unknown.length} of ${count} runs: ${unknown.map((f) => f.seed)}`);
  assert.deepEqual(failures.map((f) => [f.seed, KNOWN[f.seed]]), known, 'a known fault is gone: take it off the list');
});

test('long runs of edits keep definitions, comments and front matter, once each', () => {
  const sources = repoMarkdown().filter((f) => f.text.length < 4000);
  const first = Number(process.env.SEQUENCE_FROM ?? 1);
  const runs = Number(process.env.SEQUENCE_COUNT ?? Math.ceil(0.03 * SEEDS));
  const failures = [];
  for (let seed = first; seed < first + runs; seed++) {
    const failure = sequence(seed, sources, true);
    if (failure) failures.push(failure);
  }
  assert.deepEqual(failures.slice(0, 3), [], `${failures.length} of ${runs} runs: ${failures.map((f) => f.seed)}`);
});

test('an emptied paragraph with a {...} line, beside a line that marks nothing, is expected to say nothing', () => {
  const source = '{lang=fr}\nbonjour\n\nalpha\n\nun\n\n{.v}\n- deux\n\n{lang=q0}\n\n<!-- z2 -->\n';
  const h = open(source);
  h.editor.revealRange(source.indexOf('alpha') + 'alpha'.length);
  h.pressKey(h.pmEl(), 'Enter');
  let empty = null;
  h.view.state.doc.forEach((node, pos) => {
    if (isBlank(node)) empty ??= [pos, node];
  });
  const [pos, node] = empty;
  h.view.dispatch(h.view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, lang: 'e33', lineAbove: true }));
  h.editor.revealRange(h.text().indexOf('deux'));
  h.pressKey(h.pmEl(), 'Backspace');
  const written = h.text();
  assert.equal(written, '{lang=fr}\nbonjour\n\nalpha\n\nun\n\n[deux]{.v}\n\n{lang=q0}\n\n<!-- z2 -->\n');
  assert.equal(meaning(parseFwmd(written).doc), canonical(h.view.state.doc, written));
  h.destroy();
});

test('typing beside an empty paragraph does not add blank lines', () => {
  for (const source of ['para\n\ntail\n', '## H\n\ntail\n']) {
    const h = open(source);
    h.editor.revealRange(source.indexOf('\n'));
    h.pressKey(h.pmEl(), 'Enter');
    for (let i = 0; i < 50; i++) {
      h.view.dispatch(h.view.state.tr.insertText('Q', h.view.state.doc.content.size - 1));
    }
    assert.equal(h.text(), source.replace('tail', `tail${'Q'.repeat(50)}`));
    h.destroy();
  }
});

const GLOSS = '```{.gloss}\n\\tx  mwana\n\\mb  mw-ana\n\\ge  CL1-child\n\\ps  n-n\n```';

/** Edits that put a new node where a block was: a gloss cell, and a gloss edited as source. */
const IN_PLACE = {
  cell(r, h) {
    const cells = [...h.pmEl().querySelectorAll('.fwmd-flex-cell-input')];
    if (!cells.length) return false;
    const cell = r.pick(cells);
    const event = (name) => new cell.ownerDocument.defaultView.Event(name, { bubbles: true });
    cell.focus();
    cell.textContent = `${cell.textContent}z`;
    cell.dispatchEvent(event('input'));
    cell.dispatchEvent(event('blur'));
    return true;
  },
  source(r, h) {
    const toggles = [...h.pmEl().querySelectorAll('.fwmd-gloss-raw-toggle')].filter((b) => !b.hidden);
    if (!toggles.length) return false;
    const toggle = r.pick(toggles);
    const block = toggle.closest('.fwmd-gloss');
    h.clickButton(toggle);
    const box = block.querySelector('.fwmd-gloss-raw');
    const next = box.value.replace(/(mwana|child)/, '$1z');
    const changes = next !== box.value;
    if (changes) h.typeIn(box, next);
    h.clickButton(toggle);
    return changes;
  },
};

test('editing a gloss cell or its source keeps every line', () => {
  const done = { cell: 0, source: 0 };
  for (let seed = 1; seed <= Math.ceil(0.03 * SEEDS); seed++) {
    const r = rng(seed);
    const h = open(withLines(r, `${generate(r)}\n\n{#g lang=q900}\n${GLOSS}\n\nfin`));
    try {
      for (let step = 0; step < 10; step++) {
        const name = r.pick(Object.keys(IN_PLACE));
        const lines = linesOf(h.view.state.doc);
        const text = h.text();
        if (!IN_PLACE[name](r, h)) continue;
        done[name]++;
        assert.deepEqual(linesOf(h.view.state.doc), lines, `seed ${seed} step ${step}, ${name} on ${JSON.stringify(text)}`);
      }
    } finally {
      h.destroy();
    }
  }
  assert.ok(done.cell > 0 && done.source > 0, JSON.stringify(done));
});
