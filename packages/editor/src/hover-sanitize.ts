import MarkdownIt from 'markdown-it';
import type { EditorHover } from './host.js';
import {
  HOVER_HTML_POLICY,
  sanitizeHtmlToFragment,
  type HtmlSanitizePolicy,
} from './html-sanitize.js';

const hoverMarkdown = new MarkdownIt({ html: false, linkify: false, breaks: true });
// Let markdown-it parse links so sanitizeHtmlToFragment enforces the hover URL policy uniformly
// (allowing trusted `command:` links and stripping unsafe `href` attributes while keeping link text).
hoverMarkdown.validateLink = () => true;
const defaultFence = hoverMarkdown.renderer.rules.fence;
if (defaultFence) {
  hoverMarkdown.renderer.rules.fence = (tokens, idx, options, env, self) =>
    defaultFence(tokens, idx, options, env, self).replace(/\n<\/code><\/pre>/, '</code></pre>');
}

/**
 * Safely renders an EditorHover payload (either allowlisted HTML when `hover.isHtml`
 * is true, or safe Markdown rendered via `markdown-it` otherwise) into a DocumentFragment.
 */
export function renderHoverContent(
  doc: Document,
  hover: EditorHover,
  onCommand?: (uri: string) => void,
): DocumentFragment {
  const policy: HtmlSanitizePolicy = {
    ...HOVER_HTML_POLICY,
    allowCommandLinks: hover.trusted === true,
    onCommand,
  };
  const html = hover.isHtml ? hover.contents : hoverMarkdown.render(hover.contents);
  return sanitizeHtmlToFragment(doc, html, policy);
}
