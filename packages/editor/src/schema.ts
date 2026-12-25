import { Schema, type Mark, type MarkSpec, type NodeSpec } from 'prosemirror-model';
import { tableNodes } from 'prosemirror-tables';
import {
  type AttrPair,
  blockAttrSpec,
  elementAttrSpec,
  elementDomAttrs,
  isOwn,
  OWN,
  OWN_ATTR,
  readElementDomAttrs,
} from './attrs.js';
import { CUSTOM_BLOCK_HTML_POLICY, sanitizeFwmdLinkHref, sanitizeUrl } from './html-sanitize.js';
import { isSafePastedNoteDef, isSafePastedNoteRef } from './notes.js';

type DomAttrReader = { getAttribute?: (name: string) => string | null };

function parseClassesAttr(el: DomAttrReader): string[] {
  const raw = el.getAttribute?.('class') ?? '';
  return raw ? raw.split(/\s+/).filter(Boolean) : [];
}

function parseWsDomAttrs(dom: unknown) {
  const el = dom as DomAttrReader;
  const stored = readElementDomAttrs(dom);
  if (stored) {
    const via = stored.lang ? null : (stored.classes.find((c) => c === 'v' || c === 'a') ?? null);
    return { ...stored, via, classes: stored.classes.filter((c) => c !== via) };
  }
  const lang = el.getAttribute?.('lang')?.trim() || null;
  const rawDir = el.getAttribute?.('dir')?.trim().toLowerCase() || null;
  const dir = rawDir === 'ltr' || rawDir === 'rtl' || rawDir === 'auto' ? rawDir : null;
  const id = el.getAttribute?.('id')?.trim() || null;
  const rawClasses = parseClassesAttr(el);
  const dataVia = el.getAttribute?.('data-via')?.trim().toLowerCase() || null;
  const roleAttr = el.getAttribute?.('role')?.trim().toLowerCase() || null;

  let via: 'v' | 'a' | null =
    dataVia === 'v' || dataVia === 'a'
      ? dataVia
      : roleAttr === 'v' || roleAttr === 'a'
        ? roleAttr
        : null;

  if (!via && !lang) {
    const hasV = rawClasses.includes('fwmd-v') || rawClasses.includes('v');
    const hasA = rawClasses.includes('fwmd-a') || rawClasses.includes('a');
    if (hasV && !hasA) via = 'v';
    else if (hasA && !hasV) via = 'a';
  }

  const classes = rawClasses.filter(
    (c) => c !== 'fwmd-v' && c !== 'fwmd-a' && !(via && c === via),
  );

  if (!lang && !via && !dir && !id && classes.length === 0) {
    return false;
  }
  return { lang, via, dir, id, classes };
}

/** A parse rule that restores the FWMD attributes `elementDomAttrs` wrote. */
function withStored(tag: string, extra: Record<string, unknown> = {}) {
  return { tag, getAttrs: (dom: unknown) => ({ ...extra, ...readElementDomAttrs(dom) }) };
}

/** `['tag', attrs, 0]`, or `['tag', 0]` when there is nothing to say. */
function contentDom(tag: string, attrs: Record<string, unknown>) {
  const out = elementDomAttrs(attrs);
  return Object.keys(out).length > 0 ? ([tag, out, 0] as const) : ([tag, 0] as const);
}

/** One table cell attribute, kept through the clipboard by the cell's `data-fwmd-attrs`. */
function cellAttr(name: 'id' | 'classes' | 'lang' | 'dir' | 'extraAttrs') {
  return {
    default: name === 'classes' || name === 'extraAttrs' ? [] : null,
    getFromDOM(dom: unknown) {
      return readElementDomAttrs(dom)?.[name] ?? (name === 'classes' || name === 'extraAttrs' ? [] : null);
    },
    setDOMAttr(value: unknown, attrs: Record<string, unknown>) {
      const stored = attrs['data-fwmd-attrs'] ? JSON.parse(String(attrs['data-fwmd-attrs'])) : {};
      const out = elementDomAttrs({ ...stored, [name]: value });
      const style = [attrs.style, out.style].filter(Boolean).join('; ');
      Object.assign(attrs, out, style ? { style } : {});
    },
  };
}

