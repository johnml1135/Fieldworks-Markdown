// Gloss fence parsing and HTML rendering. Mirrors filters/fwmd.lua.
import { PlacedTier, SINGLE, readGlossTiers, validJudgement } from './gloss-tiers.js';

export { validTag } from './gloss-tiers.js';

export interface Tier {
  marker: string;
  tag: string | null; // as written; null when the line has no suffix
  invalid: boolean; // the written tag is not BCP 47: render with no lang
  text: string;
  line: number;
  /** The marker token with its suffix (`\tx-seh`) in the tier line. */
  where: Where;
}
export interface Gloss {
  tiers: Tier[];
  txwords: string[];
  mbwords?: string[][];
  gewords?: string[][];
  pswords?: string[][];
  /** One lexical entry headword, `?`, or `*` per morpheme of `\mb`, flat across words. */
  lcmorphs?: string[];
  /** One word gloss, `?`, or `*` per word of `\tx`. */
  wgwords?: string[];
  /** One word category, `?`, or `*` per word of `\tx`. */
  wcwords?: string[];
  /** One word-level free translation, `?`, or `*` per word of `\tx`. */
  wtwords?: string[];
  /** One approval token (`approved`, `unapproved`, `parser`, `none`, or `*`) per word of `\tx`. */
  apwords?: string[];
  /** One analysis GUID or `*` per word of `\tx`. */
  wawords?: string[];
  /** One allomorph GUID or `*` per morpheme of `\mb`, flat across words. */
  ammorphs?: string[];
  /** One MSA GUID or `*` per morpheme of `\mb`, flat across words. */
  msmorphs?: string[];
  /** One sense GUID or `*` per morpheme of `\mb`, flat across words. */
  snmorphs?: string[];
  /** One opaque word-translation metadata token or `*` per word of `\tx`. */
  wqwords?: string[];
}

const isSep = (c: string) => c === '-' || c === '=';

export function morphsOfToken(tok: string): string[] {
  const out: string[] = [];
  const n = tok.length;
  let i = 0;
  while (i < n) {
    while (i < n && isSep(tok[i])) i++;
    if (i >= n) break;
    const s = i;
    while (i < n && !isSep(tok[i])) i++;
    const e = i - 1;
    const from = s === 1 && isSep(tok[0]) ? 0 : s;
    const to = e < n - 1 && isSep(tok[e + 1]) ? e + 1 : e;
    out.push(tok.slice(from, to + 1));
  }
  if (out.length === 0 && n > 0) out.push(tok);
  return out;
}

export function wordsOfLine(text: string): string[][] {
  const words: string[][] = [];
  let cur: string[] | null = null;
  let prevJoin = false;
  for (const tok of text.split(/\s+/).filter(Boolean)) {
    const startsJoin = isSep(tok[0]);
    if (cur && !(prevJoin || startsJoin)) {
      words.push(cur);
      cur = null;
    }
    cur = cur || [];
    cur.push(...morphsOfToken(tok));
    prevJoin = isSep(tok[tok.length - 1]);
  }
  if (cur) words.push(cur);
  return words;
}

// Where in a gloss a problem is, for check mode columns: a token of a tier line (`start` and `end` index the
// tier line `raw` with the container prefix removed), or the opening fence line.
export type Where = { raw: string; start: number; end: number } | { fence: true };

// Where parseGloss reports problems (check mode). Lines are absolute 1-based file lines.
export interface GlossDiag {
  report(severity: 'error' | 'warning', code: string, line: number, message: string, where?: Where): void;
  declared(tag: string, line: number, where?: Where): void; // fwmd.ws.undeclared test for a tier tag
}

export type GlossFailReason =
  | 'bad-line'
  | 'unknown-tier'
  | 'duplicate-tier'
  | 'missing-tx'
  | 'missing-tier'
  | 'bad-guid'
  | 'bad-approval'
  | 'misaligned';

export interface ParseGlossError {
  ok: false;
  reason: GlossFailReason;
  code: string;
  message: string;
  line: number;
  where?: Where;
}

