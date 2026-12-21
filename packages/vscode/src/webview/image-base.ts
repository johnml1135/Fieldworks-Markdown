/**
 * Resolves a picture path from the text against the document folder's webview URI.
 * Absolute URLs, data URIs and root paths pass through; with no base the path is
 * left as is, so the picture falls back to its caption.
 */
export function resolveImageSrc(src: string, base: string | null): string {
  if (!base || !src) return src;
  // Windows drive paths and UNC paths are not under the document folder; leave them to fail to the caption.
  if (/^[a-zA-Z]:[\\/]/.test(src) || src.startsWith('\\\\')) return src;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(src) || src.startsWith('/') || src.startsWith('#')) {
    return src;
  }
  try {
    return new URL(src, base).href;
  } catch {
    return src;
  }
}
