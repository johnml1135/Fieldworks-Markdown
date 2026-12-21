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
const isSep = (c: string): boolean => c === '-' || c === '=';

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

/**
 * Applies a hand edit to one morpheme cell. Editing `mb` or `ge` makes the morpheme a typed gloss, so its
 * `\sn` token becomes `*`; a kept GUID would claim a sense the text no longer shows. Editing `ps` leaves `sn`
 * alone. */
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
  if (field === 'ps') {
    morph.ps = value;
    return;
  }
  if (morph[field] === value) return; // no change: the sense still matches the text
  morph.sn = '*';
  morph[field] = value;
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

/** Ensures morphemes in a multi-morpheme word remain joined under Leipzig rule 2. */
function normalizeWordTokens(rawTokens: readonly string[]): string[] {
  const cleaned = rawTokens.map((t) => {
    const trimmed = t.trim().replace(/\s+/g, '');
    return trimmed.length > 0 ? trimmed : '?';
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

  for (const w of model.words) {
    const txTok = w.tx.trim().replace(/\s+/g, '') || '?';
    txTokens.push(txTok);

    if (model.hasMorphemes) {
      const mList = normalizeWordTokens(w.morphs.map((m) => m.mb));
      const gList = normalizeWordTokens(w.morphs.map((m) => m.ge));
      const pList = model.hasPs ? normalizeWordTokens(w.morphs.map((m) => m.ps ?? '?')) : [];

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
