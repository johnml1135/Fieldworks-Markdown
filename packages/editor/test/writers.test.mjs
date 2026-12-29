// Validates the shared writers/ fixture suite (#266 Slice 3).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { JSDOM } from 'jsdom';

import { parseGlossTiers, serializeGlossTiers } from '@fwmd/editor';
import { check } from 'markdown-it-fwmd/check';

const writersDir = resolve(import.meta.dirname, '../../../writers');
const fwdataPath = join(writersDir, 'project.fwdata');
const fwmdFiles = readdirSync(writersDir)
  .filter((f) => f.endsWith('.fw.md'))
  .sort();

const MISSING_GUID_ALLOWLIST = new Set([
  // Deliberate missing-object link target in 08-guide-links.fw.md
  '00000000-0000-4000-8000-00000000dead',
]);

// Stock CmAgentEvaluation GUIDs from liblcm NewLangProj.fwdata
const USER_APPROVES = '8caa11bb-cac4-4836-a081-1666245106b9';
const PARSER_APPROVES = 'fe84db44-36f3-4d77-b7bd-4b0f5e6200f1';

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const GLOSS_FENCE_RE = /^```\{\.gloss([^}\n]*)\}\n([\s\S]*?)\n```$/gm;
const MORPH_CLASSES = new Set(['MoStemAllomorph', 'MoAffixAllomorph']);
const MSA_CLASSES = new Set(['MoStemMsa', 'MoInflAffMsa', 'MoDerivAffMsa']);

const dotSpaces = (s) => s.trim().replace(/\s+/g, '.');
const stripEdgeMarks = (s) => s.replace(/^[-=]+|[-=]+$/g, '');

function parseFrontMatterDefaults(content) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(content);
  if (!m) return {};
  const vernacular = /^vernacular:\s*(\S+)\s*$/m.exec(m[1])?.[1];
  const analysis = /^analysis:\s*(\S+)\s*$/m.exec(m[1])?.[1];
  return { ...(vernacular ? { vernacular } : {}), ...(analysis ? { analysis } : {}) };
}

function loadProject() {
  const xml = readFileSync(fwdataPath, 'utf8');
  const dom = new JSDOM('');
  const doc = new dom.window.DOMParser().parseFromString(xml, 'application/xml');
  const parseErr = doc.querySelector('parsererror');
  assert.equal(parseErr, null, `project.fwdata XML parse error: ${parseErr?.textContent}`);

  const root = doc.documentElement;
  assert.equal(root.tagName, 'languageproject');
  assert.equal(root.getAttribute('version'), '7000072');

  const byGuid = new Map();
  const rts = [...root.querySelectorAll(':scope > rt')];
  for (const rt of rts) {
    const guid = rt.getAttribute('guid');
    const cls = rt.getAttribute('class');
    assert.ok(guid && GUID_RE.test(guid), `invalid or non-lowercase rt guid: ${guid}`);
    assert.ok(cls, `missing class attribute on rt ${guid}`);
    assert.equal(byGuid.has(guid), false, `duplicate rt guid: ${guid}`);
    byGuid.set(guid, { cls, el: rt });
  }

  for (const rt of rts) {
    const rtGuid = rt.getAttribute('guid');
    const owner = rt.getAttribute('ownerguid');
    if (owner) assert.ok(byGuid.has(owner), `dangling ownerguid ${owner} on ${rtGuid}`);
    for (const o of rt.querySelectorAll('objsur')) {
      const target = o.getAttribute('guid');
      assert.ok(target && byGuid.has(target), `dangling objsur ${target} on ${rtGuid}`);
      if (o.getAttribute('t') === 'o') {
        assert.equal(
          byGuid.get(target).el.getAttribute('ownerguid'),
          rtGuid,
          `t="o" ownership mismatch: ${rtGuid} owns ${target}`,
        );
      }
    }
  }

  // Verify StTxtPara.BeginOffset values match segment boundaries.
  for (const rt of rts) {
    if (rt.getAttribute('class') !== 'StTxtPara') continue;
    const contents = rt.querySelector('Contents > Str > Run')?.textContent ?? '';
    const segGuids = [...rt.querySelectorAll('Segments > objsur')].map((o) => o.getAttribute('guid'));
    let prev = -1;
    for (const [i, sg] of segGuids.entries()) {
      const bo = Number(byGuid.get(sg).el.querySelector('BeginOffset')?.getAttribute('val'));
      assert.ok(Number.isInteger(bo) && bo >= 0 && bo < contents.length, `bad BeginOffset ${bo} on ${sg}`);
      if (i > 0) {
        assert.ok(bo > prev, `non-increasing BeginOffset ${bo} <= ${prev} on ${sg}`);
        assert.equal(contents[bo - 1], ' ', `expected space before segment ${sg}`);
      }
      prev = bo;
    }
  }

  return { xml, byGuid };
}

