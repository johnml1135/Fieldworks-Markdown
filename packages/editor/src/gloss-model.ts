import {
  morphsOfToken,
  parseGlossDetailed,
  validTag as isValidBcp47Tag,
  wordsOfLine,
  type GlossFailReason,
  type Tier,
} from 'markdown-it-fwmd/gloss';

export { isValidBcp47Tag, morphsOfToken, wordsOfLine, type GlossFailReason };

export type SingleTierMarker = 'tx' | 'mb' | 'ge' | 'ps' | 'sn';
export type FreeTierMarker = 'lt' | 'ft' | 'nt';
export type TierMarker = SingleTierMarker | FreeTierMarker;

export interface GlossMorpheme {
  mb: string;
  ge: string;
  ps?: string;
  /** Sense GUID from the `\sn` tier, or `*` for none. Not shown in the grid; carried so it is never lost. */
  sn?: string;
}

export interface GlossWord {
  tx: string;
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
  hasPs: boolean;
  hasSn: boolean;
  txTag: string | null;
  mbTag: string | null;
  geTag: string | null;
  psTag: string | null;
  txInvalidTag?: boolean;
  mbInvalidTag?: boolean;
  geInvalidTag?: boolean;
  psInvalidTag?: boolean;
}

export interface GlossParseError {
  ok: false;
  reason: GlossFailReason;
  message: string;
}

export type GlossParseResult = GlossModel | GlossParseError;

const SINGLE = new Set<string>(['tx', 'mb', 'ge', 'ps', 'sn']);
const UNSUPPORTED_IN_EDITOR = new Set<string>(['lc', 'wg', 'wc', 'ap', 'wa', 'am', 'ms']);
export const isSep = (c: string): boolean => c === '-' || c === '=';

/**
 * Parses raw FWMD gloss fence content (`\tx`, `\mb`, `\ge`, `\ps`, `\lt`, `\ft`, `\nt`)
 * matching `spec/fwmd.md` L2 via `markdown-it-fwmd/gloss`.
 */
export function parseGlossTiers(
  raw: string,
  defaults: { vernacular?: string; analysis?: string } = {},
): GlossParseResult {
  const res = parseGlossDetailed(raw, defaults);
  if (!res.ok) {
    return { ok: false, reason: res.reason, message: res.message };
  }
  const unsupported = res.gloss.tiers.find((t) => UNSUPPORTED_IN_EDITOR.has(t.marker));
  if (unsupported) {
    // Keep full-interlinear blocks in raw source view until Slice 2 adds editor support.
    return {
      ok: false,
      reason: 'unknown-tier',
      message: `\\${unsupported.marker} is not yet editable in the rich editor`,
    };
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
  const ge = singleByMarker.ge;
  const ps = singleByMarker.ps;
  const sn = singleByMarker.sn;

  let snIndex = 0;
  const words: GlossWord[] = gloss.txwords.map((txWord, i) => {
    if (!gloss.mbwords || !gloss.gewords) {
      return { tx: txWord, morphs: [] };
    }
    const mList = gloss.mbwords[i];
    const gList = gloss.gewords[i];
    const pList = gloss.pswords?.[i];
    const morphs: GlossMorpheme[] = mList.map((mbMorph, j) => ({
      mb: mbMorph,
      ge: gList[j],
      ...(pList ? { ps: pList[j] } : {}),
      ...(gloss.snmorphs ? { sn: gloss.snmorphs[snIndex++] } : {}),
    }));
    return { tx: txWord, morphs };
  });

  return {
    ok: true,
    words,
    freeTiers,
    tierOrder,
    hasMorphemes: !!(mb && ge),
    hasPs: !!ps,
    hasSn: !!sn,
    txTag: tx.tag,
    mbTag: mb ? mb.tag : null,
    geTag: ge ? ge.tag : null,
    psTag: ps ? ps.tag : null,
    ...(tx.invalid ? { txInvalidTag: true } : {}),
    ...(mb?.invalid ? { mbInvalidTag: true } : {}),
    ...(ge?.invalid ? { geInvalidTag: true } : {}),
    ...(ps?.invalid ? { psInvalidTag: true } : {}),
  };
}

export type GlossCellTier = 'tx' | 'mb' | 'ge' | 'ps';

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
  if (tier === 'tx') return joinParts(text.split(/[\s\u0085]+/u)) || '?';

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

/**
 * Applies a hand edit to one morpheme cell, in its written form (`glossCellText`). Editing `mb` or `ge` makes the
 * morpheme a typed gloss, so its `\sn` token becomes `*`; a kept GUID would claim a sense the text no longer
 * shows. Editing `ps` leaves `sn` alone. */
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
  if (field === 'ps') {
    morph.ps = text;
    return;
  }
  if (morph[field] === text) return; // no change: the sense still matches the text
  morph.sn = '*';
  morph[field] = text;
}

