export interface HtmlSanitizePolicy {
  /** Tag names (lowercase) preserved in sanitized output. */
  allowedTags: ReadonlySet<string>;
  /** Tag names (lowercase) whose entire subtree is dropped. */
  dropTags: ReadonlySet<string>;
  /** Preserve `class` attribute on allowed elements. */
  allowClass?: boolean;
  /** Preserve sanitized inline `color`/`background-color` styles. */
  allowStyle?: boolean;
  /** Preserve `lang` and `dir` attributes on allowed elements. */
  allowLangAndDir?: boolean;
  /** Preserve `align`, `colspan`, `rowspan`, and `scope` on table elements. */
  allowTableAttrs?: boolean;
  /** Allow `<img>` elements with safe `src` and `alt` attributes. */
  allowImages?: boolean;
  /** Allow `data:image/(png|jpeg|jpg|gif|webp);base64,...` on `img[src]`. */
  allowDataImageSrc?: boolean;
  /** Allow relative URLs and `#fragment` targets without an explicit scheme. */
  allowRelativeUrls?: boolean;
  /** Allow `command:` URIs on `a[href]` (trusted host hover payloads only). */
  allowCommandLinks?: boolean;
  /** Add `target="_blank"` on non-command links (in addition to `rel="noopener noreferrer"`). */
  targetBlankLinks?: boolean;
  /** Callback invoked when a sanitized `command:` link is clicked. */
  onCommand?: (uri: string) => void;
}

const HOVER_ALLOWED_TAGS = new Set([
  'div',
  'span',
  'p',
  'br',
  'b',
  'strong',
  'i',
  'em',
  'u',
  's',
  'del',
  'code',
  'pre',
  'small',
  'sup',
  'sub',
  'ul',
  'ol',
  'li',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'hr',
  'a',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
]);

const CUSTOM_BLOCK_ALLOWED_TAGS = new Set([
  'a',
  'abbr',
  'b',
  'blockquote',
  'br',
  'caption',
  'code',
  'col',
  'colgroup',
  'dd',
  'del',
  'details',
  'div',
  'dl',
  'dt',
  'em',
  'figcaption',
  'figure',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'i',
  'img',
  'ins',
  'kbd',
  'li',
  'mark',
  'ol',
  'p',
  'pre',
  'q',
  's',
  'samp',
  'small',
  'span',
  'strong',
  'sub',
  'summary',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'u',
  'ul',
]);

const BASE_DROP_TAGS = [
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'svg',
  'math',
  'textarea',
  'input',
  'select',
  'button',
  'form',
  'meta',
  'link',
  'base',
  'template',
  'noscript',
];

const HOVER_DROP_TAGS = new Set([...BASE_DROP_TAGS, 'img']);
const CUSTOM_BLOCK_DROP_TAGS = new Set(BASE_DROP_TAGS);

/** Policy for VS Code hover HTML payloads (supports safe color vars and optional `command:` links). */
export const HOVER_HTML_POLICY: HtmlSanitizePolicy = {
  allowedTags: HOVER_ALLOWED_TAGS,
  dropTags: HOVER_DROP_TAGS,
  allowClass: false,
  allowStyle: true,
  allowLangAndDir: false,
  allowTableAttrs: true,
  allowImages: false,
  allowDataImageSrc: false,
  allowRelativeUrls: false,
  allowCommandLinks: false,
  targetBlankLinks: true,
};

/** Policy for host-rendered custom block HTML (supports images, classes, lang/dir, and relative/# links). */
export const CUSTOM_BLOCK_HTML_POLICY: HtmlSanitizePolicy = {
  allowedTags: CUSTOM_BLOCK_ALLOWED_TAGS,
  dropTags: CUSTOM_BLOCK_DROP_TAGS,
  allowClass: true,
  allowStyle: false,
  allowLangAndDir: true,
  allowTableAttrs: true,
  allowImages: true,
  allowDataImageSrc: true,
  allowRelativeUrls: true,
  allowCommandLinks: false,
  targetBlankLinks: false,
};

