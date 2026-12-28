/**
 * Writes blocks as Markdown: prosemirror-markdown's serializer, plus what FieldWorks Markdown adds to it. A writer of
 * its own is replaced only where Pandoc or markdown-it-fwmd read its output as something else.
 */
import { defaultMarkdownSerializer, MarkdownSerializer, type MarkdownSerializerState } from 'prosemirror-markdown';
import { Fragment, type Mark, type Node as PmNode } from 'prosemirror-model';
import { type ElementAttrs, formatAttrBlock, hasElementAttrs, mergeElementAttrs, mergeLineAttrs, pickElementAttrs } from './attrs.js';
import { keyOf } from './notes.js';
import { getParser, type References } from './parse.js';

const defaults = defaultMarkdownSerializer;

/**
 * Which letters beside an emphasis marker are written as character references: those CommonMark needs, or, should a
 * block still not read back, every letter beside one.
 */
export type Spell = 'needed' | 'all';

/** What the serializer's state holds that its types leave out. */
type State = MarkdownSerializerState & {
  inAutolink?: boolean;
  inTightList: boolean;
  flushClose(size: number): void;
  options: { references: References; cell?: boolean; spell?: Spell; taken?: string[]; caption?: boolean };
};
type Write = (state: State, node: PmNode, parent: PmNode, index: number) => void;

// ---------------------------------------------------------------- the block as the text can say it

/** Only spaces and hard breaks, which write nothing. */
export const isBlank = (node: PmNode): boolean =>
  node.type.name === 'paragraph' &&
  node.content.content.every((c) => c.type.name === 'hard_break' || (c.isText && !/[^ \t]/.test(c.text!) && !c.marks.length));

const sameButNest = (a: Mark, b: Mark): boolean => a.type === b.type && a.type.create({ ...a.attrs, nest: b.attrs.nest }).eq(b);

/** How many nodes in a row, around `at`, carry `mark`. */
function runOf(nodes: readonly PmNode[], at: number, mark: Mark): number {
  const has = (node: PmNode | undefined) => !!node?.marks.some((m) => sameButNest(m, mark));
  let from = at;
  let to = at + 1;
  while (has(nodes[from - 1])) from--;
  while (has(nodes[to])) to++;
  return to - from;
}

const INNERMOST = /^(code|literal)$/;

/**
 * The marks of each node from the outside in: the longer run is outside, then the order they were nested in where they
 * were read. Without that number, equal marks join. Adjacent matching links get alternating `run` values (0/1) so
 * distinct links never coalesce while read-back stays canonical after edits or deletions.
 */
function nested(nodes: readonly PmNode[]): PmNode[] {
  let prevLink: { base: Mark; origRun: number; canonRun: number } | null = null;
  return nodes.map((node, i) => {
    if (!node.marks.length) {
      prevLink = null;
      return node;
    }
    const curLink = node.marks.find((m) => m.type.name === 'link') ?? null;
    let linkRun = 0;
    let nextPrevLink: typeof prevLink = null;
    if (curLink) {
      const base = curLink.type.create({ ...curLink.attrs, nest: 0, run: 0 });
      const origRun = Number(curLink.attrs.run) || 0;
      if (prevLink && prevLink.base.eq(base)) {
        linkRun = origRun === prevLink.origRun ? prevLink.canonRun : prevLink.canonRun ^ 1;
      }
      nextPrevLink = { base, origRun, canonRun: linkRun };
    }
    prevLink = nextPrevLink;
    const order = node.marks
      .map((mark) => ({ mark, run: runOf(nodes, i, mark) }))
      .sort(
        (a, b) =>
          Number(INNERMOST.test(a.mark.type.name)) - Number(INNERMOST.test(b.mark.type.name)) ||
          b.run - a.run ||
          a.mark.attrs.nest - b.mark.attrs.nest,
      );
    return node.mark(
      order.map(({ mark }) => {
        if (mark.type.name === 'link') return mark.type.create({ ...mark.attrs, nest: 0, run: linkRun });
        return 'nest' in mark.attrs ? mark.type.create({ ...mark.attrs, nest: 0, stuck: false }) : mark;
      }),
    );
  });
}

