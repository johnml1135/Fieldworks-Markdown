import {
  morphsOfToken,
  parseGlossDetailed,
  validTag as isValidBcp47Tag,
  wordsOfLine,
  type GlossFailReason,
  type Tier,
} from 'markdown-it-fwmd/gloss';

export { isValidBcp47Tag, morphsOfToken, wordsOfLine, type GlossFailReason };

export type SingleTierMarker =
  | 'tx'
  | 'mb'
  | 'lc'
  | 'ge'
  | 'ps'
  | 'wg'
  | 'wc'
  | 'wt'
  | 'ap'
  | 'wa'
  | 'am'
  | 'ms'
  | 'sn'
  | 'wq';
export type FreeTierMarker = 'lt' | 'ft' | 'nt';
export type TierMarker = SingleTierMarker | FreeTierMarker;
export type GlossApproval = 'approved' | 'unapproved' | 'parser' | 'none' | '*';

export interface GlossMorpheme {
  mb: string;
  ge: string;
  ps?: string;
  /** Lexical entry headword (`\lc`), `?`, or `*`. Read-only in the grid. */
  lc?: string;
  /** Allomorph GUID from `\am`, or `*` for none. Hidden; carried so it is never lost. */
  am?: string;
  /** MSA GUID from `\ms`, or `*` for none. Hidden; carried so it is never lost. */
  ms?: string;
  /** Sense GUID from the `\sn` tier, or `*` for none. Not shown in the grid; carried so it is never lost. */
  sn?: string;
}

export interface GlossWord {
  tx: string;
  /** Word gloss (`\wg`), `?`, or `*`. */
  wg?: string;
  /** Word category (`\wc`), `?`, or `*`. */
  wc?: string;
  /** Word-level free translation (`\wt`), `?`, or `*`. */
  wt?: string;
  /** Approval token (`\ap`): `approved`, `unapproved`, `parser`, `none`, or `*`. */
  ap?: GlossApproval;
  /** Analysis GUID from `\wa`, or `*` for none. Hidden; carried so it is never lost. */
  wa?: string;
  /** Opaque word-translation metadata from `\wq`, or `*` for none. Hidden; carried so it is never lost. */
  wq?: string;
  morphs: GlossMorpheme[];
}

export interface FreeTier {
  marker: FreeTierMarker;
  tag: string | null;
  invalidTag?: boolean;
  text: string;
}

export interface GlossModel {
  ok: true;
  words: GlossWord[];
  freeTiers: FreeTier[];
  tierOrder: SingleTierMarker[];
  hasMorphemes: boolean;
  hasLc: boolean;
  hasPs: boolean;
  hasWg: boolean;
  hasWc: boolean;
  hasWt: boolean;
  hasAp: boolean;
  hasWa: boolean;
  hasAm: boolean;
  hasMs: boolean;
  hasSn: boolean;
  hasWq: boolean;
  txTag: string | null;
  mbTag: string | null;
  lcTag: string | null;
  geTag: string | null;
  psTag: string | null;
  wgTag: string | null;
  wcTag: string | null;
  wtTag: string | null;
  txInvalidTag?: boolean;
  mbInvalidTag?: boolean;
  lcInvalidTag?: boolean;
  geInvalidTag?: boolean;
  psInvalidTag?: boolean;
  wgInvalidTag?: boolean;
  wcInvalidTag?: boolean;
  wtInvalidTag?: boolean;
}

export interface GlossParseError {
  ok: false;
  reason: GlossFailReason;
  message: string;
}

export type GlossParseResult = GlossModel | GlossParseError;

const SINGLE = new Set<string>(['tx', 'mb', 'lc', 'ge', 'ps', 'wg', 'wc', 'wt', 'ap', 'wa', 'am', 'ms', 'sn', 'wq']);
const VISIBLE_SINGLE_ORDER: readonly SingleTierMarker[] = ['tx', 'mb', 'lc', 'ge', 'ps', 'wg', 'wc', 'wt', 'ap'];
const ID_TIER_ORDER: readonly SingleTierMarker[] = ['wa', 'am', 'ms', 'sn', 'wq'];
export const isSep = (c: string): boolean => c === '-' || c === '=';

/**
 * Parses raw FWMD gloss fence content (all 17 tier markers defined in `spec/fwmd.md` L2)
 * via `markdown-it-fwmd/gloss`.
 */
