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

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const GLOSS_FENCE_RE = /^```\{\.gloss([^}\n]*)\}\n([\s\S]*?)\n```$/gm;
const MORPH_CLASSES = new Set(['MoStemAllomorph', 'MoAffixAllomorph']);
const MSA_CLASSES = new Set(['MoStemMsa', 'MoInflAffMsa', 'MoDerivAffMsa']);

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
    const owner = rt.getAttribute('ownerguid');
    if (owner) assert.ok(byGuid.has(owner), `dangling ownerguid ${owner} on ${rt.getAttribute('guid')}`);
    for (const o of rt.querySelectorAll('objsur')) {
      const target = o.getAttribute('guid');
      assert.ok(target && byGuid.has(target), `dangling objsur ${target} on ${rt.getAttribute('guid')}`);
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

describe('writers/ shared project and fixtures', () => {
  const { xml, byGuid } = loadProject();

  test('project.fwdata is LF-only, NFC-normalized, valid 7000072 XML with unique rt GUIDs and no dangling refs', () => {
    assert.equal(xml.includes('\r'), false, 'project.fwdata must be LF-only');
    assert.equal(xml, xml.normalize('NFC'), 'project.fwdata must be NFC-normalized');
    assert.ok(fwmdFiles.length >= 8, `expected at least 8 .fw.md cases, got ${fwmdFiles.length}`);
    assert.ok(byGuid.size > 100, `expected populated project, got ${byGuid.size} rt elements`);
  });

  for (const file of fwmdFiles) {
    test(`${file}: LF, NFC, clean check(), canonical gloss round-trip, and valid GUID references`, () => {
      const content = readFileSync(join(writersDir, file), 'utf8');
      assert.equal(content.includes('\r'), false, `${file} must be LF-only`);
      assert.equal(content, content.normalize('NFC'), `${file} must be NFC-normalized`);

      const diagnostics = check(content);
      assert.deepEqual(diagnostics, [], `${file} check() diagnostics:\n${JSON.stringify(diagnostics, null, 2)}`);

      const blocks = [...content.matchAll(GLOSS_FENCE_RE)];
      for (const [idx, m] of blocks.entries()) {
        const attrs = m[1];
        const body = m[2];
        const where = `${file}#gloss[${idx}]`;

        const guidMatch = /\bguid=([^\s}]+)/.exec(attrs);
        assert.ok(guidMatch, `${where}: missing fence guid=`);
        assertGuidClass(byGuid, guidMatch[1], new Set(['Segment']), `${where} fence guid`);

        const parsed = parseGlossTiers(body, { vernacular: 'qaa-x-tst', analysis: 'en' });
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
        const expected = m[0].includes('.example') ? new Set(['Segment']) : new Set(['LexSense', 'LexEntry']);
        assertGuidClass(byGuid, m[1], expected, `${file} link guid=`, allowMissing);
      }
    });
  }
});