/** `guid` travels among the stored extra attributes; links and images keep it in its own attribute. */
function storedWithGuid(dom: unknown) {
  const stored = readElementDomAttrs(dom);
  if (!stored) return {};
  const guid = stored.extraAttrs.find(([k]) => k === 'guid')?.[1] ?? null;
  return { ...stored, guid, extraAttrs: stored.extraAttrs.filter(([k]) => k !== 'guid') };
}

/*
 * The clipboard is HTML, which any web page can imitate. What would go into the file as markup, not as text
 * (raw HTML, front matter, an info line such as `{=html}`, any link target), is taken back only from HTML that
 * carries this window's own mark (`OWN_ATTR`/`OWN`/`isOwn` in attrs.ts). Elsewhere it arrives as the text it shows.
 */
/**
 * A link or picture address from elsewhere, such as another editor window. A FieldWorks address opens
 * FieldWorks and is part of this format; the rest are filtered as in any HTML.
 */
const pastedUrl = (url: string, kind: 'href' | 'src') =>
  kind === 'href'
    ? sanitizeFwmdLinkHref(url)
    : /^silfw:[^\u0000-\u001f\u007f]*$/i.test(url.trim())
      ? url.trim()
      : sanitizeUrl(url, kind, CUSTOM_BLOCK_HTML_POLICY);

