const NON_LANGUAGE_PRIMARY = new Set(['x', 'und', 'mul', 'mis', 'zxx']);
const PRIVATE_USE_ISO639 = /^q[a-t][a-z]$/;

let displayNames: Intl.DisplayNames | null | undefined;

function getDisplayNames(): Intl.DisplayNames | null {
  if (displayNames !== undefined) return displayNames;
  try {
    displayNames =
      typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function'
        ? new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' })
        : null;
  } catch {
    displayNames = null;
  }
  return displayNames;
}

/**
 * Best-effort display name for a BCP 47 language tag using the platform `Intl.DisplayNames` API.
 * Returns `undefined` for empty, invalid, private-use (`x`, `x-*`, `qaa`–`qtz`), or special
 * non-language tags (`und`, `mul`, `mis`, `zxx`), and whenever the platform returns no distinct name.
 */
export function displayNameForTag(tag: string): string | undefined {
  const trimmed = tag.trim();
  if (!trimmed) return undefined;

  const lower = trimmed.toLowerCase();
  const subtags = lower.split('-');
  const primary = subtags[0];
  if (NON_LANGUAGE_PRIMARY.has(primary) || PRIVATE_USE_ISO639.test(primary) || subtags.includes('x')) {
    return undefined;
  }

  const dn = getDisplayNames();
  if (!dn) return undefined;

  try {
    const label = dn.of(trimmed);
    if (typeof label === 'string' && label.length > 0 && label.toLowerCase() !== lower) {
      return label;
    }
  } catch {
    return undefined;
  }
  return undefined;
}