export function parseGlossTiers(
  raw: string,
  defaults: { vernacular?: string; analysis?: string } = {},
): GlossParseResult {
  const res = parseGlossDetailed(raw, defaults);
  if (!res.ok) {
    return { ok: false, reason: res.reason, message: res.message };
  }

  const { gloss } = res;
  const singleByMarker: Partial<Record<SingleTierMarker, Tier>> = {};
  const tierOrder: SingleTierMarker[] = [];
  const freeTiers: FreeTier[] = [];

  for (const t of gloss.tiers) {
    if (SINGLE.has(t.marker)) {
      const sm = t.marker as SingleTierMarker;
      singleByMarker[sm] = t;
      tierOrder.push(sm);
    } else {
      freeTiers.push({
        marker: t.marker as FreeTierMarker,
        tag: t.tag,
        ...(t.invalid ? { invalidTag: true } : {}),
        text: t.text,
      });
    }
  }

  const tx = singleByMarker.tx!;
  const mb = singleByMarker.mb;
  const lc = singleByMarker.lc;
  const ge = singleByMarker.ge;
  const ps = singleByMarker.ps;
  const wg = singleByMarker.wg;
  const wc = singleByMarker.wc;
  const wt = singleByMarker.wt;
  const ap = singleByMarker.ap;
  const wa = singleByMarker.wa;
  const am = singleByMarker.am;
  const ms = singleByMarker.ms;
  const sn = singleByMarker.sn;
  const wq = singleByMarker.wq;

  let morphIndex = 0;
  const words: GlossWord[] = gloss.txwords.map((txWord, i) => {
    const wordFields: Partial<GlossWord> = {
      ...(gloss.wgwords ? { wg: gloss.wgwords[i] } : {}),
      ...(gloss.wcwords ? { wc: gloss.wcwords[i] } : {}),
      ...(gloss.wtwords ? { wt: gloss.wtwords[i] } : {}),
      ...(gloss.apwords ? { ap: gloss.apwords[i] as GlossApproval } : {}),
      ...(gloss.wawords ? { wa: gloss.wawords[i] } : {}),
      ...(gloss.wqwords ? { wq: gloss.wqwords[i] } : {}),
    };
    if (!gloss.mbwords || !gloss.gewords) {
      return { tx: txWord, ...wordFields, morphs: [] };
    }
    const mList = gloss.mbwords[i];
    const gList = gloss.gewords[i];
    const pList = gloss.pswords?.[i];
    const morphs: GlossMorpheme[] = mList.map((mbMorph, j) => {
      const flat = morphIndex++;
      return {
        mb: mbMorph,
        ge: gList[j],
        ...(pList ? { ps: pList[j] } : {}),
        ...(gloss.lcmorphs ? { lc: gloss.lcmorphs[flat] } : {}),
        ...(gloss.ammorphs ? { am: gloss.ammorphs[flat] } : {}),
        ...(gloss.msmorphs ? { ms: gloss.msmorphs[flat] } : {}),
        ...(gloss.snmorphs ? { sn: gloss.snmorphs[flat] } : {}),
      };
    });
    return { tx: txWord, ...wordFields, morphs };
  });

  return {
    ok: true,
    words,
    freeTiers,
    tierOrder,
    hasMorphemes: !!(mb && ge),
    hasLc: !!lc,
    hasPs: !!ps,
    hasWg: !!wg,
    hasWc: !!wc,
    hasWt: !!wt,
    hasAp: !!ap,
    hasWa: !!wa,
    hasAm: !!am,
    hasMs: !!ms,
    hasSn: !!sn,
    hasWq: !!wq,
    txTag: tx.tag,
    mbTag: mb ? mb.tag : null,
    lcTag: lc ? lc.tag : null,
    geTag: ge ? ge.tag : null,
    psTag: ps ? ps.tag : null,
    wgTag: wg ? wg.tag : null,
    wcTag: wc ? wc.tag : null,
    wtTag: wt ? wt.tag : null,
    ...(tx.invalid ? { txInvalidTag: true } : {}),
    ...(mb?.invalid ? { mbInvalidTag: true } : {}),
    ...(lc?.invalid ? { lcInvalidTag: true } : {}),
    ...(ge?.invalid ? { geInvalidTag: true } : {}),
    ...(ps?.invalid ? { psInvalidTag: true } : {}),
    ...(wg?.invalid ? { wgInvalidTag: true } : {}),
    ...(wc?.invalid ? { wcInvalidTag: true } : {}),
    ...(wt?.invalid ? { wtInvalidTag: true } : {}),
  };
}