/** A code or gloss block's fence and info line; from elsewhere only ones that cannot mean markup. */
function fenceAttrs(dom: unknown) {
  const el = dom as DomAttrReader;
  const fence = el.getAttribute?.('data-fence') ?? null;
  const info = el.getAttribute?.('data-info') ?? '';
  return {
    ...(fence !== null && /^(|`{3,}|~{3,})$/.test(fence) ? { fence } : {}),
    ...(isOwn(dom) || /^[\w.+#-]*( [\w.+#-]+)*$/.test(info) ? { info } : {}),
  };
}

function fenceDom(out: Record<string, string>, attrs: Record<string, unknown>) {
  out['data-fence'] = String(attrs.fence ?? '');
  if (attrs.info) out['data-info'] = String(attrs.info);
  else delete out['data-info'];
  out[OWN_ATTR] = OWN;
  return out;
}

/*
 * Google Docs and Word say bold, italic and struck in `style`, and Docs wraps all it copies in a `<b>` of normal
 * weight. These are the rules of `prosemirror-schema-basic`, and one for strikethrough.
 */
const styleRule = (style: string, value: RegExp) => ({ style, getAttrs: (v: string) => value.test(v) && null });
const unmark = (style: string, name: string) => ({ style, clearMark: (mark: Mark) => mark.type.name === name });

const BOLD = /^(bold(er)?|[5-9]\d{2,})$/;

/**
 * Headings and header cells are bold as they are, and a browser copies that as `font-weight`. Removed before the
 * parser reads the styles, so that it is not also read as strong.
 */
function withoutBoldStyle<R extends { getAttrs?: (dom: HTMLElement) => any }>(rule: R): R {
  const getAttrs = (dom: HTMLElement) => {
    for (const el of [dom, ...dom.querySelectorAll<HTMLElement>('[style]')]) {
      if (BOLD.test(el.style.fontWeight)) el.style.fontWeight = '';
    }
    return rule.getAttrs?.(dom) ?? null;
  };
  return { ...rule, getAttrs };
}

const textOf = (dom: unknown) => (dom as { textContent: string | null }).textContent ?? '';

type DomNodeLike = {
  nodeType?: number;
  tagName?: string;
  attributes?: ArrayLike<{ name: string }>;
  childNodes?: ArrayLike<DomNodeLike>;
};

/** Cross-window `pre.fwmd-note-def` may hold only text or plain `<code>` text nodes (no injected elements). */
function isPlainNoteDefDom(dom: unknown): boolean {
  const children = (dom as DomNodeLike).childNodes;
  if (!children) return false;
  let codeCount = 0;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child.nodeType === 3) continue;
    if (child.nodeType !== 1 || child.tagName?.toLowerCase() !== 'code' || ++codeCount > 1) return false;
    if (child.attributes) {
      for (let j = 0; j < child.attributes.length; j++) {
        if (/^(?:on\w+|style)$/i.test(child.attributes[j].name)) return false;
      }
    }
    const inner = child.childNodes;
    if (inner) {
      for (let j = 0; j < inner.length; j++) {
        if (inner[j].nodeType !== 3) return false;
      }
    }
  }
  return true;
}

/** Lines of only `{...}`, and a `{...}` after a space. Anything else is not one, whatever its class says. */
const ATTR_LINES = /^[ \t]*\{.*\}[ \t]*(\n[ \t]*\{.*\}[ \t]*)*$/;
const ATTR_SPACE = /^[ \t]*\n?[ \t]*\{.*\}[ \t]*$/;

const tables = tableNodes({
  tableGroup: 'block',
  cellContent: 'block+',
  cellAttributes: {
    id: cellAttr('id'),
    classes: cellAttr('classes'),
    lang: cellAttr('lang'),
    dir: cellAttr('dir'),
    extraAttrs: cellAttr('extraAttrs'),
    align: {
      default: null,
      getFromDOM(dom) {
        const el = dom as { style?: { textAlign?: string }; getAttribute?: (name: string) => string | null };
        const align = el.style?.textAlign || el.getAttribute?.('align');
        return align === 'left' || align === 'center' || align === 'right' ? align : null;
      },
      setDOMAttr(value, attrs) {
        if (value === 'left' || value === 'center' || value === 'right') {
          attrs.style = attrs.style ? `${attrs.style}; text-align: ${value}` : `text-align: ${value}`;
        }
      },
    },
  },
});

const tableSpec: NodeSpec = {
  ...tables.table,
  attrs: blockAttrSpec(),
  parseDOM: [withStored('table')],
  toDOM(node) {
    return ['table', elementDomAttrs(node.attrs), ['tbody', 0]];
  },
};

const nodes: Record<string, NodeSpec> = {
  doc: {
    content: 'front_matter? block+',
  },

  front_matter: {
    atom: true,
    code: true,
    selectable: false,
    attrs: {
      raw: { default: '' },
    },
    parseDOM: [
      { tag: 'div[data-fwmd-front-matter]', getAttrs: (dom) => (isOwn(dom) ? { raw: textOf(dom) } : false) },
    ],
    toDOM(node) {
      const domAttrs = { class: 'fwmd-front-matter', 'data-fwmd-front-matter': 'true', [OWN_ATTR]: OWN };
      return ['div', domAttrs, ['pre', String(node.attrs.raw || '')]];
    },
  },

  paragraph: {
    content: 'inline*',
    group: 'block',
    attrs: blockAttrSpec(),
    parseDOM: [withStored('p')],
    toDOM(node) {
      return contentDom('p', node.attrs);
    },
  },

  heading: {
    content: 'inline*',
    group: 'block',
    defining: true,
    attrs: {
      level: { default: 1 },
      ...blockAttrSpec(),
    },
    parseDOM: [1, 2, 3, 4, 5, 6].map((level) => withoutBoldStyle(withStored(`h${level}`, { level }))),
    toDOM(node) {
      const level = Math.max(1, Math.min(6, Number(node.attrs.level) || 1));
      return contentDom(`h${level}`, node.attrs);
    },
  },

  blockquote: {
    content: 'block+',
    group: 'block',
    defining: true,
    attrs: blockAttrSpec(),
    parseDOM: [withStored('blockquote')],
    toDOM(node) {
      return contentDom('blockquote', node.attrs);
    },
  },

  horizontal_rule: {
    group: 'block',
    attrs: blockAttrSpec(),
    parseDOM: [withStored('hr')],
    toDOM(node) {
      return ['hr', elementDomAttrs(node.attrs)];
    },
  },

  ordered_list: {
    content: 'list_item+',
    group: 'block',
    attrs: {
      order: { default: 1 },
      tight: { default: true },
      ...blockAttrSpec(),
    },
    parseDOM: [
      {
        tag: 'ol',
        getAttrs(dom) {
          const el = dom as { getAttribute?: (name: string) => string | null };
          const start = el.getAttribute?.('start');
          return { order: start ? +start : 1, ...readElementDomAttrs(dom) };
        },
      },
    ],
    toDOM(node) {
      const domAttrs = elementDomAttrs(node.attrs);
      if (node.attrs.order !== 1) domAttrs.start = String(node.attrs.order);
      return ['ol', domAttrs, 0];
    },
  },

  bullet_list: {
    content: 'list_item+',
    group: 'block',
    attrs: {
      tight: { default: true },
      bullet: { default: '-' },
      ...blockAttrSpec(),
    },
    parseDOM: [withStored('ul')],
    toDOM(node) {
      return contentDom('ul', node.attrs);
    },
  },

  list_item: {
    content: 'block+',
    defining: true,
    attrs: blockAttrSpec(),
    parseDOM: [withStored('li')],
    toDOM(node) {
      return contentDom('li', node.attrs);
    },
  },

  ...tables,
  table: tableSpec,
  // `extra` is the source of the cells a row has beyond the header's: no reader shows them, and they stay in the file.
  table_row: { ...tables.table_row, attrs: { extra: { default: '' } } },
  table_header: { ...tables.table_header, parseDOM: tables.table_header.parseDOM!.map(withoutBoldStyle) },

  fenced_div: {
    content: 'block+',
    group: 'block',
    defining: true,
    attrs: {
      id: { default: null },
      classes: { default: [] as string[] },
      lang: { default: null },
      via: { default: null },
      dir: { default: null },
      extraAttrs: { default: [] as AttrPair[] },
      lineAbove: { default: false },
      fence: { default: ':::' },
    },
    parseDOM: [
      {
        tag: 'div[data-fwmd-div]',
        getAttrs(dom) {
          const stored = readElementDomAttrs(dom);
          if (!stored) return {};
          const via = stored.lang ? null : (stored.classes.find((c) => c === 'v' || c === 'a') ?? null);
          return { ...stored, via, classes: stored.classes.filter((c) => c !== via) };
        },
      },
    ],
    toDOM(node) {
      const domAttrs = elementDomAttrs(node.attrs, 'fwmd-div');
      domAttrs['data-fwmd-div'] = 'true';
      return ['div', domAttrs, 0];
    },
  },

  gloss_block: {
    group: 'block',
    atom: true,
    attrs: {
      ...blockAttrSpec(),
      classes: { default: ['gloss'] as string[] },
      info: { default: '' },
      fence: { default: '```' },
      raw: { default: '' },
    },
    parseDOM: [
      {
        tag: 'pre.fwmd-gloss',
        getAttrs: (dom) => ({ ...readElementDomAttrs(dom), ...fenceAttrs(dom), raw: textOf(dom) }),
      },
      // The aligned table that is copied (clipboard.ts) holds its source; above the rule for any table.
      {
        tag: 'table[data-fwmd-gloss-raw]',
        priority: 60,
        getAttrs: (dom) => ({
          ...readElementDomAttrs(dom),
          ...fenceAttrs(dom),
          raw: (dom as DomAttrReader).getAttribute!('data-fwmd-gloss-raw') ?? '',
        }),
      },
    ],
    toDOM(node) {
      const domAttrs = fenceDom(elementDomAttrs(node.attrs, 'fwmd-gloss'), node.attrs);
      return ['pre', domAttrs, ['code', String(node.attrs.raw || '')]];
    },
  },

  code_block: {
    content: 'text*',
    marks: '',
    group: 'block',
    code: true,
    defining: true,
    attrs: {
      info: { default: '' },
      fence: { default: '```' },
      ...blockAttrSpec(),
    },
    parseDOM: [
      {
        tag: 'pre',
        preserveWhitespace: 'full',
        getAttrs: (dom) => ({ ...readElementDomAttrs(dom), ...fenceAttrs(dom) }),
      },
    ],
    toDOM(node) {
      const domAttrs = fenceDom(elementDomAttrs(node.attrs), node.attrs);
      return ['pre', domAttrs, ['code', 0]];
    },
  },

  raw_html_block: {
    group: 'block',
    atom: true,
    attrs: {
      raw: { default: '' },
    },
    // Above the code block's `pre` rule, which takes it when it is not this window's own.
    parseDOM: [
      { tag: 'pre.fwmd-raw-html', priority: 60, getAttrs: (dom) => (isOwn(dom) ? { raw: textOf(dom) } : false) },
    ],
    toDOM(node) {
      return ['pre', { class: 'fwmd-raw-html', [OWN_ATTR]: OWN }, String(node.attrs.raw || '')];
    },
  },

  /**
   * A footnote definition as its source, `[^a]: ...`, edited as such. It is isolating, so that Backspace or
   * Delete beside it cannot merge it into a paragraph, where it would be escaped.
   */
  note_def: {
    content: 'text*',
    marks: '',
    group: 'block',
    code: true,
    defining: true,
    isolating: true,
    // Above the code block's `pre` rule, which takes it when it is not this window's own
    // or fails cross-window footnote validation.
    parseDOM: [
      {
        tag: 'pre.fwmd-note-def',
        priority: 60,
        preserveWhitespace: 'full',
        getAttrs: (dom) => {
          if (isOwn(dom)) return null;
          return isPlainNoteDefDom(dom) && isSafePastedNoteDef(textOf(dom), pastedUrl) ? null : false;
        },
      },
    ],
    toDOM() {
      return ['pre', { class: 'fwmd-note-def', [OWN_ATTR]: OWN }, ['code', 0]];
    },
  },

  /** A line of only `{...}` that marks no block (lost or trailing). It is kept as written. */
  attr_line: {
    group: 'block',
    atom: true,
    attrs: {
      raw: { default: '' },
      /** A link or footnote definition takes what the line says, so it marks no block. */
      lost: { default: false },
    },
    parseDOM: [
      { tag: 'pre.fwmd-attr-line', priority: 60, getAttrs: (dom) => (ATTR_LINES.test(textOf(dom)) ? { raw: textOf(dom) } : false) },
    ],
    toDOM(node) {
      return ['pre', { class: 'fwmd-attr-line' }, String(node.attrs.raw || '')];
    },
  },

  /**
   * A `{...}` that marks nothing but the space before it, as at the end of `Bonjour {lang=fr}`, or nothing at all, at
   * the start of a block's text. It is kept as written, space included, and is not edited.
   */
  attr_space: {
    group: 'inline',
    inline: true,
    atom: true,
    // What is copied as plain text, and what textContent holds.
    leafText: (node) => String(node.attrs.raw),
    attrs: {
      raw: { default: '' },
    },
    parseDOM: [
      {
        tag: 'span.fwmd-attr-space',
        priority: 60,
        getAttrs(dom) {
          const raw = (dom as HTMLElement).getAttribute('data-raw') ?? '';
          return ATTR_SPACE.test(raw) ? { raw } : false;
        },
      },
    ],
    toDOM(node) {
      const raw = String(node.attrs.raw || '');
      return ['span', { class: 'fwmd-attr-space', contenteditable: 'false', 'data-raw': raw }, raw.replace(/\s+/, ' ')];
    },
  },

  raw_html_inline: {
    group: 'inline',
    inline: true,
    atom: true,
    // What is copied as plain text, and what textContent holds.
    leafText: (node) => String(node.attrs.raw),
    attrs: {
      raw: { default: '' },
    },
    parseDOM: [
      { tag: 'span.fwmd-raw-html-inline', getAttrs: (dom) => (isOwn(dom) ? { raw: textOf(dom) } : false) },
    ],
    toDOM(node) {
      return ['span', { class: 'fwmd-raw-html-inline', [OWN_ATTR]: OWN }, String(node.attrs.raw || '')];
    },
  },

  /** A footnote reference, such as `[^a]`, kept as written. */
  note_ref: {
    group: 'inline',
    inline: true,
    atom: true,
    // What is copied as plain text, and what textContent holds.
    leafText: (node) => String(node.attrs.raw),
    attrs: {
      raw: { default: '' },
    },
    parseDOM: [
      {
        tag: 'span.fwmd-note-ref',
        getAttrs: (dom) => {
          const raw = textOf(dom);
          if (isOwn(dom)) return { raw };
          const hasChildren = Boolean((dom as { children?: { length: number } }).children?.length);
          return !hasChildren && isSafePastedNoteRef(raw) ? { raw } : false;
        },
      },
    ],
    toDOM(node) {
      return ['span', { class: 'fwmd-note-ref', [OWN_ATTR]: OWN }, String(node.attrs.raw || '')];
    },
  },

  image: {
    group: 'inline',
    inline: true,
    atom: true,
    leafText: (node) => `![${String(node.attrs.alt ?? '')}](${String(node.attrs.src ?? '')})`,
    draggable: true,
    attrs: {
      src: { default: '' },
      alt: { default: '' },
      title: { default: null },
      id: { default: null },
      classes: { default: [] as string[] },
      guid: { default: null },
      ...elementAttrSpec(),
    },
    parseDOM: [
      {
        tag: 'img[src]',
        getAttrs(dom) {
          const el = dom as DomAttrReader;
          const src = el.getAttribute?.('src') ?? '';
          const safeSrc = isOwn(dom) ? src : pastedUrl(src, 'src');
          if (!safeSrc) return false;
          return {
            src: safeSrc,
            alt: el.getAttribute?.('alt') ?? '',
            title: el.getAttribute?.('title') || null,
            id: el.getAttribute?.('id') || null,
            classes: parseClassesAttr(el),
            guid: el.getAttribute?.('data-guid') || el.getAttribute?.('guid') || null,
            ...storedWithGuid(dom),
          };
        },
      },
    ],
    toDOM(node) {
      const domAttrs = elementDomAttrs(node.attrs);
      domAttrs['src'] = String(node.attrs.src || '');
      domAttrs['alt'] = String(node.attrs.alt || '');
      domAttrs[OWN_ATTR] = OWN;
      if (node.attrs.title) domAttrs['title'] = String(node.attrs.title);
      return ['img', domAttrs];
    },
  },

  hard_break: {
    group: 'inline',
    inline: true,
    selectable: false,
    parseDOM: [{ tag: 'br' }],
    toDOM() {
      return ['br'];
    },
  },

  text: {
    group: 'inline',
  },
};

const marks: Record<string, MarkSpec> = {
  ws: {
    excludes: '',
    inclusive: true,
    attrs: {
      lang: { default: null },
      via: { default: null },
      dir: { default: null },
      id: { default: null },
      classes: { default: [] as string[] },
      extraAttrs: { default: [] as AttrPair[] },
      nest: { default: 0 },
      /** Written as a `{...}` straight after its text, which text typed after it does not join. */
      stuck: { default: false },
    },
    parseDOM: [
      { tag: 'span[data-fwmd-ws]', getAttrs: parseWsDomAttrs },
      { tag: 'span[lang]', getAttrs: parseWsDomAttrs },
      { tag: 'span.fwmd-v', getAttrs: parseWsDomAttrs },
      { tag: 'span.fwmd-a', getAttrs: parseWsDomAttrs },
    ],
    toDOM(mark) {
      const domAttrs = elementDomAttrs(mark.attrs);
      domAttrs['data-fwmd-ws'] = 'true';
      return ['span', domAttrs, 0];
    },
  },

  link: {
    inclusive: false,
    attrs: {
      href: { default: '' },
      title: { default: null },
      id: { default: null },
      classes: { default: [] as string[] },
      guid: { default: null },
      ...elementAttrSpec(),
      nest: { default: 0 },
      run: { default: 0 },
    },
    parseDOM: [
      {
        tag: 'a[href]',
        getAttrs(dom) {
          const el = dom as DomAttrReader;
          const href = el.getAttribute?.('href') ?? '';
          const safeHref = isOwn(dom) ? href : pastedUrl(href, 'href');
          if (!safeHref) return false;
          const rawRun = isOwn(dom) ? el.getAttribute?.('data-fwmd-run') : null;
          const parsedRun = rawRun && /^\d+$/.test(rawRun) ? Number(rawRun) : 0;
          const run = Number.isSafeInteger(parsedRun) && parsedRun > 0 ? parsedRun : 0;
          return {
            href: safeHref,
            title: el.getAttribute?.('title') || null,
            id: el.getAttribute?.('id') || null,
            classes: parseClassesAttr(el),
            guid: el.getAttribute?.('data-guid') || el.getAttribute?.('guid') || null,
            ...storedWithGuid(dom),
            run,
          };
        },
      },
    ],
    toDOM(mark) {
      const domAttrs = elementDomAttrs(mark.attrs);
      domAttrs['href'] = String(mark.attrs.href || '');
      domAttrs[OWN_ATTR] = OWN;
      if (mark.attrs.title) domAttrs['title'] = String(mark.attrs.title);
      if (mark.attrs.run) domAttrs['data-fwmd-run'] = String(mark.attrs.run);
      return ['a', domAttrs, 0];
    },
  },

  em: {
    attrs: { ...elementAttrSpec(), nest: { default: 0 } },
    parseDOM: [
      withStored('em'),
      withStored('i'),
      { style: 'font-style=italic' },
      unmark('font-style=normal', 'em'),
    ],
    toDOM(mark) {
      return contentDom('em', mark.attrs);
    },
  },

  strong: {
    attrs: { ...elementAttrSpec(), nest: { default: 0 } },
    parseDOM: [
      withStored('strong'),
      {
        tag: 'b',
        getAttrs: (dom) => !/^(normal|lighter|[1-4]00)$/.test((dom as HTMLElement).style.fontWeight) && { ...readElementDomAttrs(dom) },
      },
      unmark('font-weight=400', 'strong'),
      unmark('font-weight=normal', 'strong'),
      styleRule('font-weight', BOLD),
    ],
    toDOM(mark) {
      return contentDom('strong', mark.attrs);
    },
  },

  strike: {
    attrs: { ...elementAttrSpec(), nest: { default: 0 } },
    parseDOM: [
      withStored('s'),
      withStored('del'),
      withStored('strike'),
      styleRule('text-decoration', /\bline-through\b/),
      styleRule('text-decoration-line', /\bline-through\b/),
    ],
    toDOM(mark) {
      return contentDom('s', mark.attrs);
    },
  },

  code: {
    code: true,
    // Code says a `^` or `~` as it is, without an escape.
    excludes: 'code literal',
    attrs: { ...elementAttrSpec(), nest: { default: 0 } },
    parseDOM: [withStored('code'), { tag: 'span.code' }], // Confluence's inline code
    toDOM(mark) {
      return contentDom('code', mark.attrs);
    },
  },

  /** A `^` or `~` that was written escaped, and is again when its block is written. */
  literal: {
    inclusive: false,
    parseDOM: [{ tag: 'span[data-fwmd-literal]' }],
    toDOM: () => ['span', { 'data-fwmd-literal': '' }, 0],
  },
};

export const fwmdSchema = new Schema({ nodes, marks });