/** `nodes` without the spaces and breaks at either end, which Markdown cannot say. */
function trimmed(nodes: PmNode[]): PmNode[] {
  const out = [...nodes];
  for (const [at, space] of [
    [() => 0, /^[ \t]+/],
    [() => out.length - 1, /[ \t]+$/],
  ] as const) {
    for (let node = out[at()]; node; node = out[at()]) {
      if (node.type.name === 'hard_break') out.splice(at(), 1);
      else if (node.isText && space.test(node.text!) && !node.marks.some((m) => m.type.name === 'code')) {
        const text = node.text!.replace(space, '');
        if (text) {
          out[at()] = node.type.schema.text(text, node.marks);
          break;
        }
        out.splice(at(), 1);
      } else break;
    }
  }
  return out;
}

/** `[text]{attrs}` around all the text of `paragraph`, outside any span already there. */
function spanned(paragraph: PmNode, attrs: ElementAttrs, skip = 0): PmNode {
  const { ws } = paragraph.type.schema.marks;
  const via = attrs.lang ? null : (attrs.classes.find((c) => c === 'v' || c === 'a') ?? null);
  const outer = ws.create({ ...attrs, via, classes: attrs.classes.filter((c) => c !== via), nest: -1 });
  const body = trimmed(paragraph.content.cut(skip).content as PmNode[]).map((child) => child.mark([outer, ...child.marks]));
  return paragraph.type.create(null, paragraph.content.cut(0, skip).append(Fragment.from(body)));
}

/** A task box stays a task box, outside any span. */
const TASK_BOX = /^\[[ xX]\] /;

const NO_ATTRS = { id: null, classes: [], lang: null, dir: null, extraAttrs: [] };

/** `node` with its attributes where Markdown says them: on a span or on the heading. */
function attributed(node: PmNode): PmNode {
  const name = node.type.name;
  const attrs = pickElementAttrs(node.attrs);
  if (!hasElementAttrs(attrs)) return node;
  if (name === 'paragraph') return isBlank(node) || node.attrs.lineAbove ? node : spanned(node, attrs);
  if (name === 'table_cell' || name === 'table_header') {
    const cells = node.content.content.map((c) => (c.isTextblock && !isBlank(c) ? spanned(c, mergeElementAttrs(attrs, pickElementAttrs(c.attrs))) : c));
    return node.type.create({ ...node.attrs, ...NO_ATTRS }, cells);
  }
  if (name === 'list_item' && node.attrs.lineAbove) return node;
  const first = node.firstChild;
  if (name !== 'list_item' || !first || isBlank(first) || (first.type.name !== 'paragraph' && first.type.name !== 'heading')) return node;
  const merged = mergeElementAttrs(attrs, pickElementAttrs(first.attrs));
  const inner =
    first.type.name === 'heading'
      ? first.type.create({ ...first.attrs, ...merged }, first.content)
      : spanned(first, merged, TASK_BOX.exec(first.textContent)?.[0].length ?? 0);
  return node.type.create({ ...node.attrs, ...NO_ATTRS }, node.content.replaceChild(0, inner));
}

/** `value` with the line breaks in its strings written as spaces. */
function oneLine(value: unknown): unknown {
  if (typeof value === 'string') return value.replace(/\n/g, ' ');
  if (Array.isArray(value)) return value.map(oneLine);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, oneLine(v)]));
}

/** A block as the writer takes it: the form in which two blocks that say the same are equal. */
export function prepare(written: PmNode): PmNode {
  const node = attributed(written);
  if (node.type.spec.code || node.isLeaf) return node;
  if (node.isTextblock) {
    let inline = node.content.content as PmNode[];
    // A heading is one line, also inside what is written as it was read: inline HTML, titles, alt text, `{...}`.
    if (node.type.name === 'heading') {
      inline = inline.map((c) => {
        const marks = c.marks.map((m) => m.type.create(oneLine(m.attrs) as Mark['attrs']));
        if (c.type.name === 'hard_break') return c.type.schema.text(' ', marks);
        return c.isText ? c.mark(marks) : c.type.create(oneLine(c.attrs) as PmNode['attrs'], c.content, marks);
      });
    }
    return node.type.create(node.attrs, nested(trimmed(inline)));
  }
  return node.type.create(node.attrs, node.content.content.filter((c) => !isBlank(c)).map(prepare));
}

// ---------------------------------------------------------------- text

