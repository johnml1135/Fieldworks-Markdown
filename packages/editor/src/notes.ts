// Footnotes, which the editor keeps as written and does not edit: a `[^label]` reference and a `[^label]: ...`
// definition each come out as one token that holds its source. The label rule is that of markdown-it-fwmd's
// footnote reader (spec R-L0-5): a label holds no line break and no unescaped bracket, and not only spaces.
import { decodeHTML } from 'entities';
import MarkdownIt from 'markdown-it';
import { fwmdSyntax } from 'markdown-it-fwmd';

// not MarkdownIt.StateBlock: that namespace does not exist in the ESM types
type StateBlock = Parameters<Parameters<MarkdownIt['block']['ruler']['push']>[1]>[0];
type StateInline = Parameters<Parameters<MarkdownIt['inline']['ruler']['push']>[1]>[0];
type Token = StateBlock['tokens'][number];

/** The index of the `]` of a `[^label]` at `src[at]`, or -1. */
export function labelEnd(src: string, at: number, max: number): number {
  if (src.charCodeAt(at) !== 0x5b || src.charCodeAt(at + 1) !== 0x5e) return -1;
  let visible = false;
  for (let i = at + 2; i < max; i++) {
    const c = src[i];
    if (c === ']') return visible ? i : -1;
    if (c === '[' || c === '\n') return -1;
    if (c === '\\') i++;
    if (c !== ' ' && c !== '\t') visible = true;
  }
  return -1;
}

/**
 * Strict footnote reference syntax accepted from another window's HTML: `[^label]` with no
 * whitespace, newlines, brackets, backslashes, control chars, or HTML angle brackets in the label.
 */
const NOTE_REF_RE = /^\[\^[^\s[\]<>\\\u0000-\u001f\u007f\ufffc]+\]$/;
const SAFE_FENCE_INFO_RE = /^[\w.+#-]*( [\w.+#-]+)*$/;
const UNSAFE_NOTE_ATTR_RE = /^(?:on\w+|style|href|src|formaction|xlink:href|raw)$/i;

export function isSafePastedNoteRef(raw: string): boolean {
  return NOTE_REF_RE.test(raw);
}

// Defined labels are kept with the link reference definitions, so that a piece of a document can be read with
// them. A link label cannot hold a line break, so these never answer to a link. `label` is without its `^`. Labels
// are matched as markdown-it-fwmd matches them (normalizeLabel of its runs), composed and decomposed letters alike.
export const keyOf = (md: MarkdownIt, label: string): string =>
  '\n^' + md.utils.normalizeReference(label.normalize('NFC')).normalize('NFC');

type NoteDefHook = (tokens: readonly Token[], addedRefs: readonly string[], md: MarkdownIt, env: unknown) => void;

function makeDefinitionRule(onNoteDef?: NoteDefHook) {
  return function definitionRule(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
    if (state.sCount[startLine] - state.blkIndent >= 4) return false;
    const start = state.bMarks[startLine] + state.tShift[startLine];
    const max = state.eMarks[startLine];
    const close = labelEnd(state.src, start, max);
    if (close < 0 || state.src[close + 1] !== ':') return false;
    if (state.level >= (state.md.options as { maxNesting: number }).maxNesting * 0.8) return false;
    if (silent) return true;
    const env = state.env as { references?: Record<string, unknown> };
    const refsBefore = onNoteDef ? new Set(Object.keys(env.references ?? {})) : null;
    (env.references ||= {})[keyOf(state.md, state.src.slice(start + 2, close))] = true;

    // Where the note ends: its content is read with the first line, and the ones below, indented four columns, and
    // what it reads is thrown away.
    let pos = close + 2;
    const column = state.sCount[startLine] + pos - start;
    let offset = column;
    for (; pos < max; pos++) {
      const c = state.src.charCodeAt(pos);
      if (c === 0x09) offset += 4 - ((offset + state.bsCount[startLine]) % 4);
      else if (c === 0x20) offset++;
      else break;
    }
    const { blkIndent, parentType, tight } = state;
    const bMark = state.bMarks[startLine];
    const tShift = state.tShift[startLine];
    const sCount = state.sCount[startLine];
    const count = state.tokens.length;
    const indent = blkIndent + 4;
    const from = Math.max(bMark, close + 2 - indent);
    state.bMarks[startLine] = from;
    state.tShift[startLine] = pos - from;
    state.sCount[startLine] = indent + offset - column;
    state.blkIndent = indent;
    (state as { parentType: string }).parentType = 'fwmd_note';
    state.md.block.tokenize(state, startLine, endLine);
    if (onNoteDef) {
      const addedRefs = Object.keys(env.references ?? {}).filter((k) => !refsBefore!.has(k));
      onNoteDef(state.tokens.slice(count), addedRefs, state.md, env);
    }
    state.bMarks[startLine] = bMark;
    state.tShift[startLine] = tShift;
    state.sCount[startLine] = sCount;
    state.blkIndent = blkIndent;
    state.parentType = parentType;
    state.tight = tight;
    state.tokens.length = count;

    let end = state.line;
    while (end > startLine + 1 && state.isEmpty(end - 1)) end--;
    const token = state.push('fwmd_note_def', '', 0);
    token.block = true;
    token.map = [startLine, end];
    token.content = state.getLines(startLine, end, blkIndent, false).trimEnd();
    return true;
  };
}

function referenceRule(state: StateInline, silent: boolean): boolean {
  const bang = state.src.charCodeAt(state.pos) === 0x21; // `![^a]` is `!` and a note, not a picture
  const at = bang ? state.pos + 1 : state.pos;
  const close = labelEnd(state.src, at, state.posMax);
  if (close < 0) return false;
  // With no definition it is text (R-L0-7), or the link or span that follows, and stays text to be edited.
  const references = (state.env as { references?: Record<string, unknown> }).references;
  if (!references?.[keyOf(state.md, state.src.slice(at + 2, close))]) return false;
  if (silent || bang) {
    if (!silent) state.pending += '!';
    state.pos++;
    return true;
  }
  // Attributes on a reference are part of it (R-L1-26).
  const attrs = /^\{(?:"(?:\\.|[^"\\\n])*"|[^{}"\n])*\}/.exec(state.src.slice(close + 1, state.posMax))?.[0] ?? '';
  state.push('fwmd_note_ref', '', 0).content = state.src.slice(at, close + 1) + attrs;
  state.pos = close + 1 + attrs.length;
  return true;
}