export type ParseGlossResult = { ok: true; gloss: Gloss } | ParseGlossError;

// Parses raw FWMD gloss fence content and returns either the parsed Gloss or the first structural error.
// Reports every problem to diag in the same order as fwmd.lua.
export function parseGlossDetailed(
  text: string,
  defaults: { vernacular?: string; analysis?: string } = {},
  fenceLine = 0,
  diag?: GlossDiag,
  judgement?: string | null,
): ParseGlossResult {
  const { tiers, error } = readGlossTiers(text, defaults, fenceLine, diag);
  return error || alignGloss(tiers, fenceLine, diag, judgement);
}

// The rules across tiers: which tiers are required and how their words align.
function alignGloss(placed: PlacedTier[], fenceLine: number, diag?: GlossDiag, judgement?: string | null): ParseGlossResult {
  const tiers: Tier[] = placed.map(({ textStart, ...tier }) => tier);
  const err = (code: string, line: number, msg: string, where?: Where) => diag?.report('error', code, line, msg, where);
  const by: { [k: string]: Tier } = {};
  for (const t of tiers) if (SINGLE.has(t.marker)) by[t.marker] = t;
  const fail = (reason: GlossFailReason, code: string, line: number, message: string, where?: Where): ParseGlossError => {
    err(code, line, message, where);
    return { ok: false, reason, code, message, line, where };
  };
  if (!by.tx) {
    return fail('missing-tx', 'fwmd.gloss.missing-tx', fenceLine, 'a gloss needs a \\tx tier', { fence: true });
  }
  if (!by.mb !== !by.ge) {
    const t = by.mb || by.ge;
    return fail('missing-tier', 'fwmd.gloss.missing-tier', t.line, '\\mb and \\ge go together', t.where);
  }
  const g: Gloss = { tiers, txwords: by.tx.text.split(/\s+/).filter(Boolean) };
  if (by.ps && !by.mb) {
    return fail('missing-tier', 'fwmd.gloss.missing-tier', by.ps.line, '\\ps needs \\mb and \\ge: it aligns to the morphemes', by.ps.where);
  }
  if (by.sn && !by.mb) {
    return fail('missing-tier', 'fwmd.gloss.missing-tier', by.sn.line, '\\sn needs \\mb and \\ge: it aligns to the morphemes', by.sn.where);
  }
  for (const mk of ['lc', 'am', 'ms'] as const) {
    if (by[mk] && !by.mb) {
      return fail('missing-tier', 'fwmd.gloss.missing-tier', by[mk].line,
        `\\${mk} needs \\mb and \\ge: it aligns to the morphemes`, by[mk].where);
    }
  }
  if (by.mb) {
    g.mbwords = wordsOfLine(by.mb.text);
    g.gewords = wordsOfLine(by.ge.text);
    if (by.ps) g.pswords = wordsOfLine(by.ps.text);
    const mismatch = (tier: Tier, name: string, words: string[][]): ParseGlossError | null => {
      if (words.length !== g.mbwords!.length) {
        return fail('misaligned', 'fwmd.gloss.misaligned', tier.line,
          `${name} has ${words.length} words, \\mb has ${g.mbwords!.length}`, tier.where);
      }
      for (let i = 0; i < words.length; i++) {
        if (words[i].length !== g.mbwords![i].length) {
          return fail('misaligned', 'fwmd.gloss.misaligned', tier.line,
            `word ${i + 1}: ${name} has ${words[i].length} morphemes, \\mb has ${g.mbwords![i].length}`, tier.where);
        }
      }
      return null;
    };
    if (g.mbwords.length !== g.txwords.length) {
      return fail('misaligned', 'fwmd.gloss.misaligned', by.mb.line,
        `\\mb has ${g.mbwords.length} words, \\tx has ${g.txwords.length}`, by.mb.where);
    }
    const geErr = mismatch(by.ge, '\\ge', g.gewords);
    if (geErr) return geErr;
    const nmorph = g.mbwords.reduce((n, w) => n + w.length, 0);
    if (by.sn) {
      g.snmorphs = by.sn.text.split(/\s+/).filter(Boolean);
      if (g.snmorphs.length !== nmorph) {
        return fail('misaligned', 'fwmd.gloss.misaligned', by.sn.line,
          `\\sn has ${g.snmorphs.length} senses, \\mb has ${nmorph} morphemes`, by.sn.where);
      }
    }
    if (g.pswords) {
      const psErr = mismatch(by.ps, '\\ps', g.pswords);
      if (psErr) return psErr;
    }
    const flatMorphs: [mk: 'lc' | 'am' | 'ms', field: 'lcmorphs' | 'ammorphs' | 'msmorphs', noun: string][] = [
      ['lc', 'lcmorphs', 'entries'],
      ['am', 'ammorphs', 'allomorphs'],
      ['ms', 'msmorphs', 'MSAs'],
    ];
    for (const [mk, field, noun] of flatMorphs) {
      if (by[mk]) {
        const toks = by[mk].text.split(/\s+/).filter(Boolean);
        g[field] = toks;
        if (toks.length !== nmorph) {
          return fail('misaligned', 'fwmd.gloss.misaligned', by[mk].line,
            `\\${mk} has ${toks.length} ${noun}, \\mb has ${nmorph} morphemes`, by[mk].where);
        }
      }
    }
  }
  if (by.wq && !by.wt) {
    return fail('missing-tier', 'fwmd.gloss.missing-tier', by.wq.line, '\\wq needs \\wt: it annotates the word translations', by.wq.where);
  }
  const wordTiers: [
    mk: 'wg' | 'wc' | 'wt' | 'ap' | 'wa' | 'wq',
    field: 'wgwords' | 'wcwords' | 'wtwords' | 'apwords' | 'wawords' | 'wqwords',
    noun: string,
  ][] = [
    ['wg', 'wgwords', 'words'],
    ['wc', 'wcwords', 'words'],
    ['wt', 'wtwords', 'words'],
    ['ap', 'apwords', 'words'],
    ['wa', 'wawords', 'analyses'],
    ['wq', 'wqwords', 'metadata'],
  ];
  for (const [mk, field, noun] of wordTiers) {
    if (by[mk]) {
      const toks = by[mk].text.split(/\s+/).filter(Boolean);
      g[field] = toks;
      if (toks.length !== g.txwords.length) {
        return fail('misaligned', 'fwmd.gloss.misaligned', by[mk].line,
          `\\${mk} has ${toks.length} ${noun}, \\tx has ${g.txwords.length}`, by[mk].where);
      }
    }
  }
  if (validJudgement(judgement) && g.txwords.length > 0 && /^[*?#]/.test(g.txwords[0])) {
    const txPlaced = placed.find((t) => t.marker === 'tx');
    if (txPlaced) {
      const raw = 'raw' in txPlaced.where ? txPlaced.where.raw : '';
      const firstWord = g.txwords[0];
      const start = txPlaced.textStart;
      diag?.report('warning', 'fwmd.gloss.duplicate-judgement', txPlaced.line,
        `gloss has judgement="${judgement}" and \\tx starts with "${firstWord[0]}"`,
        raw ? { raw, start, end: start + firstWord.length } : undefined);
    }
  }
  return { ok: true, gloss: g };
}

// Returns null when the gloss is structurally invalid (rendered as <pre class="gloss-invalid">).
// fenceLine is the 1-based line of the opening fence; tier lines are fenceLine + 1 + index.
// Reports each problem to diag in the same order as fwmd.lua.
export function parseGloss(
  text: string,
  defaults: { vernacular?: string; analysis?: string } = {},
  fenceLine = 0,
  diag?: GlossDiag,
  judgement?: string | null,
): Gloss | null {
  const res = parseGlossDetailed(text, defaults, fenceLine, diag, judgement);
  return res.ok ? res.gloss : null;
}