export type GlossCellTier = 'tx' | 'mb' | 'ge' | 'ps' | 'wg' | 'wc' | 'wt';

/** The neighbouring words a morpheme's edge mark would join: one before (first morpheme) or after (last). */
export interface GlossWordEdges {
  wordBefore?: boolean;
  wordAfter?: boolean;
}

/** Nothing is added where one of these already stands (`prob. yes`, `run, flee`). */
const MARK_AT_END = /[.,;:/=-]$/;
const MARK_AT_START = /^[.,;:/=-]/;

/** Parts of one gloss or word, kept apart by a period (Leipzig rule 4). */
function joinParts(parts: readonly string[]): string {
  return parts
    .filter(Boolean)
    .reduce((out, part) => out + (!out || MARK_AT_END.test(out) || MARK_AT_START.test(part) ? '' : '.') + part, '');
}

// Control characters that are not white space, and the byte order mark: no cell keeps them.
const DROPPED = /\uFEFF|(?![\s\u0085])\p{Cc}/gu;
// NEL is a line break that \s does not know.
const OUTER_SPACE = /^[\s\u0085]+|[\s\u0085]+$/gu;
const clean = (value: string): string => value.replace(DROPPED, '').replace(OUTER_SPACE, '');

/** A morpheme cell's text as the marks at its edges and what stands between them. */
function atEdges(text: string): { lead: string; body: string; trail: string } {
  const lead = /^[-=\s\u0085]*/u.exec(text)![0];
  const rest = text.slice(lead.length);
  const trail = /[-=\s\u0085]*$/u.exec(rest)![0];
  const mark = (run: string): string => /[-=]/.exec(run)?.[0] ?? '';
  return { lead: mark(lead), body: rest.slice(0, rest.length - trail.length), trail: mark(trail) };
}

/**
 * The morphemes a person means by the text of an `mb` cell: each `-` or `=` between two pieces starts a new one
 * and stays at the end of the piece before it. Marks at the edges stay with the first and last piece.
 */
export function glossMorphPieces(value: string): string[] {
  const { lead, body, trail } = atEdges(clean(value));
  if (!body) return [value];
  const parts = body.split(/[\s\u0085]*([-=])[-=\s\u0085]*/u);
  const pieces: string[] = [];
  for (let i = 0; i < parts.length; i += 2) pieces.push(parts[i] + (parts[i + 1] ?? trail));
  pieces[0] = lead + pieces[0];
  return pieces;
}

/**
 * The written form of what a cell is to hold (R-L2-13): one token that reads back as one word (`tx`) or one
 * morpheme (`mb`, `ge`, `ps`). White space joins with a period, and so do `-` and `=` inside a morpheme. A `-`
 * or `=` at a morpheme's edge stays, unless it would join the neighbouring word. An empty value, or one of only
 * `-` and `=`, is written `?`: Pandoc reads no morpheme in a token of only marks.
 */
export function glossCellText(tier: GlossCellTier, value: string, edges: GlossWordEdges = {}): string {
  const text = clean(value);
  if (tier === 'tx' || tier === 'wg' || tier === 'wc' || tier === 'wt') return joinParts(text.split(/[\s\u0085]+/u)) || '?';

  const { lead, body, trail } = atEdges(text);
  const joined = joinParts(body.split(/[-=\s\u0085]+/u));
  let out = joined ? lead + joined + trail : '';
  if (edges.wordBefore) out = out.replace(/^[-=]+/, '');
  if (edges.wordAfter) out = out.replace(/[-=]+$/, '');
  return out || '?';
}

function morphEdges(model: GlossModel, wordIdx: number, morphIdx: number): GlossWordEdges {
  return {
    wordBefore: wordIdx > 0 && morphIdx === 0,
    wordAfter: wordIdx < model.words.length - 1 && morphIdx === model.words[wordIdx].morphs.length - 1,
  };
}

function blankMorpheme(model: GlossModel, mb = '?'): GlossMorpheme {
  return {
    mb,
    ge: '?',
    ...(model.hasPs ? { ps: '?' } : {}),
    ...(model.hasLc ? { lc: '?' } : {}),
    ...(model.hasAm ? { am: '*' } : {}),
    ...(model.hasMs ? { ms: '*' } : {}),
    ...(model.hasSn ? { sn: '*' } : {}),
  };
}

