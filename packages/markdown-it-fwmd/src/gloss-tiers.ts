// The line-by-line pass of a gloss, shared by gloss.ts and runs.ts. Not in the package's exports.
import type { GlossDiag, GlossFailReason, ParseGlossError, Tier, Where } from './gloss.js';

export interface PlacedTier extends Tier {
  /** The index in the tier line (container prefix removed) where `text` starts. */
  textStart: number;
}

const KNOWN = new Set(['tx', 'mb', 'lc', 'ge', 'ps', 'wg', 'wc', 'wt', 'ap', 'wa', 'am', 'ms', 'sn', 'wq', 'ft', 'lt', 'nt']);
export const SINGLE = new Set(['tx', 'mb', 'lc', 'ge', 'ps', 'wg', 'wc', 'wt', 'ap', 'wa', 'am', 'ms', 'sn', 'wq']);
export const NO_LANG = new Set(['ap', 'wa', 'am', 'ms', 'sn', 'wq']);
export const HIDDEN = new Set(['wa', 'am', 'ms', 'sn', 'wq']);
const GUID_TIERS = new Set(['wa', 'am', 'ms', 'sn']);
const APPROVAL = new Set(['approved', 'unapproved', 'parser', 'none', '*']);
const GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
export const VERNACULAR = new Set(['tx', 'mb', 'lc']);
export function validJudgement(j: string | null | undefined): j is string {
  return typeof j === 'string' && /^\S+$/.test(j);
}
export function apVisible(apwords?: string[]): boolean {
  return !!apwords && apwords.some((v) => v !== 'approved' && v !== '*');
}
export function validTag(tag: string): boolean {
  return /^(?:[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*|[xX](?:-[A-Za-z0-9]{1,8})+)$/.test(tag);
}

/**
 * The first pass of parseGlossDetailed: every well-formed tier line, also of a gloss that is not valid, and the
 * first line error.
 */
export function readGlossTiers(
  text: string,
  defaults: { vernacular?: string; analysis?: string } = {},
  fenceLine = 0,
  diag?: GlossDiag,
): { tiers: PlacedTier[]; error?: ParseGlossError } {
  const tiers: PlacedTier[] = [];
  const seen = new Set<string>();
  let ok = true;
  let firstError: ParseGlossError | undefined;
  const err = (code: string, line: number, msg: string, where?: Where) => diag?.report('error', code, line, msg, where);
  const failLine = (reason: GlossFailReason, code: string, line: number, message: string, where?: Where) => {
    err(code, line, message, where);
    ok = false;
    if (!firstError) firstError = { ok: false, reason, code, message, line, where };
  };
  text.split(/\r?\n/).forEach((raw, idx) => {
    const lineno = fenceLine + idx + 1;
    if (!/\S/.test(raw)) return;
    const first = /\S+/.exec(raw)!;
    const firstTok: Where = { raw, start: first.index, end: first.index + first[0].length };
    const m = /^\\([A-Za-z]{2})(.*)$/.exec(raw);
    if (!m) {
      failLine('bad-line', 'fwmd.gloss.bad-line', lineno, 'a gloss line must start with a tier marker such as \\tx-seh', firstTok);
      return;
    }
    const mk = m[1];
    let tag: string | null = null;
    let body: string | null = null;
    const t = /^-(\S*)\s+(.*)$/.exec(m[2]);
    if (t) { tag = t[1]; body = t[2]; }
    else {
      const b = /^\s+(.*)$/.exec(m[2]);
      if (b) body = b[1]; else if (m[2] === '') body = '';
    }
    if (body === null) {
      failLine('bad-line', 'fwmd.gloss.bad-line', lineno, 'malformed tier marker', firstTok);
      return;
    }
    if (!KNOWN.has(mk)) {
      failLine('unknown-tier', 'fwmd.gloss.unknown-tier', lineno, 'unknown tier marker \\' + mk, { raw, start: 0, end: 3 });
      return;
    }
    if (NO_LANG.has(mk) && tag !== null) {
      // \sn, \wa, \am, \ms hold GUIDs and \ap holds approval tokens, not language text: no language suffix.
      failLine('bad-line', 'fwmd.gloss.bad-line', lineno, `\\${mk} takes no language suffix`, firstTok);
      return;
    }
    if (GUID_TIERS.has(mk)) {
      const tokRe = /\S+/g;
      tokRe.lastIndex = 3;
      for (let tm = tokRe.exec(raw); tm; tm = tokRe.exec(raw)) {
        if (tm[0] !== '*' && !GUID.test(tm[0])) {
          failLine('bad-guid', 'fwmd.gloss.bad-guid', lineno, `\\${mk}: not a GUID or *: ` + tm[0],
            { raw, start: tm.index, end: tm.index + tm[0].length });
        }
      }
    } else if (mk === 'ap') {
      const tokRe = /\S+/g;
      tokRe.lastIndex = 3;
      for (let tm = tokRe.exec(raw); tm; tm = tokRe.exec(raw)) {
        if (!APPROVAL.has(tm[0])) {
          failLine('bad-approval', 'fwmd.gloss.bad-approval', lineno,
            '\\ap: not approved, unapproved, parser, none or *: ' + tm[0],
            { raw, start: tm.index, end: tm.index + tm[0].length });
        }
      }
    }
    const kind = VERNACULAR.has(mk) ? 'vernacular' : 'analysis';
    const dflt = defaults[kind];
    let invalid = false;
    const markerTok: Where = { raw, start: 0, end: tag !== null ? 4 + tag.length : 3 };
    const tagTok: Where = { raw, start: tag === '' ? 3 : 4, end: Math.max(4 + (tag || '').length, 4) };
    if (tag !== null && !validTag(tag)) {
      err('fwmd.lang.invalid-tag', lineno, 'not a BCP 47 tag: ' + tag, tagTok);
      invalid = true;
    } else if (tag !== null) {
      diag?.declared(tag, lineno, tagTok);
    } else if (!NO_LANG.has(mk) && !dflt) {
      err('fwmd.gloss.missing-lang', lineno,
        `tier \\${mk} has no language suffix and the front matter has no ${kind}:`, { raw, start: 0, end: 3 });
    }
    const key = SINGLE.has(mk) ? mk : mk + '-' + (tag ?? dflt ?? '').toLowerCase();
    if (seen.has(key)) {
      failLine('duplicate-tier', 'fwmd.gloss.duplicate-tier', lineno, `tier \\${mk} appears twice`, markerTok);
    }
    seen.add(key);
    const textStart = raw.length - body.length;
    tiers.push({ marker: mk, tag, invalid, text: body.replace(/\s+$/, ''), line: lineno, where: markerTok, textStart });
  });
  return { tiers, error: ok ? undefined : firstError };
}