/** What would be read as an entity, or as the attributes of what is before it. */
const ENTITY = /&(?=#[xX]?[0-9a-fA-F]{1,7};|[a-zA-Z][a-zA-Z0-9]{1,31};)/g;
const ATTR_OPEN = /\{(?=\s*(?:[#.][^{}\s]|[^{}\s=]+=)[^{}]*\})/g;
// A `{` can also open a block that closes in what is written after its text node, so each one ATTR_OPEN leaves is
// marked, and looked at again once the block is written. No text holds the mark, as reading makes U+0000 U+FFFD, and
// it starts and ends like the brace, which prosemirror-markdown looks at where it repairs the edge of an emphasis.
const BRACE = '{\0{';
/**
 * prosemirror-markdown sees half of a symbol outside the first plane, such as an emoji, beside an emphasis marker, and
 * parts them with a space. Until it has, such a symbol starts and ends with a `.` marked as above.
 */
const WRAPPED = /\.\0|\0\./g;
/** An attribute block as markdown-it-fwmd reads it (locate.ts, blockAt). */
const TOKEN = `(?:#[\\p{L}\\p{M}\\p{N}_.:-]+|\\.[\\p{L}\\p{M}\\p{N}_-]+|[A-Za-z_:][A-Za-z0-9_.:-]*=(?:"[^"\\n]*(?:\\n[^"\\n]*)*"|[^\\s"'=<>\`}]+))`;
const ATTR_BLOCK = new RegExp(`\\{[^\\S\\n]*${TOKEN}(?:[^\\S\\n]+${TOKEN})*[^\\S\\n]*\\}`, 'uy');
/** In a caption a typed `{` is a letter wherever it stands. */
const ANY_BRACE = /\{/g;
/** Markers that would start a list, heading, quote, div, table, rule or setext underline. */
const LINE_STARTS = [/^([ \t]*)((?=[^\n]*-)(?=[^\n]*[|:])[|:-](?=[-|: \t]*$))/, /^([ \t]*)(#{1,6}(?=\s|$)|>|[-+](?=\s|$)|:::|[-=](?=[-= \t]*$))/, /^([ \t]*\d{1,9})([.)](?=\s|$))/];
/**
 * A block that starts `a.`, `i)`, `(A)` or `(1)` is a list to Pandoc (fancy lists), though not to markdown-it. After a
 * capital's `.` Pandoc wants two spaces. Such a list cannot interrupt a paragraph, so later lines need nothing.
 */
const FANCY_STARTS = [
  /^([ \t]*)(\((?:[\p{Ll}\p{Lt}\p{Lu}]\p{M}*|[ivxlcdm]+|[IVXLCDM]+|\d{1,9})\)(?=\s|$))/u,
  /^([ \t]*(?:[\p{Ll}\p{Lt}\p{Lu}]\p{M}*|[ivxlcdm]+|[IVXLCDM]+))(\)(?=\s|$))/u,
  /^([ \t]*(?:[\p{Ll}\p{Lt}]\p{M}*|[ivxlcdm]+))(\.(?=\s|$))/u,
  /^([ \t]*(?:\p{Lu}\p{M}*|[IVXLCDM]+))(\.(?=  | ?\t|$))/u,
];
const ALERT = /^(\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\])(?: |$)/;

/** Whether `label` is a link definition's, or with a `^` a footnote's. */
function isDefined(label: string, references: References): boolean {
  const md = getParser();
  return md.utils.normalizeReference(label) in references || (label.startsWith('^') && keyOf(md, label.slice(1)) in references);
}

/**
 * `text` escaped. A bracket is written plain where it can open no link, note or span, so that task boxes and GitHub
 * alerts stay readable.
 */
function escapeText(text: string, lineStart: boolean, inLabel: boolean, blockStart: boolean, { references, caption }: State['options']): string {
  const bracket = (c: string, i: number): boolean => {
    if (inLabel || text[i - 1] === '^') return true;
    if (c === ']') return i === text.length - 1 || '([{:'.includes(text[i + 1]);
    const end = text.indexOf(']', i);
    return end < 0 || end === text.length - 1 || '([{:'.includes(text[end + 1]) || isDefined(text.slice(i + 1, end), references);
  };
  const word = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
  let out = text
    .replace(/[\\`*<[\]_]|~(?=~)/g, (c, i: number) => {
      if (c === '_' && word(text[i - 1]) && word(text[i + 1])) return c;
      return (c === '[' || c === ']') && !bracket(c, i) ? c : `\\${c}`;
    })
    .replace(ENTITY, '\\&')
    .replace(caption ? ANY_BRACE : ATTR_OPEN, '\\{');
  // `x^2^` and `H~2~O` are left as typed, though Pandoc reads markup there: an escape would take away what the author
  // wrote for Pandoc.
  if (lineStart) for (const start of LINE_STARTS) out = out.replace(start, '$1\\$2');
  if (blockStart) for (const start of FANCY_STARTS) out = out.replace(start, '$1\\$2');
  return out;
}

const graphemes = new Intl.Segmenter();

/** `grapheme` as character references, from its first code point that is part of a word: never half a letter. */
const spelled = (grapheme: string): string =>
  grapheme.replace(/[^\s\p{P}\p{S}].*$/su, (word) => [...word].map((c) => `&#${c.codePointAt(0)};`).join(''));

/**
 * Whether the letter in `node` beside `other` (`side` -1 before it, 1 after) keeps an emphasis marker between them from
 * opening or closing. CommonMark: a marker with punctuation on its inner side needs space or punctuation on its outer
 * side. The inner side is `other`'s, the one with more marks: its own punctuation, or what another mark writes there.
 */
function edgeNeeds(node: PmNode, other: PmNode | null, side: -1 | 1, how: Spell): boolean {
  const extra = other?.marks.filter((m) => m.type.name !== 'literal' && !m.isInSet(node.marks)) ?? [];
  if (!other || !extra.length) return false;
  if (how === 'all') return true;
  const has = (names: RegExp) => extra.some((m) => names.test(m.type.name));
  if (!has(/^(em|strong|strike)$/)) return false;
  if (!other.isText || has(/^(code|link|ws)$/) || (has(/^strike$/) && has(/^(em|strong)$/))) return true;
  return (side < 0 ? /[\p{P}\p{S}]$/u : /^[\p{P}\p{S}]/u).test(other.text!);
}

const writeText: Write = (state, node, parent, index) => {
  if (state.inAutolink) return state.text(node.text!, false);
  const { references, cell } = state.options;
  const before = index ? parent.child(index - 1).type.name : null;
  const lineStart = !cell && parent.type.name !== 'heading' && (before === null || before === 'hard_break');
  const inLabel = node.marks.some((m) => m.type.name === 'ws' || m.type.name === 'link');
  let text = node.text!.replace(/\0/g, '\uFFFD');
  let out = '';
  // GitHub takes the marker of an alert only on a line of its own; to the others the line break is a space.
  const alert = before === null && !cell && !inLabel && parent.type.name === 'paragraph' ? ALERT.exec(text) : null;
  if (alert) {
    out = `${alert[1]}${alert[0].endsWith(' ') ? '\n' : ''}`;
    text = text.slice(alert[0].length);
  }
  // the rest of an alert's text is a later line
  const blockStart = !cell && parent.type.name !== 'heading' && before === null && !alert;
  let rest = escapeText(text, lineStart, inLabel, blockStart, state.options);
  if (node.marks.some((m) => m.type.name === 'literal')) rest = text.replace(/[\^~]/g, '\\$&');
  // after a reference that starts a line, `:` would make a definition of it
  let above = index - 2;
  while (above >= 0 && /^[ \t]*$/.test(parent.child(above).text ?? '-')) above--;
  if (before === 'note_ref' && (above < 0 || parent.child(above).type.name === 'hard_break')) rest = rest.replace(/^:/, '\\:');
  const how = state.options.spell;
  if (how) {
    // The letter beside an emphasis marker, written as a character reference: the marker then has punctuation on both
    // sides, and opens or closes there. Not only letters and digits: a vowel sign, virama, combining accent or joiner
    // ends a word too, and is written with the letter it belongs to.
    if (/^[^\s\p{P}\p{S}]/u.test(rest) && edgeNeeds(node, parent.maybeChild(index - 1), -1, how)) {
      const first = graphemes.segment(rest).containing(0)!.segment;
      rest = spelled(first) + rest.slice(first.length);
    }
    if (/[^\s\p{P}\p{S}]$/u.test(rest) && edgeNeeds(node, parent.maybeChild(index + 1), 1, how)) {
      const last = graphemes.segment(rest).containing(rest.length - 1)!.segment;
      rest = rest.slice(0, -last.length) + spelled(last);
    }
  }
  // A `^` that opens a span's text would make `[^d]{...}` a footnote mark, where a definition has that name.
  if (inLabel) rest = rest.replace(/^\^/, '\\^');
  // A heading's closing `#`s are not read as its text.
  if (parent.type.name === 'heading' && index === parent.childCount - 1) rest = rest.replace(/(^|\s)(#+)$/, '$1\\$2');
  // The text of a span that is also a definition's label would be read as a link or a note: its first letter is
  // written as a character reference, which no label matches.
  if (node.marks.some((m) => m.type.name === 'ws') && isDefined(node.text!, references)) {
    rest = `&#${node.text!.codePointAt(0)};${rest.replace(/^\\?./u, '')}`;
  }
  const marked = rest
    .replace(/\\[^]|\{/g, (c) => (c === '{' ? BRACE : c))
    .replace(/[\p{P}\p{S}]/gu, (c) => (c.length > 1 ? `.\0${c}\0.` : c));
  state.text(out + marked, false);
};

// ---------------------------------------------------------------- marks

/**
 * An address, then its title. Uses `<...>` when the destination contains spaces, control chars, or
 * unbalanced parentheses so addresses are kept as written without percent-encoding (#192). An `&`
 * that would make an entity is written `&amp;`: in a title Pandoc still reads an entity after `\&`.
 */
function destination(href: string, title: string | null): string {
  let depth = 0;
  for (const c of href) {
    if (c === '(') depth++;
    else if (c === ')' && --depth < 0) break;
  }
  const hasNewline = /[\r\n]/.test(href);
  const angle = !hasNewline && (/[ \u0000-\u001f\u007f]/.test(href) || depth !== 0);
  let url = href.replace(/[<>\\]/g, '\\$&').replace(ENTITY, '&amp;');
  if (angle) {
    url = `<${url}>`;
  } else if (hasNewline) {
    url = url.replace(/[()]/g, '\\$&').replace(/ /g, '%20').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  }
  return title ? `${url} "${title.replace(/["\\]/g, '\\$&').replace(ENTITY, '&amp;')}"` : url;
}

const attrsOf = (attrs: Record<string, unknown>): string => formatAttrBlock(pickElementAttrs(attrs));

/** prosemirror-markdown's mark, with the `{...}` that FWMD lets follow it. */
const withAttrs = (mark: 'em' | 'strong', close: string) => ({
  ...defaults.marks[mark],
  close: (_state: MarkdownSerializerState, m: Mark) => close + attrsOf(m.attrs),
});

/** The fence of a code span and its padding: readers take one space from each side of a span that has both. */
function codeFence(node: PmNode): [string, string] {
  const fence = '`'.repeat(Math.max(0, ...(node.text!.match(/`+/g) ?? []).map((run) => run.length)) + 1);
  const pad = /^`|`$|^ .*[^ ].* $/s.test(node.text!) ? ' ' : '';
  return [fence + pad, pad + fence];
}

/**
 * Right after a code span with no attributes, the backticks of this one would run into its closing ones: brackets keep
 * them apart. Elsewhere they would move this one's attributes to a span around it.
 */
function bracketed(mark: Mark, parent: PmNode, index: number): boolean {
  const before = parent.maybeChild(index - 1)?.marks.find((m) => m.type === mark.type);
  return !!attrsOf(mark.attrs) && !!before && !attrsOf(before.attrs);
}

const marks: ConstructorParameters<typeof MarkdownSerializer>[1] = {
  ws: {
    open: (_state, mark) => (formatAttrBlock(mark.attrs) ? '[' : ''),
    close: (_state, mark) => (formatAttrBlock(mark.attrs) ? `]${formatAttrBlock(mark.attrs)}` : ''),
    mixable: false,
  },
  em: withAttrs('em', '*'),
  strong: withAttrs('strong', '**'),
  literal: { open: '', close: '', mixable: true },
  strike: {
    open: '~~',
    close: (_state, mark) => `~~${attrsOf(mark.attrs)}`,
    mixable: true,
    expelEnclosingWhitespace: true,
  },
  link: {
    ...defaults.marks.link,
    // `<address>` only where it reads back as an autolink (no spaces, control chars, or angle brackets).
    open(state, mark, parent, index) {
      const start = (defaults.marks.link.open as (...args: unknown[]) => string)(state, mark, parent, index);
      const { href } = mark.attrs;
      if (!(state as State).inAutolink || !/[\u0000-\u0020\u007f<>]/.test(href)) return start;
      (state as State).inAutolink = false;
      return '[';
    },
    close(state, mark, parent, index) {
      const auto = (state as State).inAutolink;
      const close = defaults.marks.link.close as (...args: unknown[]) => string;
      const end = auto ? close(state, mark, parent, index) : `](${destination(mark.attrs.href, mark.attrs.title)})`;
      return end + attrsOf(mark.attrs);
    },
  },
  code: {
    escape: false,
    open: (_state, mark, parent, index) => (bracketed(mark, parent, index) ? '[' : '') + codeFence(parent.child(index))[0],
    close: (_state, mark, parent, index) => {
      const end = codeFence(parent.child(index - 1))[1];
      return bracketed(mark, parent, index - 1) ? `${end}]${attrsOf(mark.attrs)}` : end + attrsOf(mark.attrs);
    },
  },
};

// ---------------------------------------------------------------- nodes

function lines(state: MarkdownSerializerState, node: PmNode, text: string): void {
  state.text(text, false);
  state.closeBlock(node);
}

const raw: Write = (state, node) => lines(state, node, String(node.attrs.raw));
const rawInline: Write = (state, node) => state.text(String(node.attrs.raw), false);

/** Writes a block's attributes on a line above it (always for blocks without inline attrs, else when `lineAbove` is set). */
const lineAbove =
  (write: Write, always = true): Write =>
  (state, node, parent, index) => {
    const block = (always || node.attrs.lineAbove) ? attrsOf(node.attrs) : '';
    if (block) {
      if (node.type.name === 'paragraph' && parent.type.name === 'list_item' && !state.inTightList) {
        state.write(block);
        state.closeBlock(node);
      } else {
        state.write(`${block}\n`);
      }
    }
    write(state, node, parent, index);
  };

/** Lines of a fence's text that would end it make the fence longer. */
function fenceFor(fence: string, text: string): string {
  let out = fence;
  while (new RegExp(`^ {0,3}${out}`, 'm').test(text)) out += out[0];
  return out;
}

/** Blocks whose text is kept as it is, so a `:::` line can stand in it. */
const VERBATIM = /^(code_block|gloss_block|raw_html_block|note_def)$/;

/**
 * The fence a div needs: its own, or one longer than every `:::` line inside, which would close it even from
 * inside a code block. In a quote such a line has its `>` before it, so it closes nothing.
 */
export function divFence(div: PmNode, fence: string): string {
  let need = fence.length;
  div.descendants((node) => {
    if (node.type.name === 'blockquote') return false;
    if (!VERBATIM.test(node.type.name)) return true;
    const text = node.isTextblock ? node.textContent : String(node.attrs.raw);
    for (const m of text.matchAll(/^ {0,3}(:{3,})[ \t]*$/gm)) need = Math.max(need, m[1].length + 1);
    return false;
  });
  return ':'.repeat(need);
}

/** The `{...}` of a fence's opening line, where Pandoc and markdown-it-fwmd take backslash escapes out. */
function fenceAttrs(attrs: ElementAttrs): string {
  const escaped = (v: string) => v.replace(/\\(?=[!-/:-@[-`{-~]|$)/g, '\\\\');
  return formatAttrBlock({ ...attrs, extraAttrs: attrs.extraAttrs.map(([k, v]) => [k, escaped(v)]) });
}

const fencedDiv: Write = (state, node) => {
  const fence = divFence(node, String(node.attrs.fence || ':::'));
  let attrs = formatAttrBlock(node.attrs);
  // On this line Pandoc and markdown-it-fwmd do not read `.name:::` or `..name`, but do read the same as `class="..."`.
  const classes = pickElementAttrs(node.attrs).classes;
  if (classes.some((c) => c.endsWith(':::') || c.startsWith('.'))) {
    const rest = formatAttrBlock({ ...node.attrs, classes: [], via: null }).slice(1, -1);
    attrs = `{${[`class="${classes.join(' ')}"`, rest].filter(Boolean).join(' ')}}`;
  }
  state.write(`${fence} ${attrs || '{}'}`);
  state.closeBlock(node);
  state.renderContent(node);
  state.write(fence);
  state.closeBlock(node);
};

const table: Write = (state, node) => {
  const { references, spell } = state.options;
  const cellText = (cell: PmNode): string => {
    const parts: string[] = [];
    // A cell holds one line of text: a heading or quote put in one keeps its text only.
    cell.descendants((block) => {
      if (!block.isTextblock) return true;
      const paragraph = block.type.schema.nodes.paragraph.create({ ...block.attrs, lineAbove: false }, block.content);
      parts.push(render(paragraph, { references, spell, cell: true }).replace(/\\?\n/g, ' ').replace(/\|/g, '\\|'));
      return false;
    });
    return parts.filter(Boolean).join(' ');
  };
  const rows: string[] = [];
  const align: string[] = [];
  node.forEach((row, _offset, r) => {
    const cells: string[] = [];
    row.forEach((cell) => {
      cells.push(cellText(cell));
      const mark = { left: ':---', center: ':---:', right: '---:' }[cell.attrs.align as string] ?? '---';
      if (r === 0) for (let s = 0; s < (Number(cell.attrs.colspan) || 1); s++) align.push(mark);
    });
    rows.push(`| ${cells.join(' | ')} |${row.attrs.extra ?? ''}`);
    if (r === 0) rows.push(`| ${align.join(' | ')} |`);
  });
  lines(state, node, rows.join('\n'));
};

/** Whether `block` can follow `before` on the next line, as it must in a tight list. */
function joins(before: PmNode, block: PmNode): boolean {
  if (before.type.name === 'attr_line') return block.type.name !== 'paragraph';
  if (/^(heading|code_block|gloss_block|horizontal_rule)$/.test(before.type.name)) return true;
  if (block.type.name === 'bullet_list' || block.type.name === 'ordered_list') {
    // Under text, an empty item would be a heading's underline, and only a list from 1 can start.
    return block.firstChild!.childCount > 0 && (block.attrs.order ?? 1) === 1;
  }
  return /^(heading|code_block|gloss_block|blockquote)$/.test(block.type.name);
}

const listItem: Write = (state, node, parent, index) => {
  const tight = state.inTightList;
  const own = index === 0 && node.attrs.lineAbove ? pickElementAttrs(node.attrs) : null;
  const itemAttrs = own && hasElementAttrs(own) ? own : null;
  const markChildren = !!itemAttrs && node.childCount > 1;
  if (itemAttrs && !markChildren) {
    state.inTightList = false;
    state.write(formatAttrBlock(itemAttrs));
    state.closeBlock(node);
  }
  let placedId = false;
  node.forEach((child, _offset, i) => {
    state.inTightList = itemAttrs ? false : tight && i > 0 && joins(node.child(i - 1), child);
    if (state.inTightList) state.flushClose(1);
    let rendered = child;
    if (markChildren && 'lineAbove' in child.type.spec.attrs!) {
      const share = placedId ? { ...itemAttrs, id: null } : itemAttrs;
      const merged = mergeLineAttrs(share, pickElementAttrs(child.attrs));
      placedId = true;
      rendered = child.type.create({ ...child.attrs, ...merged, lineAbove: true }, child.content, child.marks);
    }
    state.render(rendered, node, i);
  });
  const next = parent.maybeChild(index + 1);
  const nextAttrs = next?.type.name === 'list_item' && next.attrs.lineAbove ? attrsOf(next.attrs) : '';
  if (nextAttrs) {
    state.flushClose(tight ? 1 : 2);
    state.write(nextAttrs);
    state.closeBlock(node);
  }
  state.inTightList = tight;
};

/**
 * The marker of a list: `.` or `)` for an ordered one. A list joins one of its own kind that has the same marker, so it
 * takes one that is not `taken` by a neighbor.
 */
function markerFor(list: PmNode, taken: readonly string[]): string {
  const own = list.type.name === 'ordered_list' ? ['.', ')'] : [list.attrs.bullet || '-', '-', '*', '+'];
  // With all taken it avoids the first, that of the list above: the kept list below is written anew.
  return own.find((marker) => !taken.includes(marker)) ?? own.find((marker) => marker !== taken[0]) ?? own[0];
}

/** The marker of the list at `index`, after those of its kind right above it. */
function markerAt(state: MarkdownSerializerState, parent: PmNode, index: number): string {
  const list = parent.child(index);
  // A block written by itself is told what its neighbors in the file have.
  if (parent.type.name === 'doc') return markerFor(list, (state as State).options.taken ?? []);
  let first = index;
  while (first > 0 && parent.child(first - 1).type === list.type) first--;
  let marker = markerFor(parent.child(first), []);
  while (first < index) marker = markerFor(parent.child(++first), [marker]);
  return marker;
}

const bulletList: Write = (state, node, parent, index) => {
  const marker = markerAt(state, parent, index);
  state.renderList(node, '  ', () => `${marker} `);
};

/** prosemirror-markdown's ordered list, with its delimiter chosen. */
const orderedList: Write = (state, node, parent, index) => {
  const marker = markerAt(state, parent, index);
  const start = Number(node.attrs.order ?? 1);
  const width = String(start + node.childCount - 1).length;
  state.renderList(node, ' '.repeat(width + 2), (i) => `${String(start + i).padStart(width)}${marker} `);
};

const nodes: Record<string, Write> = {
  ...(defaults.nodes as Record<string, Write>),
  front_matter: raw,
  raw_html_block: raw,
  attr_line: raw,
  raw_html_inline: rawInline,
  note_ref: rawInline,
  attr_space: rawInline,
  note_def: (state, node) => lines(state, node, node.textContent),
  text: writeText,
  paragraph: lineAbove(defaults.nodes.paragraph as Write, false),
  blockquote: lineAbove(defaults.nodes.blockquote as Write),
  list_item: listItem,
  bullet_list: lineAbove(bulletList),
  ordered_list: lineAbove(orderedList),
  horizontal_rule: lineAbove(defaults.nodes.horizontal_rule as Write),
  table: lineAbove(table),
  fenced_div: fencedDiv,
  heading(state, node) {
    const attrs = attrsOf(node.attrs);
    if (attrs && node.attrs.lineAbove) state.write(`${attrs}\n`);
    state.write(`${'#'.repeat(node.attrs.level)} `);
    state.renderInline(node, false);
    // The space keeps the block's attributes off what ends the text.
    if (attrs && !node.attrs.lineAbove) state.write(node.childCount ? ` ${attrs}` : attrs);
    state.closeBlock(node);
  },
  code_block(state, node) {
    const fence = fenceFor(String(node.attrs.fence || '```'), node.textContent);
    const attrs = pickElementAttrs(node.attrs);
    const line = node.attrs.lineAbove ? formatAttrBlock(attrs) : '';
    const open = [node.attrs.info, line ? '' : fenceAttrs(attrs)].filter(Boolean).join(' ');
    if (line) state.write(`${line}\n`);
    lines(state, node, `${fence}${open}\n${node.textContent ? `${node.textContent}\n` : ''}${fence}`);
  },
  gloss_block(state, node) {
    const text = String(node.attrs.raw);
    const fence = fenceFor(String(node.attrs.fence || '```'), text);
    // A fence written as ```` ```gloss ```` says `.gloss` by that word, and is saved so.
    const info = String(node.attrs.info).trimEnd();
    const word = info.trim().split(/\s+/)[0] === 'gloss';
    const attrs = pickElementAttrs(node.attrs);
    let line = '';
    if (node.attrs.lineAbove) {
      const above = { ...attrs, classes: attrs.classes.filter((c) => c !== 'gloss') };
      line = formatAttrBlock(above);
      attrs.id = null;
      attrs.lang = null;
      attrs.dir = null;
      attrs.extraAttrs = [];
      attrs.classes = attrs.classes.includes('gloss') ? ['gloss'] : [];
    }
    if (word) attrs.classes = attrs.classes.filter((c) => c !== 'gloss');
    const open = word ? [info, fenceAttrs(attrs)].filter(Boolean).join(' ') : fenceAttrs(attrs) || info;
    if (line) state.write(`${line}\n`);
    lines(state, node, `${fence}${open}\n${text ? `${text}\n` : ''}${fence}`);
  },
  image(state, node) {
    // The caption is kept as its source, so only a bracket without its partner is escaped.
    let caption = String(node.attrs.alt);
    const open: number[] = [];
    const alone: number[] = [];
    for (const m of caption.matchAll(/\\.|[[\]]/g)) {
      if (m[0] === '[') open.push(m.index);
      else if (m[0] === ']' && open.pop() === undefined) alone.push(m.index);
    }
    for (const at of [...alone, ...open].sort((a, b) => b - a)) caption = `${caption.slice(0, at)}\\${caption.slice(at)}`;
    state.text(`![${caption}](${destination(node.attrs.src, node.attrs.title)})${attrsOf(node.attrs)}`, false);
  },
};

const serializer = new MarkdownSerializer(nodes as ConstructorParameters<typeof MarkdownSerializer>[0], marks);

function render(node: PmNode, options: State['options']): string {
  const doc = node.type.schema.nodes.doc.create(null, prepare(node));
  const [start, ...rest] = serializer.serialize(doc, options as object).replace(WRAPPED, '').split(BRACE);
  const written = [start, ...rest].join('{');
  let at = start.length;
  return rest.reduce((out, part) => {
    ATTR_BLOCK.lastIndex = at;
    at += 1 + part.length;
    return `${out}${ATTR_BLOCK.test(written) ? '\\{' : '{'}${part}`;
  }, start);
}

/**
 * One block as Markdown. `references` are the document's definitions, which text must not come to use. `spell` is for
 * emphasis that would not otherwise open or close where it does. `taken` are the list markers of its neighbors.
 */
export function serializeBlock(node: PmNode, references: References = {}, spell?: Spell, taken?: string[]): string {
  return render(node, { references, spell, taken });
}

/** A picture's caption, a paragraph, as Markdown. */
export function serializeCaption(paragraph: PmNode, spell?: Spell): string {
  return render(paragraph, { references: {}, caption: true, spell });
}