export function keepNotes(md: MarkdownIt, onNoteDef?: NoteDefHook): void {
  md.block.ruler.before('table', 'fwmd_note_def', makeDefinitionRule(onNoteDef), {
    alt: ['paragraph', 'reference', 'blockquote', 'list'],
  });
  md.inline.ruler.before('link', 'fwmd_note_ref', referenceRule);
}

type SafeUrlFn = (url: string, kind: 'href' | 'src') => string | null;

let noteValidator: MarkdownIt | undefined;
let noteBodyInline: MarkdownIt | undefined;
let activeNoteDefCheck: ((tokens: readonly Token[], addedRefs: readonly string[], md: MarkdownIt, env: unknown) => void) | null = null;

function getNoteValidator(): MarkdownIt {
  if (!noteValidator) {
    noteValidator = new MarkdownIt({ html: true, linkify: false }).use(fwmdSyntax);
    // Let markdown-it parse every link/image/refdef so we inspect entity-decoded URLs with `safeUrl`
    // rather than letting markdown-it drop `javascript:` links back to raw text that Pandoc would execute.
    noteValidator.validateLink = () => true;
    keepNotes(noteValidator, (tokens, addedRefs, md, env) => activeNoteDefCheck?.(tokens, addedRefs, md, env));

    // Runs only `inline` + `fwmd_attrs` on a note definition's block tokens so `{onclick=...}` etc.
    // are attached and inspected with public markdown-it APIs.
    noteBodyInline = new MarkdownIt({ html: true, linkify: false }).use(fwmdSyntax);
    noteBodyInline.validateLink = () => true;
    noteBodyInline.core.ruler.disable([
      'fwmd_front_matter',
      'normalize',
      'block',
      'fwmd_headings',
      'linkify',
      'replacements',
      'smartquotes',
      'text_join',
    ]);
  }
  return noteValidator;
}

/**
 * Validates a `[^label]: ...` footnote definition pasted from another window (untrusted HTML).
 *
 * Accepted only when:
 * - `raw` starts at column 0 with a valid `[^label]:` header (no control chars or `<>` in the label)
 *   and parses as exactly one `fwmd_note_def` block with no trailing blocks or link reference definitions.
 * - Inside the footnote body (and any nested footnote definitions), there is no raw HTML, no link
 *   reference definitions (`[label]: ...`), no unsafe fenced code info lines (such as `{=html}`),
 *   no Pandoc raw inlines (`` `...`{=html} ``), no unsafe element attributes (`on*`, `style`, etc.),
 *   and every link `href` / image `src` passes `safeUrl` (including after `normalizeLinkText`).
 */
