import createDOMPurify, { type DOMPurify, type UponSanitizeAttributeHookEvent, type WindowLike } from 'dompurify';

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
  'div', 'span', 'p', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'del', 'code', 'pre',
  'small', 'sup', 'sub', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'hr', 'a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
]);

const CUSTOM_BLOCK_ALLOWED_TAGS = new Set([
  'a', 'abbr', 'b', 'blockquote', 'br', 'caption', 'code', 'col', 'colgroup', 'dd', 'del',
  'details', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'h1', 'h2', 'h3', 'h4', 'h5',
  'h6', 'hr', 'i', 'img', 'ins', 'kbd', 'li', 'mark', 'ol', 'p', 'pre', 'q', 's', 'samp',
  'small', 'span', 'strong', 'sub', 'summary', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th',
  'thead', 'tr', 'u', 'ul',
]);

const BASE_DROP_TAGS = [
  'script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'textarea', 'input',
  'select', 'button', 'form', 'meta', 'link', 'base', 'template', 'noscript',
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
const SAFE_COLOR_VALUE_RE =
  /^(?:var\(--(?:vscode|fwmd)-[a-zA-Z0-9-]+\)|#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|rgba?\(\s*\d{1,3}(?:\s*,\s*\d{1,3}){2}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)|hsla?\(\s*\d{1,3}(?:deg)?\s*,\s*\d{1,3}%\s*,\s*\d{1,3}%(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)|[a-zA-Z]{3,20})$/;

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F-\u009F]/;
const STRIP_FOR_SCHEME_RE = /[\u0000-\u001F\u007F-\u009F\s]+/g;
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[a-z0-9+/=]*$/i;
const HAS_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
const SILFW_URL_RE = /^silfw:[^\u0000-\u001f\u007f]*$/i;

const ABSOLUTE_URI_RE = /^(?:https?|mailto):/i;
const ABSOLUTE_COMMAND_URI_RE = /^(?:https?|mailto|command):/i;
const RELATIVE_URI_RE = /^(?:(?:https?|mailto):|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i;
const RELATIVE_COMMAND_URI_RE = /^(?:(?:https?|mailto|command):|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i;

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
    return attrName === 'src' && policy.allowDataImageSrc && SAFE_DATA_IMAGE_RE.test(normalized)
      ? trimmed
      : null;
  }

  if (HAS_SCHEME_RE.test(normalized)) {
    const scheme = normalized.slice(0, normalized.indexOf(':'));
    if (scheme === 'https' || scheme === 'http') return trimmed;
    if (attrName === 'href' && scheme === 'mailto') return trimmed;
    if (attrName === 'href' && scheme === 'command' && policy.allowCommandLinks) return trimmed;
    return null;
  }

  const firstSep = normalized.search(/[:/?#]/);
  if (firstSep >= 0 && normalized[firstSep] === ':') return null;
  return policy.allowRelativeUrls ? trimmed : null;
}

/**
 * Validates an FWMD link destination, permitting `silfw:` FieldWorks links (without control
 * characters) alongside `CUSTOM_BLOCK_HTML_POLICY` URLs while blocking unsafe schemes.
 */
export function sanitizeFwmdLinkHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (SILFW_URL_RE.test(trimmed)) return trimmed;
  return sanitizeUrl(trimmed, 'href', CUSTOM_BLOCK_HTML_POLICY);
}

function sanitizeStyle(raw: string): string | null {
  if (!raw || /[{}\\]|\/\*/.test(raw)) return null;
  const kept: string[] = [];
  for (const decl of raw.split(';')) {
    const trimmed = decl.trim();
    if (!trimmed) continue;
    const colon = trimmed.indexOf(':');
    if (colon <= 0) continue;
    const prop = trimmed.slice(0, colon).trim().toLowerCase();
    if (prop !== 'color' && prop !== 'background-color') continue;
    const val = trimmed.slice(colon + 1).trim();
    if (SAFE_COLOR_VALUE_RE.test(val)) kept.push(`${prop}:${val}`);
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

function filterAttribute(
  tag: string,
  event: UponSanitizeAttributeHookEvent,
  policy: HtmlSanitizePolicy,
): void {
  const name = event.attrName.toLowerCase();
  const val = event.attrValue;
  if (name === 'title') return;
  if (name === 'class' && policy.allowClass) return;
  if (name === 'style' && policy.allowStyle) {
    const safeStyle = sanitizeStyle(val);
    if (safeStyle) event.attrValue = safeStyle;
    else event.keepAttr = false;
    return;
  }
  if (policy.allowLangAndDir) {
    if (name === 'lang') return;
    if (name === 'dir' && /^(?:ltr|rtl|auto)$/i.test(val.trim())) {
      event.attrValue = val.trim().toLowerCase();
      return;
    }
  }
  if (policy.allowTableAttrs && TABLE_CELL_OR_GROUP_TAGS.has(tag)) {
    const trimmed = val.trim();
    if (name === 'align' && /^(?:left|center|right|justify)$/i.test(trimmed)) {
      event.attrValue = trimmed.toLowerCase();
      return;
    }
    if ((name === 'colspan' || name === 'rowspan') && /^\d{1,3}$/.test(trimmed)) {
      event.attrValue = trimmed;
      return;
    }
    if (name === 'scope' && /^(?:row|col|rowgroup|colgroup)$/i.test(trimmed)) {
      event.attrValue = trimmed.toLowerCase();
      return;
    }
  }
  if (tag === 'img' && policy.allowImages) {
    if (name === 'alt') return;
    if (name === 'src') {
      const safeSrc = sanitizeUrl(val, 'src', policy);
      if (safeSrc) event.attrValue = safeSrc;
      else event.keepAttr = false;
      return;
    }
  }
  if (tag === 'a' && name === 'href') {
    const safeHref = sanitizeUrl(val, 'href', policy);
    if (safeHref) event.attrValue = safeHref;
    else event.keepAttr = false;
    return;
  }
  event.keepAttr = false;
}

interface PurifyEntry {
  purify: DOMPurify;
  policy: HtmlSanitizePolicy | null;
}

const purifyByWindow = new WeakMap<Window, PurifyEntry>();

function getPurify(win: Window): PurifyEntry {
  let entry = purifyByWindow.get(win);
  if (!entry) {
    const purify = createDOMPurify(win as unknown as WindowLike);
    const created: PurifyEntry = { purify, policy: null };
    purify.addHook('uponSanitizeAttribute', (node, event) => {
      const policy = created.policy;
      if (!policy) {
        event.keepAttr = false;
        return;
      }
      filterAttribute(node.tagName.toLowerCase(), event, policy);
    });
    entry = created;
    purifyByWindow.set(win, entry);
  }
  return entry;
}

const SAFE_NON_URI_ATTRS = ['title', 'class', 'style', 'lang', 'dir', 'align', 'colspan', 'rowspan', 'scope', 'alt'];

function allowedAttrsFor(policy: HtmlSanitizePolicy): string[] {
  const attrs = ['title', 'href'];
  if (policy.allowClass) attrs.push('class');
  if (policy.allowStyle) attrs.push('style');
  if (policy.allowLangAndDir) attrs.push('lang', 'dir');
  if (policy.allowTableAttrs) attrs.push('align', 'colspan', 'rowspan', 'scope');
  if (policy.allowImages) attrs.push('src', 'alt');
  return attrs;
}

function allowedUriRegexFor(policy: HtmlSanitizePolicy): RegExp {
  if (policy.allowRelativeUrls) {
    return policy.allowCommandLinks ? RELATIVE_COMMAND_URI_RE : RELATIVE_URI_RE;
  }
  return policy.allowCommandLinks ? ABSOLUTE_COMMAND_URI_RE : ABSOLUTE_URI_RE;
}

/**
 * Sanitizes an HTML string into a `DocumentFragment`. Without `DOMParser` the HTML is shown as the text it is.
 */
export function sanitizeHtmlToFragment(
  doc: Document,
  html: string,
  policy: HtmlSanitizePolicy = HOVER_HTML_POLICY,
): DocumentFragment {
  const win = doc.defaultView;
  const ParserCtor = win?.DOMParser ?? globalThis.DOMParser;
  if (!win || typeof ParserCtor !== 'function') {
    const frag = doc.createDocumentFragment();
    frag.appendChild(doc.createTextNode(html));
    return frag;
  }
  const entry = getPurify(win);
  const prevPolicy = entry.policy;
  entry.policy = policy;
  let frag: DocumentFragment | null;
  try {
    frag = entry.purify.sanitize(html, {
      RETURN_DOM_FRAGMENT: true,
      ALLOW_DATA_ATTR: false,
      ALLOW_ARIA_ATTR: false,
      ALLOW_UNKNOWN_PROTOCOLS: false,
      ALLOWED_TAGS: [...policy.allowedTags],
      FORBID_TAGS: [...policy.dropTags],
      ADD_FORBID_CONTENTS: [...policy.dropTags],
      ALLOWED_ATTR: allowedAttrsFor(policy),
      ADD_URI_SAFE_ATTR: SAFE_NON_URI_ATTRS,
      ALLOWED_URI_REGEXP: allowedUriRegexFor(policy),
    });
  } finally {
    entry.policy = prevPolicy;
  }
  if (!frag) return doc.createDocumentFragment();
  // DOMPurify builds RETURN_DOM_FRAGMENT in an inert HTMLDocument (defaultView === null).
  // Adopt nodes into `doc` so ownerDocument/defaultView match the caller before attachment.
  const out = doc.adoptNode(frag);
  for (const a of out.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href');
    a.removeAttribute('href');
    if (href !== null) applySafeLinkAttributes(a as HTMLElement, href, policy);
  }
  return out;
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