function assertGuidClass(byGuid, guid, expectedClasses, context, allowMissing = false) {
  assert.ok(GUID_RE.test(guid), `${context}: invalid GUID ${guid}`);
  const entry = byGuid.get(guid);
  if (!entry) {
    if (allowMissing && MISSING_GUID_ALLOWLIST.has(guid)) return;
    assert.fail(`${context}: GUID ${guid} not found in project.fwdata`);
  }
  assert.ok(
    expectedClasses.has(entry.cls),
    `${context}: GUID ${guid} has class ${entry.cls}, expected one of ${[...expectedClasses].join(', ')}`,
  );
}

function auniText(el, prop, ws = 'en') {
  return el.querySelector(`${prop} > AUni[ws="${ws}"]`)?.textContent ?? null;
}

function expectedGlossForBundle(byGuid, morphEl, senseEl, inflTypeGuid) {
  if (!senseEl) return '?';
  const base = auniText(senseEl, 'Gloss', 'en');
  if (base === null) return '?';
  let prepend = '';
  let append = '';
  if (inflTypeGuid && byGuid.has(inflTypeGuid)) {
    const it = byGuid.get(inflTypeGuid);
    if (it.cls === 'LexEntryInflType') {
      prepend = auniText(it.el, 'GlossPrepend', 'en') ?? '';
      append = auniText(it.el, 'GlossAppend', 'en') ?? '';
    }
  } else if (morphEl) {
    const variantEntryGuid = morphEl.getAttribute('ownerguid');
    const senseEntryGuid = senseEl.getAttribute('ownerguid');
    if (variantEntryGuid && senseEntryGuid && variantEntryGuid !== senseEntryGuid) {
      const variantEntry = byGuid.get(variantEntryGuid)?.el;
      for (const er of variantEntry?.querySelectorAll('EntryRefs > objsur') ?? []) {
        const erEl = byGuid.get(er.getAttribute('guid'))?.el;
        const comps = [...(erEl?.querySelectorAll('ComponentLexemes > objsur') ?? [])].map((o) => o.getAttribute('guid'));
        if (!comps.includes(senseEntryGuid)) continue;
        for (const vt of erEl?.querySelectorAll('VariantEntryTypes > objsur') ?? []) {
          const vtEntry = byGuid.get(vt.getAttribute('guid'));
          if (vtEntry?.cls === 'LexEntryInflType') {
            prepend += auniText(vtEntry.el, 'GlossPrepend', 'en') ?? '';
            append += auniText(vtEntry.el, 'GlossAppend', 'en') ?? '';
          }
        }
      }
    }
  }
  return dotSpaces(`${prepend}${base}${append}`);
}

function wfFormText(el) {
  return el.querySelector('Form > AUni')?.textContent ?? null;
}