export function isSafePastedNoteDef(raw: string, safeUrl: SafeUrlFn): boolean {
  if (!raw || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(raw)) return false;
  const close = labelEnd(raw, 0, raw.length);
  if (close < 0 || raw[close + 1] !== ':') return false;
  const label = raw.slice(2, close);
  if (!label.trim() || /[<>]/.test(label) || label.includes('\ufffc')) return false;

  const isUrlOk = (url: string, md: MarkdownIt, kind: 'href' | 'src') => {
    const candidates = [url, md.normalizeLinkText(url)];
    for (const candidate of candidates) {
      // Decode all HTML5 numeric/named entities (e.g. `&#x01;`, `&#1;`, `&Tab;`) before checking:
      // markdown-it leaves most C0/DEL numeric entities literal, while Pandoc decodes them.
      const decoded = decodeHTML(candidate);
      if (!safeUrl(candidate, kind) || !safeUrl(decoded, kind)) return false;
    }
    return true;
  };

  const hasUnsafeAttrs = (token: Token, allow: readonly string[] = []) => {
    if (!token.attrs) return false;
    for (const [name] of token.attrs) {
      if (allow.includes(name.toLowerCase())) continue;
      if (UNSAFE_NOTE_ATTR_RE.test(name) || name.startsWith('=')) return true;
    }
    return false;
  };

  let safe = true;
  const checkInlineTokens = (children: readonly Token[], md: MarkdownIt, env: unknown) => {
    for (let i = 0; i < children.length && safe; i++) {
      const child = children[i];
      if (child.type === 'html_inline') {
        safe = false;
      } else if (child.type === 'code_inline' && children[i + 1]?.type === 'text' && children[i + 1].content.startsWith('{=')) {
        safe = false;
      } else if (child.type === 'link_open') {
        const href = child.attrGet('href') ?? '';
        if (!isUrlOk(href, md, 'href') || hasUnsafeAttrs(child, ['href'])) safe = false;
      } else if (child.type === 'image') {
        const src = child.attrGet('src') ?? '';
        if (!isUrlOk(src, md, 'src') || hasUnsafeAttrs(child, ['src'])) safe = false;
      } else if (child.type === 'fwmd_note_ref') {
        if (/[<>]/.test(child.content)) safe = false;
      } else if (hasUnsafeAttrs(child)) {
        safe = false;
      }
      if (safe && child.children) {
        if (child.type === 'image' && child.content) {
          // `fwmd_attrs` only walks top-level inline tokens, not `image.children`, so run `inline` + `fwmd_attrs`
          // on the alt source instead of recursing twice (avoids exponential work on nested images).
          const nestedState = new md.core.State('', md, env);
          const nested = new nestedState.Token('inline', '', 0);
          nested.content = child.content;
          nested.children = [];
          nestedState.tokens = [nested];
          md.core.process(nestedState);
          if (nested.children) checkInlineTokens(nested.children, md, env);
        } else {
          checkInlineTokens(child.children, md, env);
        }
      }
    }
  };

  activeNoteDefCheck = (tokens, addedRefs, _md, env) => {
    if (!safe) return;
    // Reject any link reference definitions (`[label]: ...`) inside a cross-window footnote body.
    if (addedRefs.some((k) => !k.startsWith('\n^'))) {
      safe = false;
      return;
    }
    const inlineMd = noteBodyInline!;
    const inlineState = new inlineMd.core.State('', inlineMd, env);
    inlineState.tokens = tokens.slice();
    inlineMd.core.process(inlineState);
    for (const tok of inlineState.tokens) {
      if (!safe) return;
      if (tok.type === 'html_block' || tok.type === 'html_inline' || tok.type === 'fwmd_refdef') {
        safe = false;
        return;
      }
      if (tok.type === 'fence' && !SAFE_FENCE_INFO_RE.test(tok.info)) {
        safe = false;
        return;
      }
      if (tok.type === 'fwmd_attr_line') {
        const pairs = (tok.meta as { pairs?: [string, string][] } | null)?.pairs ?? [];
        if (pairs.some(([name]) => UNSAFE_NOTE_ATTR_RE.test(name) || name.startsWith('='))) {
          safe = false;
          return;
        }
      }
      if (hasUnsafeAttrs(tok)) {
        safe = false;
        return;
      }
      if (tok.type === 'inline' && tok.children) {
        checkInlineTokens(tok.children, inlineMd, env);
      }
    }
  };

  try {
    const md = getNoteValidator();
    const env: { references?: Record<string, unknown> } = {};
    const tokens = md.parse(raw, env);
    if (!safe) return false;
    if (tokens.length !== 1 || tokens[0].type !== 'fwmd_note_def') return false;
    if (tokens[0].content !== raw.trimEnd()) return false;
    if (Object.keys(env.references ?? {}).some((k) => !k.startsWith('\n^'))) return false;
    return true;
  } finally {
    activeNoteDefCheck = null;
  }
}