function wordHasNoAnalysis(model: GlossModel, word: GlossWord): boolean {
  if (word.ap === 'none') return true;
  if (model.hasWa && word.wa !== undefined && word.wa !== '*') return false;
  if (model.hasWg && word.wg !== undefined && word.wg !== '?') return false;
  if (model.hasWc && word.wc !== undefined && word.wc !== '?') return false;
  if (model.hasMorphemes && word.morphs.some((m) => m.mb !== '?')) return false;
  return !model.hasMorphemes && !model.hasWg && !model.hasWc && !model.hasWa
    ? true
    : word.ap !== 'approved' && word.ap !== 'parser' && word.ap !== 'unapproved';
}

function resetWordIdsAndAp(model: GlossModel, word: GlossWord, ap: GlossApproval): void {
  if (model.hasWa) word.wa = '*';
  if (model.hasWq) word.wq = '*';
  for (const m of word.morphs) {
    if (model.hasAm) m.am = '*';
    if (model.hasMs) m.ms = '*';
    if (model.hasSn) m.sn = '*';
  }
  if (model.hasAp) word.ap = ap;
}

/**
 * Applies a hand edit to one word-level cell (`tx`, `wg`, `wc`, `wt`), enforcing the ADR 0004 stale-ID & metadata reset table:
 * - changing `tx` resets that word's `wa`, `am`, `ms`, `sn`, `wq` to `*` and `ap` to `unapproved` (`none` if unanalysed)
 * - changing `wg` resets `ap` to `unapproved` and leaves IDs and `wq` alone
 * - changing `wc` resets `wa` to `*` and `ap` to `unapproved`
 * - changing `wt` resets `wq` to `*`
 */
export function editWordCell(
  model: GlossModel,
  wordIdx: number,
  field: 'tx' | 'wg' | 'wc' | 'wt',
  value: string,
): void {
  const word = model.words[wordIdx];
  if (!word) return;
  const text = glossCellText(field, value);
  if (word[field] === text) return; // no change: IDs and approval still match the text
  if (field === 'tx') {
    const noAnalysis = wordHasNoAnalysis(model, word);
    word.tx = text;
    resetWordIdsAndAp(model, word, noAnalysis ? 'none' : 'unapproved');
  } else if (field === 'wg') {
    word.wg = text;
    if (model.hasAp) word.ap = 'unapproved';
  } else if (field === 'wc') {
    word.wc = text;
    if (model.hasWa) word.wa = '*';
    if (model.hasAp) word.ap = 'unapproved';
  } else {
    word.wt = text;
    if (model.hasWq) word.wq = '*';
  }
}

/**
 * Applies a hand edit to one morpheme cell, in its written form (`glossCellText`), enforcing the ADR 0004 stale-ID &
 * approval reset table: changing `mb`, `ge` or `ps` resets that morpheme's `am`, `ms`, `sn` to `*` (and `lc` to `?`
 * when `mb` changed), and resets the word's `wa` to `*` and `ap` to `unapproved`. Changing `mb` or `ge` also
 * resets the word's `wq` to `*`.
 */
export function editMorphCell(
  model: GlossModel,
  wordIdx: number,
  morphIdx: number,
  field: 'mb' | 'ge' | 'ps',
  value: string,
): void {
  const word = model.words[wordIdx];
  const morph = word?.morphs[morphIdx];
  if (!word || !morph) return;
  const text = glossCellText(field, value, morphEdges(model, wordIdx, morphIdx));
  if (morph[field] === text) return; // no change: IDs and approval still match the text
  morph[field] = text;
  if (field === 'mb' && model.hasLc) morph.lc = '?';
  if (model.hasAm) morph.am = '*';
  if (model.hasMs) morph.ms = '*';
  if (model.hasSn) morph.sn = '*';
  if (model.hasWa) word.wa = '*';
  if ((field === 'mb' || field === 'ge') && model.hasWq) word.wq = '*';
  if (model.hasAp) word.ap = 'unapproved';
}

