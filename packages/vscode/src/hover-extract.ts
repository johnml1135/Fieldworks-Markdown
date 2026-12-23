import { decodeHTMLStrict } from 'entities';
import type { EditorHover } from '@fwmd/editor';

export interface HoverMarkdownLike {
  value: string;
  supportHtml?: boolean;
  isTrusted?: boolean | { readonly enabledCommands?: readonly string[] };
}

export interface HoverLike {
  range?: { start: unknown; end: unknown };
  contents: readonly (string | HoverMarkdownLike)[];
}

export interface ExtractedHover {
  hover: EditorHover | null;
  allowedCommands: Set<string>;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const HREF_ATTR_RE = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
const MD_LINK_RE = /\[([^\]]*)\]\(\s*(?:<([^>\s]+)>|([^\s)]+))(?:\s+[^)]*)?\s*\)/g;
const AUTOLINK_RE = /<([^>\s]+)>/g;

function normalizeCommandUri(rawValue: string): string | null {
  const uri = decodeHTMLStrict(rawValue).trim();
  return uri.toLowerCase().startsWith('command:') ? uri : null;
}

function extractCommandUris(
  text: string,
  enabledCommands: readonly string[] | null,
  out: Set<string>,
): void {
  const addIfAllowed = (rawValue: string) => {
    const uri = normalizeCommandUri(rawValue);
    if (!uri) return;
    if (enabledCommands) {
      const cmdId = uri.slice('command:'.length).split(/[?#]/)[0].replace(/^\//, '');
      if (!enabledCommands.includes(cmdId)) return;
    }
    out.add(uri);
  };

  HREF_ATTR_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = HREF_ATTR_RE.exec(text)) !== null) {
    const rawValue = m[1] ?? m[2] ?? m[3] ?? '';
    addIfAllowed(rawValue);
  }

  MD_LINK_RE.lastIndex = 0;
  while ((m = MD_LINK_RE.exec(text)) !== null) {
    addIfAllowed(m[2] ?? m[3] ?? '');
  }

  AUTOLINK_RE.lastIndex = 0;
  while ((m = AUTOLINK_RE.exec(text)) !== null) {
    addIfAllowed(m[1] ?? '');
  }
}

function stripCommandLinks(text: string): string {
  return text
    .replace(HREF_ATTR_RE, (full, dq?: string, sq?: string, uq?: string) => {
      const rawValue = dq ?? sq ?? uq ?? '';
      return normalizeCommandUri(rawValue) ? '' : full;
    })
    .replace(MD_LINK_RE, (full, label: string, angled?: string, bare?: string) =>
      normalizeCommandUri(angled ?? bare ?? '') ? label : full,
    )
    .replace(AUTOLINK_RE, (full, target: string) =>
      normalizeCommandUri(target) ? '' : full,
    );
}

export function extractHoverInfo(
  hovers: readonly HoverLike[],
  offsetAt: (pos: unknown) => number,
): ExtractedHover {
  const parts: { text: string; supportHtml: boolean; trusted: boolean }[] = [];
  const allowedCommands = new Set<string>();
  let range: { from: number; to: number } | undefined;

  for (const h of hovers) {
    if (!range && h.range) {
      range = {
        from: offsetAt(h.range.start),
        to: offsetAt(h.range.end),
      };
    }
    for (const content of h.contents) {
      if (typeof content === 'string') {
        const sanitized = stripCommandLinks(content).trim();
        if (sanitized) {
          parts.push({ text: sanitized, supportHtml: false, trusted: false });
        }
        continue;
      }
      if (content && typeof content === 'object' && 'value' in content) {
        const trimmed = String(content.value).trim();
        if (!trimmed) continue;
        const supportHtml = Boolean(content.supportHtml);
        const rawTrusted = content.isTrusted;
        const isTrusted =
          rawTrusted === true ||
          (typeof rawTrusted === 'object' &&
            rawTrusted !== null &&
            Array.isArray(rawTrusted.enabledCommands));
        const enabledCommands =
          typeof rawTrusted === 'object' &&
          rawTrusted !== null &&
          Array.isArray(rawTrusted.enabledCommands)
            ? rawTrusted.enabledCommands
            : null;
        if (isTrusted) {
          extractCommandUris(trimmed, enabledCommands, allowedCommands);
        }
        const sanitized = isTrusted ? trimmed : stripCommandLinks(trimmed).trim();
        if (!sanitized) continue;
        parts.push({
          text: sanitized,
          supportHtml,
          trusted: isTrusted,
        });
      }
    }
  }

  if (parts.length === 0) {
    return { hover: null, allowedCommands };
  }

  const isHtml = parts.some((p) => p.supportHtml);
  const trusted = parts.some((p) => p.trusted);
  const contents = isHtml
    ? parts
        .map((p) =>
          p.supportHtml ? p.text : `<div>${escapeHtml(p.text).replace(/\n/g, '<br>')}</div>`,
        )
        .join('\n')
    : parts.map((p) => p.text).join('\n\n');

  const hover: EditorHover = {
    contents,
    ...(range ? { range } : {}),
    ...(isHtml ? { isHtml: true } : {}),
    ...(trusted ? { trusted: true } : {}),
  };

  return { hover, allowedCommands };
}