const TABLE_CELL_OR_GROUP_TAGS = new Set(['th', 'td', 'tr', 'table']);
const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const SAFE_COLOR_VALUE_RE =
  /^(?:var\(--(?:vscode|fwmd)-[a-zA-Z0-9-]+\)|#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|rgba?\(\s*\d{1,3}(?:\s*,\s*\d{1,3}){2}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)|hsla?\(\s*\d{1,3}(?:deg)?\s*,\s*\d{1,3}%\s*,\s*\d{1,3}%(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)|[a-zA-Z]{3,20})$/;

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F-\u009F]/;
const STRIP_FOR_SCHEME_RE = /[\u0000-\u001F\u007F-\u009F\s]+/g;
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[a-z0-9+/=]*$/i;
const HAS_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

/** Validates and normalizes a URL attribute against the given sanitization policy. */
export function sanitizeUrl(
  raw: string,
  attrName: 'href' | 'src',
  policy: HtmlSanitizePolicy,
): string | null {
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return null;
  const normalized = trimmed.replace(STRIP_FOR_SCHEME_RE, '').toLowerCase();
  if (!normalized) return null;

  if (normalized.startsWith('data:')) {
    if (attrName === 'src' && policy.allowDataImageSrc && SAFE_DATA_IMAGE_RE.test(normalized)) {
      return trimmed;
    }
    return null;
  }

  if (HAS_SCHEME_RE.test(normalized)) {
    const colonIdx = normalized.indexOf(':');
    const scheme = normalized.slice(0, colonIdx);
    if (scheme === 'https' || scheme === 'http') {
      return trimmed;
    }
    if (attrName === 'href' && scheme === 'mailto') {
      return trimmed;
    }
    if (attrName === 'href' && scheme === 'command' && policy.allowCommandLinks) {
      return trimmed;
    }
    return null;
  }

  const firstSep = normalized.search(/[:/?#]/);
  if (firstSep >= 0 && normalized[firstSep] === ':') {
    return null;
  }

  return policy.allowRelativeUrls ? trimmed : null;
}

function sanitizeStyle(raw: string): string | null {
  if (!raw || /[{}\\]|\/\*/.test(raw)) {
    return null;
  }
  const kept: string[] = [];
  for (const decl of raw.split(';')) {
    const trimmed = decl.trim();
    if (!trimmed) continue;
    const colon = trimmed.indexOf(':');
    if (colon <= 0) continue;
    const prop = trimmed.slice(0, colon).trim().toLowerCase();
    if (prop !== 'color' && prop !== 'background-color') continue;
    const val = trimmed.slice(colon + 1).trim();
    if (SAFE_COLOR_VALUE_RE.test(val)) {
      kept.push(`${prop}:${val}`);
    }
  }
  return kept.length > 0 ? kept.join(';') : null;
}

/** Applies a sanitized `href` and appropriate `rel`/`target`/click behavior to an `<a>` element. */
export function applySafeLinkAttributes(
  target: HTMLElement,
  rawHref: string,
  policy: HtmlSanitizePolicy,
): boolean {
  const safeHref = sanitizeUrl(rawHref, 'href', policy);
  if (!safeHref) return false;
  target.setAttribute('href', safeHref);
  if (safeHref.toLowerCase().startsWith('command:')) {
    target.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      policy.onCommand?.(safeHref);
    });
  } else {
    if (policy.targetBlankLinks && !safeHref.startsWith('#')) {
      target.setAttribute('target', '_blank');
    }
    target.setAttribute('rel', 'noopener noreferrer');
  }
  return true;
}