function assertBlockMatchesProject(byGuid, where, segGuid, parsed) {
  const segEl = byGuid.get(segGuid).el;
  const segRefs = [...segEl.querySelectorAll('Analyses > objsur')].map((o) => o.getAttribute('guid'));
  assert.equal(parsed.words.length, segRefs.length, `${where}: word count must match Segment.Analyses`);

  for (const [i, w] of parsed.words.entries()) {
    const refGuid = segRefs[i];
    const ref = byGuid.get(refGuid);
    assert.ok(ref, `${where} word[${i}]: Segment.Analyses ref ${refGuid} missing`);

    if (!parsed.hasAp) {
      assert.ok(
        ref.cls === 'WfiWordform' || ref.cls === 'PunctuationForm',
        `${where} word[${i}]: segment without \\ap should reference unanalysed wordform/punct, got ${ref.cls}`,
      );
      if (ref.cls === 'WfiWordform') {
        assert.equal(w.tx.toLowerCase(), dotSpaces(wfFormText(ref.el) ?? '').toLowerCase(), `${where} word[${i}]: \\tx mismatch`);
      } else {
        assert.equal(w.tx, ref.el.querySelector('Form > Str > Run')?.textContent, `${where} word[${i}]: punctuation \\tx mismatch`);
      }
      continue;
    }

    if (w.ap === '*') {
      assert.equal(ref.cls, 'PunctuationForm', `${where} word[${i}]: expected PunctuationForm for ap=*`);
      assert.equal(w.wa, '*', `${where} word[${i}]: expected wa=* for punctuation`);
      const punctForm = ref.el.querySelector('Form > Str > Run')?.textContent;
      assert.equal(w.tx, punctForm, `${where} word[${i}]: punctuation tx mismatch`);
      for (const m of w.morphs) {
        assert.equal(m.am, '*', `${where} word[${i}]: expected am=* for punctuation`);
        assert.equal(m.ms, '*', `${where} word[${i}]: expected ms=* for punctuation`);
        assert.equal(m.sn, '*', `${where} word[${i}]: expected sn=* for punctuation`);
      }
      continue;
    }

    if (w.ap === 'none') {
      assert.equal(ref.cls, 'WfiWordform', `${where} word[${i}]: expected WfiWordform for ap=none`);
      assert.equal(w.wa, '*', `${where} word[${i}]: expected wa=* for unanalysed word`);
      assert.equal(w.tx.toLowerCase(), dotSpaces(wfFormText(ref.el) ?? '').toLowerCase(), `${where} word[${i}]: \\tx mismatch`);
      continue;
    }

    const waEl = ref.cls === 'WfiGloss' ? byGuid.get(ref.el.getAttribute('ownerguid'))?.el : ref.el;
    assert.equal(ref.cls === 'WfiGloss' || ref.cls === 'WfiAnalysis', true, `${where} word[${i}]: unexpected ref class ${ref.cls}`);
    assert.equal(waEl?.getAttribute('guid'), w.wa, `${where} word[${i}]: \\wa does not match Segment.Analyses`);
    const wfEl = byGuid.get(waEl.getAttribute('ownerguid'))?.el;
    assert.equal(w.tx.toLowerCase(), dotSpaces(wfFormText(wfEl) ?? '').toLowerCase(), `${where} word[${i}]: \\tx mismatch`);

    // Check \ap against CmAgentEvaluation ownership
    const evals = new Set([...waEl.querySelectorAll('Evaluations > objsur')].map((o) => o.getAttribute('guid')));
    const expectedAp = evals.has(USER_APPROVES) ? 'approved' : evals.has(PARSER_APPROVES) ? 'parser' : 'unapproved';
    assert.equal(w.ap, expectedAp, `${where} word[${i}]: \\ap mismatch`);

    // Check \wg against WfiGloss.Form (R-L2-13 space -> '.')
    if (parsed.hasWg) {
      const expectedWg = ref.cls === 'WfiGloss' ? dotSpaces(auniText(ref.el, 'Form', 'en') ?? '') : '?';
      assert.equal(w.wg, expectedWg, `${where} word[${i}]: \\wg mismatch`);
    }

    // Check \wc against WfiAnalysis.Category -> PartOfSpeech.Abbreviation
    if (parsed.hasWc) {
      const catGuid = waEl.querySelector('Category > objsur')?.getAttribute('guid');
      const expectedWc = catGuid ? dotSpaces(auniText(byGuid.get(catGuid).el, 'Abbreviation', 'en') ?? '') : '?';
      assert.equal(w.wc, expectedWc, `${where} word[${i}]: \\wc mismatch`);
    }

    // Check morph bundles against \am, \ms, \sn, and \ge
    const bundleGuids = [...waEl.querySelectorAll('MorphBundles > objsur')].map((o) => o.getAttribute('guid'));
    assert.equal(w.morphs.length, bundleGuids.length, `${where} word[${i}]: morph count mismatch`);
    for (const [j, m] of w.morphs.entries()) {
      const bEl = byGuid.get(bundleGuids[j]).el;
      const bAm = bEl.querySelector('Morph > objsur')?.getAttribute('guid') ?? '*';
      const bMs = bEl.querySelector('Msa > objsur')?.getAttribute('guid') ?? '*';
      const bSn = bEl.querySelector('Sense > objsur')?.getAttribute('guid') ?? '*';
      const bIt = bEl.querySelector('InflType > objsur')?.getAttribute('guid') ?? null;
      assert.equal(m.am, bAm, `${where} word[${i}] morph[${j}]: \\am mismatch`);
      assert.equal(m.ms, bMs, `${where} word[${i}] morph[${j}]: \\ms mismatch`);
      assert.equal(m.sn, bSn, `${where} word[${i}] morph[${j}]: \\sn mismatch`);

      const morphEl = bAm === '*' ? null : byGuid.get(bAm).el;
      const senseEl = bSn === '*' ? null : byGuid.get(bSn).el;
      const expectedGe = expectedGlossForBundle(byGuid, morphEl, senseEl, bIt);
      assert.equal(stripEdgeMarks(m.ge), expectedGe, `${where} word[${i}] morph[${j}]: \\ge mismatch`);
    }
  }
}

