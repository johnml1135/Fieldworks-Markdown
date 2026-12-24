import MarkdownIt from 'markdown-it';
import { fwmdSyntax } from 'markdown-it-fwmd';

type Token = ReturnType<MarkdownIt['parse']>[number];

let fenceParser: MarkdownIt | undefined;

function getFenceParser(): MarkdownIt {
  if (!fenceParser) {
    fenceParser = new MarkdownIt({ html: false, linkify: false }).use(fwmdSyntax);
    // Only block rules and fwmd_attrs are needed to read fence info/classes; skip inline tokenization.
    fenceParser.core.ruler.disable(['inline', 'fwmd_headings', 'linkify', 'replacements', 'smartquotes', 'text_join']);
  }
  return fenceParser;
}

function fenceLanguage(token: Token): string {
  const info = token.info.trim();
  if (info && !info.startsWith('{')) {
    return (info.split(/\s+/)[0] ?? '').toLowerCase();
  }
  const cls = (token.attrGet('class') ?? '').split(/\s+/).find(Boolean);
  return cls ? cls.toLowerCase() : '';
}

/**
 * Returns true if `text` contains at least one fenced code block whose language
 * matches any entry in `languages` (case-insensitive).
 */
export function hasMatchingCodeBlockFence(text: string, languages: ReadonlySet<string>): boolean {
  if (languages.size === 0 || (!text.includes('```') && !text.includes('~~~'))) return false;
  const tokens = getFenceParser().parse(text, {});
  for (const token of tokens) {
    if (token.type !== 'fence') continue;
    const lang = fenceLanguage(token);
    if (lang && languages.has(lang)) {
      return true;
    }
  }
  return false;
}