/**
 * Applies what a person typed or pasted into an `mb` cell (R-L2-13): a `-` or `=` between two pieces divides
 * the morpheme. The first piece keeps the gloss and category, each new one gets `?`, all of them reset `am`/`ms`/`sn`
 * to `*` (and `lc` to `?`), and the word resets `wa`/`wq` to `*` and `ap` to `unapproved`. Without such a mark it is
 * `editMorphCell`, which a picked form always uses.
 */
export function splitMorphCell(model: GlossModel, wordIdx: number, morphIdx: number, value: string): void {
  const word = model.words[wordIdx];
  const morph = word?.morphs[morphIdx];
  if (!word || !morph) return;
  const pieces = glossMorphPieces(value);
  if (pieces.length === 1) {
    editMorphCell(model, wordIdx, morphIdx, 'mb', value);
    return;
  }
  const added = pieces.slice(1).map(() => blankMorpheme(model));
  word.morphs.splice(morphIdx + 1, 0, ...added);
  if (model.hasLc) morph.lc = '?';
  if (model.hasAm) morph.am = '*';
  if (model.hasMs) morph.ms = '*';
  if (model.hasSn) morph.sn = '*';
  if (model.hasWa) word.wa = '*';
  if (model.hasWq) word.wq = '*';
  if (model.hasAp) word.ap = 'unapproved';
  pieces.forEach((piece, i) => {
    word.morphs[morphIdx + i].mb = glossCellText('mb', piece, morphEdges(model, wordIdx, morphIdx + i));
  });
}

/** Inserts a new unanalysed word at `wordIdx` (clamped), initializing active slots to `?`/`*`/`none`. */
export function insertWord(model: GlossModel, wordIdx: number, tx = '?'): void {
  const at = Math.max(0, Math.min(model.words.length, wordIdx));
  const word: GlossWord = {
    tx: glossCellText('tx', tx),
    ...(model.hasWg ? { wg: '?' } : {}),
    ...(model.hasWc ? { wc: '?' } : {}),
    ...(model.hasWt ? { wt: '?' } : {}),
    ...(model.hasAp ? { ap: 'none' } : {}),
    ...(model.hasWa ? { wa: '*' } : {}),
    ...(model.hasWq ? { wq: '*' } : {}),
    morphs: model.hasMorphemes ? [blankMorpheme(model)] : [],
  };
  model.words.splice(at, 0, word);
}

/** Removes the word at `wordIdx` (keeping at least one word so `\tx` stays valid). */
export function deleteWord(model: GlossModel, wordIdx: number): void {
  if (model.words.length <= 1 || wordIdx < 0 || wordIdx >= model.words.length) return;
  model.words.splice(wordIdx, 1);
}

/** Inserts a new morpheme in `wordIdx` at `morphIdx`, resetting the word's `wa`/`wq` to `*` and `ap` to `unapproved`. */
export function insertMorpheme(model: GlossModel, wordIdx: number, morphIdx: number, mb = '?'): void {
  const word = model.words[wordIdx];
  if (!word || !model.hasMorphemes) return;
  const at = Math.max(0, Math.min(word.morphs.length, morphIdx));
  const m = blankMorpheme(model);
  word.morphs.splice(at, 0, m);
  m.mb = glossCellText('mb', mb, morphEdges(model, wordIdx, at));
  if (model.hasWa) word.wa = '*';
  if (model.hasWq) word.wq = '*';
  if (model.hasAp) word.ap = 'unapproved';
}

/** Removes the morpheme at `morphIdx` from `wordIdx` (keeping at least one morpheme), resetting `wa`/`wq` and `ap`. */
export function deleteMorpheme(model: GlossModel, wordIdx: number, morphIdx: number): void {
  const word = model.words[wordIdx];
  if (!word || !model.hasMorphemes || word.morphs.length <= 1) return;
  if (morphIdx < 0 || morphIdx >= word.morphs.length) return;
  word.morphs.splice(morphIdx, 1);
  if (model.hasWa) word.wa = '*';
  if (model.hasWq) word.wq = '*';
  if (model.hasAp) word.ap = 'unapproved';
}

/** A free translation or note is one line. The reader drops the white space around it. */
export function glossFreeText(value: string): string {
  return value
    .replace(/[\r\n\u0085\u2028\u2029]+/g, ' ')
    .replace(/(?!\t)\p{Cc}/gu, '')
    .trim();
}

const GUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** True for a full `8-4-4-4-12` hex GUID with no braces (R-L2-12). */
export function isSenseGuid(value: string): boolean {
  return GUID_RE.test(value);
}