function applySafeAttributes(
  target: HTMLElement,
  tag: string,
  attrs: Iterable<[string, string]>,
  policy: HtmlSanitizePolicy,
): void {
  for (const [rawName, rawVal] of attrs) {
    const name = rawName.toLowerCase();
    if (name.startsWith('on')) continue;

    if (name === 'title') {
      target.setAttribute('title', rawVal);
      continue;
    }
    if (name === 'class' && policy.allowClass) {
      target.setAttribute('class', rawVal);
      continue;
    }
    if (name === 'style' && policy.allowStyle) {
      const safeStyle = sanitizeStyle(rawVal);
      if (safeStyle) {
        target.setAttribute('style', safeStyle);
      }
      continue;
    }
    if (policy.allowLangAndDir) {
      if (name === 'lang') {
        target.setAttribute('lang', rawVal);
        continue;
      }
      if (name === 'dir' && /^(?:ltr|rtl|auto)$/i.test(rawVal.trim())) {
        target.setAttribute('dir', rawVal.trim().toLowerCase());
        continue;
      }
    }
    if (policy.allowTableAttrs && TABLE_CELL_OR_GROUP_TAGS.has(tag)) {
      if (name === 'align' && /^(?:left|center|right|justify)$/i.test(rawVal.trim())) {
        target.setAttribute('align', rawVal.trim().toLowerCase());
        continue;
      }
      if ((name === 'colspan' || name === 'rowspan') && /^\d{1,3}$/.test(rawVal.trim())) {
        target.setAttribute(name, rawVal.trim());
        continue;
      }
      if (name === 'scope' && /^(?:row|col|rowgroup|colgroup)$/i.test(rawVal.trim())) {
        target.setAttribute('scope', rawVal.trim().toLowerCase());
        continue;
      }
    }
    if (tag === 'img' && policy.allowImages) {
      if (name === 'alt') {
        target.setAttribute('alt', rawVal);
        continue;
      }
      if (name === 'src') {
        const safeSrc = sanitizeUrl(rawVal, 'src', policy);
        if (safeSrc) target.setAttribute('src', safeSrc);
        continue;
      }
    }
    if (tag === 'a' && name === 'href') {
      applySafeLinkAttributes(target, rawVal, policy);
    }
  }
}

function sanitizeDomNode(
  source: Node,
  doc: Document,
  policy: HtmlSanitizePolicy,
): Node | null {
  if (source.nodeType === 3 /* TEXT_NODE */) {
    return doc.createTextNode(source.nodeValue ?? '');
  }
  if (source.nodeType !== 1 /* ELEMENT_NODE */) {
    return null;
  }
  const el = source as Element;
  const tag = el.tagName.toLowerCase();
  if (policy.dropTags.has(tag)) {
    return null;
  }
  if (!policy.allowedTags.has(tag)) {
    const frag = doc.createDocumentFragment();
    for (let child = el.firstChild; child; child = child.nextSibling) {
      const clean = sanitizeDomNode(child, doc, policy);
      if (clean) frag.appendChild(clean);
    }
    return frag;
  }

  const out = doc.createElement(tag);
  const attrPairs: [string, string][] = [];
  for (let i = 0; i < el.attributes.length; i++) {
    const a = el.attributes[i];
    attrPairs.push([a.name, a.value]);
  }
  applySafeAttributes(out, tag, attrPairs, policy);

  if (!VOID_TAGS.has(tag)) {
    for (let child = el.firstChild; child; child = child.nextSibling) {
      const clean = sanitizeDomNode(child, doc, policy);
      if (clean) out.appendChild(clean);
    }
  }
  return out;
}

/**
 * Sanitizes an HTML string into a `DocumentFragment`. Without `DOMParser` the HTML is shown as the text it is.
 */
export function sanitizeHtmlToFragment(
  doc: Document,
  html: string,
  policy: HtmlSanitizePolicy = HOVER_HTML_POLICY,
): DocumentFragment {
  const ParserCtor = doc.defaultView?.DOMParser ?? globalThis.DOMParser;
  const frag = doc.createDocumentFragment();
  if (typeof ParserCtor !== 'function') {
    frag.appendChild(doc.createTextNode(html));
    return frag;
  }
  const parsedDoc = new ParserCtor().parseFromString(html, 'text/html');
  for (let child = parsedDoc.body.firstChild; child; child = child.nextSibling) {
    const clean = sanitizeDomNode(child, doc, policy);
    if (clean) frag.appendChild(clean);
  }
  return frag;
}

/**
 * Clears `target` and appends sanitized HTML nodes produced under `policy`.
 */
export function renderSanitizedHtml(
  target: HTMLElement,
  html: string,
  policy: HtmlSanitizePolicy = HOVER_HTML_POLICY,
): void {
  const doc = target.ownerDocument;
  target.textContent = '';
  target.appendChild(sanitizeHtmlToFragment(doc, html, policy));
}