describe('writers/ shared project and fixtures', () => {
  const { xml, byGuid } = loadProject();

  test('project.fwdata is LF-only, NFC-normalized, valid 7000072 XML with unique rt GUIDs and consistent ownership', () => {
    assert.equal(xml.includes('\r'), false, 'project.fwdata must be LF-only');
    assert.equal(xml, xml.normalize('NFC'), 'project.fwdata must be NFC-normalized');
    assert.ok(fwmdFiles.length >= 8, `expected at least 8 .fw.md cases, got ${fwmdFiles.length}`);
    assert.ok(byGuid.size > 100, `expected populated project, got ${byGuid.size} rt elements`);
  });

  for (const file of fwmdFiles) {
    test(`${file}: LF, NFC, clean check(), canonical gloss round-trip, valid GUIDs, and semantic match`, () => {
      const content = readFileSync(join(writersDir, file), 'utf8');
      assert.equal(content.includes('\r'), false, `${file} must be LF-only`);
      assert.equal(content, content.normalize('NFC'), `${file} must be NFC-normalized`);

      const diagnostics = check(content);
      assert.deepEqual(diagnostics, [], `${file} check() diagnostics:\n${JSON.stringify(diagnostics, null, 2)}`);

      const defaults = parseFrontMatterDefaults(content);
      const blocks = [...content.matchAll(GLOSS_FENCE_RE)];
      for (const [idx, m] of blocks.entries()) {
        const attrs = m[1];
        const body = m[2];
        const where = `${file}#gloss[${idx}]`;

        const guidMatch = /\bguid=([^\s}]+)/.exec(attrs);
        assert.ok(guidMatch, `${where}: missing fence guid=`);
        const segGuid = guidMatch[1];
        assertGuidClass(byGuid, segGuid, new Set(['Segment']), `${where} fence guid`);

        const parsed = parseGlossTiers(body, defaults);
        assert.equal(parsed.ok, true, `${where}: parseGlossTiers failed: ${parsed.ok ? '' : parsed.message}`);
        const serialized = serializeGlossTiers(parsed);
        assert.equal(serialized, body, `${where}: gloss block is not in canonical serialized form`);

        if (parsed.hasWa) {
          for (const w of parsed.words) {
            if (w.wa && w.wa !== '*') assertGuidClass(byGuid, w.wa, new Set(['WfiAnalysis']), `${where} \\wa`);
          }
        }
        if (parsed.hasAm) {
          for (const w of parsed.words) {
            for (const mr of w.morphs) {
              if (mr.am && mr.am !== '*') assertGuidClass(byGuid, mr.am, MORPH_CLASSES, `${where} \\am`);
            }
          }
        }
        if (parsed.hasMs) {
          for (const w of parsed.words) {
            for (const mr of w.morphs) {
              if (mr.ms && mr.ms !== '*') assertGuidClass(byGuid, mr.ms, MSA_CLASSES, `${where} \\ms`);
            }
          }
        }
        if (parsed.hasSn) {
          for (const w of parsed.words) {
            for (const mr of w.morphs) {
              if (mr.sn && mr.sn !== '*') assertGuidClass(byGuid, mr.sn, new Set(['LexSense']), `${where} \\sn`);
            }
          }
        }

        assertBlockMatchesProject(byGuid, where, segGuid, parsed);
      }

      // Check L3 links: /objects/<guid> and { ... guid=<guid> }
      const allowMissing = file === '08-guide-links.fw.md';
      for (const m of content.matchAll(/\]\(\/objects\/([^)\s]+)\)/g)) {
        assertGuidClass(
          byGuid,
          m[1],
          new Set(['WfiAnalysis', 'LexSense', 'Segment', 'LexEntry']),
          `${file} /objects/ link`,
          allowMissing,
        );
      }
      for (const m of content.matchAll(/\]\([^)\s]+\)\{[^}]*\bguid=([^\s}]+)[^}]*\}/g)) {
        const expected = m[0].includes('.example') ? new Set(['Segment']) : new Set(['LexSense']);
        assertGuidClass(byGuid, m[1], expected, `${file} link guid=`, allowMissing);
      }
    });
  }
});