/**
 * Records the sense a morpheme was picked from. A well-formed GUID becomes the morpheme's `\sn` token
 * (creating the tier, `*` for the other morphemes, when the gloss had none); anything else writes `*`, never an
 * invalid token. Also resets `am` and `ms` to `*` until the picker returns them (ADR 0004). Call it after
 * the pick's `mb`/`ge` edits, which reset the token to `*`.
 */
export function setMorphSense(model: GlossModel, wordIdx: number, morphIdx: number, guid: string | undefined): void {
  const morph = model.words[wordIdx]?.morphs[morphIdx];
  if (!morph) return;
  const token = guid !== undefined && isSenseGuid(guid) ? guid : '*';
  if (model.hasAm) morph.am = '*';
  if (model.hasMs) morph.ms = '*';
  if (token === '*' && !model.hasSn) return;
  if (!model.hasSn) {
    model.hasSn = true;
    for (const w of model.words) for (const m of w.morphs) m.sn = '*';
    if (model.tierOrder.length > 0 && !model.tierOrder.includes('sn')) model.tierOrder.push('sn');
  }
  morph.sn = token;
}

function tierPrefix(marker: TierMarker, tag: string | null): string {
  return tag !== null ? `\\${marker}-${tag}` : `\\${marker}`;
}

/** The written tokens of one tier of one word, its morphemes joined under Leipzig rule 2. */
function wordTokens(model: GlossModel, wordIdx: number, field: 'mb' | 'ge' | 'ps'): string[] {
  const cleaned = model.words[wordIdx].morphs.map((m, j) => {
    const value = m[field] ?? '?';
    // A cell of only marks that the source already has is kept; an edit never writes one.
    return /^[-=]+$/.test(value) ? value : glossCellText(field, value, morphEdges(model, wordIdx, j));
  });
  for (let j = 0; j < cleaned.length - 1; j++) {
    const cur = cleaned[j];
    const next = cleaned[j + 1];
    if (!isSep(cur[cur.length - 1]) && !isSep(next[0])) {
      cleaned[j] = `${cur}-`;
    }
  }
  return cleaned;
}

function hasSingleTier(model: GlossModel, mk: SingleTierMarker): boolean {
  switch (mk) {
    case 'tx':
      return true;
    case 'mb':
    case 'ge':
      return model.hasMorphemes;
    case 'lc':
      return model.hasMorphemes && model.hasLc;
    case 'ps':
      return model.hasMorphemes && model.hasPs;
    case 'wg':
      return model.hasWg;
    case 'wc':
      return model.hasWc;
    case 'wt':
      return model.hasWt;
    case 'ap':
      return model.hasAp;
    case 'wa':
      return model.hasWa;
    case 'am':
      return model.hasMorphemes && model.hasAm;
    case 'ms':
      return model.hasMorphemes && model.hasMs;
    case 'sn':
      return model.hasMorphemes && model.hasSn;
    case 'wq':
      return model.hasWt && model.hasWq;
  }
}

function tagForSingle(model: GlossModel, mk: SingleTierMarker): string | null {
  switch (mk) {
    case 'tx':
      return model.txTag;
    case 'mb':
      return model.mbTag;
    case 'lc':
      return model.lcTag;
    case 'ge':
      return model.geTag;
    case 'ps':
      return model.psTag;
    case 'wg':
      return model.wgTag;
    case 'wc':
      return model.wcTag;
    case 'wt':
      return model.wtTag;
    case 'ap':
    case 'wa':
    case 'am':
    case 'ms':
    case 'sn':
    case 'wq':
      return null; // non-language tiers take no suffix
  }
}

const apToken = (word: GlossWord): string => word.ap?.trim() || 'unapproved';
const idToken = (value: string | undefined): string => value?.trim() || '*';
const lcToken = (m: GlossMorpheme): string => m.lc?.trim() || '?';

/**
 * Serializes a `GlossModel` in canonical ADR 0004 row order:
 * `\tx`, `\mb`, `\lc`, `\ge`, `\ps`, `\wg`, `\wc`, `\wt`, `\ap`, free tiers (`\ft`, `\lt`, `\nt`),
 * then ID/metadata rows (`\wa`, `\am`, `\ms`, `\sn`, `\wq`) last, single-spaced and unpadded.
 */