/**
 * Applies what a person typed or pasted into an `mb` cell (R-L2-13): a `-` or `=` between two pieces divides
 * the morpheme. The first piece keeps the gloss and category, each new one gets `?`, and all of them `*` as
 * sense. Without such a mark it is `editMorphCell`, which a picked form always uses.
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
  const added = pieces.slice(1).map(
    (): GlossMorpheme => ({
      mb: '?',
      ge: '?',
      ...(model.hasPs ? { ps: '?' } : {}),
      ...(model.hasSn ? { sn: '*' } : {}),
    }),
  );
  word.morphs.splice(morphIdx + 1, 0, ...added);
  if (model.hasSn) morph.sn = '*';
  pieces.forEach((piece, i) => {
    word.morphs[morphIdx + i].mb = glossCellText('mb', piece, morphEdges(model, wordIdx, morphIdx + i));
  });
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
 * invalid token. Call it after the pick's `mb`/`ge` edits, which reset the token to `*`.
 */
export function setMorphSense(model: GlossModel, wordIdx: number, morphIdx: number, guid: string | undefined): void {
  const morph = model.words[wordIdx]?.morphs[morphIdx];
  if (!morph) return;
  const token = guid !== undefined && isSenseGuid(guid) ? guid : '*';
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

/**
 * Serializes a `GlossModel` back to cleanly space-padded `\tx` / `\mb` / `\ge` / `\ps` /
 * `\lt` / `\ft` / `\nt` lines preserving exact tier markers and `-<tag>` suffixes.
 */
export function serializeGlossTiers(model: GlossModel): string {
  const prefixes: string[] = [];
  const activeSingle: SingleTierMarker[] =
    model.tierOrder.length > 0
      ? model.tierOrder
      : model.hasMorphemes
        ? [
            'tx',
            'mb',
            'ge',
            ...(model.hasPs ? (['ps'] as const) : []),
            ...(model.hasSn ? (['sn'] as const) : []),
          ]
        : ['tx'];

  const tagForSingle = (mk: SingleTierMarker): string | null => {
    switch (mk) {
      case 'tx':
        return model.txTag;
      case 'mb':
        return model.mbTag;
      case 'ge':
        return model.geTag;
      case 'ps':
        return model.psTag;
      case 'sn':
        return null; // \sn takes no language suffix
    }
  };

  for (const mk of activeSingle) {
    if ((mk === 'mb' || mk === 'ge') && !model.hasMorphemes) continue;
    if (mk === 'ps' && (!model.hasMorphemes || !model.hasPs)) continue;
    if (mk === 'sn' && (!model.hasMorphemes || !model.hasSn)) continue;
    prefixes.push(tierPrefix(mk, tagForSingle(mk)));
  }
  for (const ft of model.freeTiers) {
    prefixes.push(tierPrefix(ft.marker, ft.tag));
  }

  const maxPrefix = prefixes.reduce((max, p) => Math.max(max, p.length), 0);
  const bodyCol = maxPrefix + 2;

  const txTokens: string[] = [];
  const mbWordTokens: string[][] = [];
  const geWordTokens: string[][] = [];
  const psWordTokens: string[][] = [];
  const wordWidths: number[] = [];
  const morphColWidths: number[][] = [];

  for (const [wordIdx, w] of model.words.entries()) {
    const txTok = glossCellText('tx', w.tx);
    txTokens.push(txTok);

    if (model.hasMorphemes) {
      const mList = wordTokens(model, wordIdx, 'mb');
      const gList = wordTokens(model, wordIdx, 'ge');
      const pList = model.hasPs ? wordTokens(model, wordIdx, 'ps') : [];

      mbWordTokens.push(mList);
      geWordTokens.push(gList);
      if (model.hasPs) psWordTokens.push(pList);

      const cols: number[] = [];
      for (let j = 0; j < mList.length; j++) {
        cols.push(Math.max(mList[j].length, gList[j].length, model.hasPs ? pList[j].length : 0));
      }
      morphColWidths.push(cols);

      const morphSpan = cols.reduce((sum, c) => sum + c, 0) + Math.max(0, cols.length - 1);
      wordWidths.push(Math.max(txTok.length, morphSpan));
    }
  }

  const formatMorphLine = (words: readonly string[][]): string => {
    const out: string[] = [];
    for (let i = 0; i < words.length; i++) {
      const toks = words[i];
      const cols = morphColWidths[i];
      const isLastWord = i === words.length - 1;
      const parts: string[] = [];
      let used = 0;
      for (let j = 0; j < toks.length; j++) {
        const isLastMorph = j === toks.length - 1;
        if (isLastWord && isLastMorph) {
          parts.push(toks[j]);
        } else {
          const padded = toks[j].padEnd(cols[j]);
          parts.push(padded);
          used += cols[j];
          if (!isLastMorph) used += 1;
        }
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

  const formatTxLine = (): string => {
    if (!model.hasMorphemes) {
      return txTokens.join(' ');
    }
    const out: string[] = [];
    for (let i = 0; i < txTokens.length; i++) {
      const isLast = i === txTokens.length - 1;
      out.push(isLast ? txTokens[i] : txTokens[i].padEnd(wordWidths[i] + 2));
    }
    return out.join('');
  };

  const lines: string[] = [];
  for (const mk of activeSingle) {
    if ((mk === 'mb' || mk === 'ge') && !model.hasMorphemes) continue;
    if (mk === 'ps' && (!model.hasMorphemes || !model.hasPs)) continue;
    if (mk === 'sn' && (!model.hasMorphemes || !model.hasSn)) continue;
    const prefix = tierPrefix(mk, tagForSingle(mk)).padEnd(bodyCol);
    let body = '';
    if (mk === 'tx') body = formatTxLine();
    else if (mk === 'mb') body = formatMorphLine(mbWordTokens);
    else if (mk === 'ge') body = formatMorphLine(geWordTokens);
    else if (mk === 'ps') body = formatMorphLine(psWordTokens);
    else if (mk === 'sn') body = model.words.flatMap((w) => w.morphs.map((m) => m.sn?.trim() || '*')).join(' ');
    lines.push(`${prefix}${body}`);
  }

  for (const ft of model.freeTiers) {
    const prefix = tierPrefix(ft.marker, ft.tag).padEnd(bodyCol);
    lines.push(`${prefix}${ft.text.replace(/\s+$/, '')}`);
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
    if (!model.hasMorphemes) continue;
    if (read.morphs.length !== word.morphs.length) return differs;
    for (const field of model.hasPs ? (['mb', 'ge', 'ps'] as const) : (['mb', 'ge'] as const)) {
      const written = wordTokens(model, i, field);
      if (written.some((token, j) => read.morphs[j][field] !== token)) return differs;
    }
    if (model.hasSn && word.morphs.some((m, j) => read.morphs[j].sn !== (m.sn?.trim() || '*'))) return differs;
  }
  if (model.freeTiers.some((ft, i) => back.freeTiers[i].text !== ft.text.trim())) return differs;
  return { ok: true, raw };
}