export function serializeGlossTiers(model: GlossModel): string {
  const activeVisible = VISIBLE_SINGLE_ORDER.filter((mk) => hasSingleTier(model, mk));
  const activeIds = ID_TIER_ORDER.filter((mk) => hasSingleTier(model, mk));

  const prefixes: string[] = [
    ...activeVisible.map((mk) => tierPrefix(mk, tagForSingle(model, mk))),
    ...model.freeTiers.map((ft) => tierPrefix(ft.marker, ft.tag)),
    ...activeIds.map((mk) => tierPrefix(mk, null)),
  ];

  const maxPrefix = prefixes.reduce((max, p) => Math.max(max, p.length), 0);
  const bodyCol = maxPrefix + 2;

  const txTokens: string[] = [];
  const wgTokens: string[] = [];
  const wcTokens: string[] = [];
  const wtTokens: string[] = [];
  const apTokens: string[] = [];
  const mbWordTokens: string[][] = [];
  const lcWordTokens: string[][] = [];
  const geWordTokens: string[][] = [];
  const psWordTokens: string[][] = [];
  const wordWidths: number[] = [];
  const morphColWidths: number[][] = [];
  const alignWords = model.hasMorphemes || model.hasWg || model.hasWc || model.hasWt || model.hasAp;

  for (const [wordIdx, w] of model.words.entries()) {
    const txTok = glossCellText('tx', w.tx);
    txTokens.push(txTok);
    const wgTok = model.hasWg ? glossCellText('wg', w.wg ?? '?') : '';
    const wcTok = model.hasWc ? glossCellText('wc', w.wc ?? '?') : '';
    const wtTok = model.hasWt ? glossCellText('wt', w.wt ?? '?') : '';
    const apTok = model.hasAp ? apToken(w) : '';
    if (model.hasWg) wgTokens.push(wgTok);
    if (model.hasWc) wcTokens.push(wcTok);
    if (model.hasWt) wtTokens.push(wtTok);
    if (model.hasAp) apTokens.push(apTok);

    let morphSpan = 0;
    if (model.hasMorphemes) {
      const mList = wordTokens(model, wordIdx, 'mb');
      const lList = model.hasLc ? w.morphs.map(lcToken) : [];
      const gList = wordTokens(model, wordIdx, 'ge');
      const pList = model.hasPs ? wordTokens(model, wordIdx, 'ps') : [];

      mbWordTokens.push(mList);
      if (model.hasLc) lcWordTokens.push(lList);
      geWordTokens.push(gList);
      if (model.hasPs) psWordTokens.push(pList);

      const cols: number[] = [];
      for (let j = 0; j < mList.length; j++) {
        cols.push(
          Math.max(
            mList[j].length,
            model.hasLc ? lList[j].length : 0,
            gList[j].length,
            model.hasPs ? pList[j].length : 0,
          ),
        );
      }
      morphColWidths.push(cols);
      morphSpan = cols.reduce((sum, c) => sum + c, 0) + Math.max(0, cols.length - 1);
    }

    if (alignWords) {
      wordWidths.push(Math.max(txTok.length, wgTok.length, wcTok.length, wtTok.length, apTok.length, morphSpan));
    }
  }

  const formatMorphLine = (words: readonly string[][]): string => {
    const out: string[] = [];
    for (let i = 0; i < words.length; i++) {
      const toks = words[i];
      const cols = morphColWidths[i];
      const isLastWord = i === words.length - 1;
      const parts: string[] = [];
      for (let j = 0; j < toks.length; j++) {
        const isLastMorph = j === toks.length - 1;
        parts.push(isLastWord && isLastMorph ? toks[j] : toks[j].padEnd(cols[j]));
      }
      let wordStr = parts.join(' ');
      if (!isLastWord) {
        const morphSpan = cols.reduce((sum, c) => sum + c, 0) + Math.max(0, cols.length - 1);
        const extra = Math.max(0, wordWidths[i] - morphSpan);
        wordStr += ' '.repeat(extra + 2);
      }
      out.push(wordStr);
    }
    return out.join('');
  };

  const formatWordLine = (tokens: readonly string[]): string => {
    if (!alignWords) return tokens.join(' ');
    const out: string[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const isLast = i === tokens.length - 1;
      out.push(isLast ? tokens[i] : tokens[i].padEnd(wordWidths[i] + 2));
    }
    return out.join('');
  };

  const lines: string[] = [];
  for (const mk of activeVisible) {
    const prefix = tierPrefix(mk, tagForSingle(model, mk)).padEnd(bodyCol);
    let body = '';
    if (mk === 'tx') body = formatWordLine(txTokens);
    else if (mk === 'mb') body = formatMorphLine(mbWordTokens);
    else if (mk === 'lc') body = formatMorphLine(lcWordTokens);
    else if (mk === 'ge') body = formatMorphLine(geWordTokens);
    else if (mk === 'ps') body = formatMorphLine(psWordTokens);
    else if (mk === 'wg') body = formatWordLine(wgTokens);
    else if (mk === 'wc') body = formatWordLine(wcTokens);
    else if (mk === 'wt') body = formatWordLine(wtTokens);
    else if (mk === 'ap') body = formatWordLine(apTokens);
    lines.push(`${prefix}${body}`);
  }

  for (const ft of model.freeTiers) {
    const prefix = tierPrefix(ft.marker, ft.tag).padEnd(bodyCol);
    lines.push(`${prefix}${ft.text.replace(/\s+$/, '')}`);
  }

  for (const mk of activeIds) {
    const prefix = tierPrefix(mk, null).padEnd(bodyCol);
    let body = '';
    if (mk === 'wa') body = model.words.map((w) => idToken(w.wa)).join(' ');
    else if (mk === 'am') body = model.words.flatMap((w) => w.morphs.map((m) => idToken(m.am))).join(' ');
    else if (mk === 'ms') body = model.words.flatMap((w) => w.morphs.map((m) => idToken(m.ms))).join(' ');
    else if (mk === 'sn') body = model.words.flatMap((w) => w.morphs.map((m) => idToken(m.sn))).join(' ');
    else if (mk === 'wq') body = model.words.map((w) => idToken(w.wq)).join(' ');
    lines.push(`${prefix}${body}`);
  }

  return lines.join('\n');
}

export type GlossWriteResult = { ok: true; raw: string } | { ok: false; message: string };

/**
 * Serializes an edited model and reads the result back. It fails unless every word, morpheme and cell reads as
 * the model has it, so that an edit is never committed as a broken example.
 */
export function writeGlossTiers(
  model: GlossModel,
  defaults: { vernacular?: string; analysis?: string } = {},
): GlossWriteResult {
  const raw = serializeGlossTiers(model);
  const back = parseGlossTiers(raw, defaults);
  if (!back.ok) return { ok: false, message: back.message };

  const differs = { ok: false as const, message: 'the example would not read back as written' };
  if (back.words.length !== model.words.length || back.freeTiers.length !== model.freeTiers.length) return differs;
  for (const [i, word] of model.words.entries()) {
    const read = back.words[i];
    if (read.tx !== glossCellText('tx', word.tx)) return differs;
    if (model.hasWg && read.wg !== glossCellText('wg', word.wg ?? '?')) return differs;
    if (model.hasWc && read.wc !== glossCellText('wc', word.wc ?? '?')) return differs;
    if (model.hasWt && read.wt !== glossCellText('wt', word.wt ?? '?')) return differs;
    if (model.hasAp && read.ap !== apToken(word)) return differs;
    if (model.hasWa && read.wa !== idToken(word.wa)) return differs;
    if (model.hasWq && read.wq !== idToken(word.wq)) return differs;
    if (!model.hasMorphemes) continue;
    if (read.morphs.length !== word.morphs.length) return differs;
    for (const field of model.hasPs ? (['mb', 'ge', 'ps'] as const) : (['mb', 'ge'] as const)) {
      const written = wordTokens(model, i, field);
      if (written.some((token, j) => read.morphs[j][field] !== token)) return differs;
    }
    if (model.hasLc && word.morphs.some((m, j) => read.morphs[j].lc !== lcToken(m))) return differs;
    if (model.hasAm && word.morphs.some((m, j) => read.morphs[j].am !== idToken(m.am))) return differs;
    if (model.hasMs && word.morphs.some((m, j) => read.morphs[j].ms !== idToken(m.ms))) return differs;
    if (model.hasSn && word.morphs.some((m, j) => read.morphs[j].sn !== idToken(m.sn))) return differs;
  }
  if (model.freeTiers.some((ft, i) => back.freeTiers[i].text !== ft.text.trim())) return differs;
  return { ok: true, raw };
}
