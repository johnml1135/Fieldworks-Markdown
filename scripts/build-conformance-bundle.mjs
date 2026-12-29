#!/usr/bin/env node
// Builds or checks conformance/bundle.json from fixtures/ and spec/fwmd.md.
// Usage:
//   node scripts/build-conformance-bundle.mjs          write conformance/bundle.json
//   node scripts/build-conformance-bundle.mjs --check  exit 1 if conformance/bundle.json is missing or stale
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const fixturesDir = join(root, 'fixtures');
const specPath = join(root, 'spec', 'fwmd.md');
const outPath = join(root, 'conformance', 'bundle.json');

const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function readSpecVersion() {
  const firstLine = readFileSync(specPath, 'utf8').split(/\r?\n/, 1)[0];
  const m = /^# FWMD specification \(([^)]+)\)$/.exec(firstLine);
  if (!m) throw new Error(`Cannot read specVersion from ${specPath}: ${JSON.stringify(firstLine)}`);
  return m[1];
}

function parseStatusYaml(text) {
  const out = new Map();
  let current = null;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (raw === '' || raw.startsWith('#')) continue;
    const top = /^([a-z0-9-]+):$/.exec(raw);
    if (top) {
      current = {};
      out.set(top[1], current);
      continue;
    }
    const entry = /^  ([a-z0-9-]+): (pass|xfail|untested)(?: #.*)?$/.exec(raw);
    if (entry && current) {
      current[entry[1]] = entry[2];
      continue;
    }
    throw new Error(`Unexpected line ${i + 1} in fixtures/status.yaml: ${JSON.stringify(raw)}`);
  }
  return out;
}

function sortedObject(obj) {
  const out = {};
  for (const k of Object.keys(obj).sort(byCodeUnit)) out[k] = obj[k];
  return out;
}

export function buildBundle() {
  const specVersion = readSpecVersion();
  const statusMap = parseStatusYaml(readFileSync(join(fixturesDir, 'status.yaml'), 'utf8'));
  const ids = readdirSync(fixturesDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort(byCodeUnit);

  const fixtures = ids.map((id) => {
    const dir = join(fixturesDir, id);
    const levelMatch = /^(l[0-3])-/.exec(id);
    if (!levelMatch) throw new Error(`Fixture id does not start with l0-/l1-/l2-/l3-: ${id}`);
    const inputPath = join(dir, 'input.md');
    if (!existsSync(inputPath)) throw new Error(`Missing input.md in fixture ${id}`);

    const entry = {
      id,
      level: levelMatch[1],
      markdown: readFileSync(inputPath, 'utf8'),
    };
    const htmlPath = join(dir, 'expected.html');
    if (existsSync(htmlPath)) entry.expectedHtml = readFileSync(htmlPath, 'utf8');
    const errorsPath = join(dir, 'expected-errors.json');
    if (existsSync(errorsPath)) entry.expectedDiagnostics = JSON.parse(readFileSync(errorsPath, 'utf8'));
    const runsPath = join(dir, 'expected-runs.json');
    if (existsSync(runsPath)) entry.expectedRuns = JSON.parse(readFileSync(runsPath, 'utf8'));
    const status = statusMap.get(id);
    if (status) entry.status = sortedObject(status);
    return entry;
  });

  return {
    schemaVersion: 1,
    specVersion,
    fixtureCount: fixtures.length,
    fixtures,
  };
}

export function formatBundle(bundle) {
  return [
    '{',
    `  "schemaVersion": ${JSON.stringify(bundle.schemaVersion)},`,
    `  "specVersion": ${JSON.stringify(bundle.specVersion)},`,
    `  "fixtureCount": ${bundle.fixtureCount},`,
    '  "fixtures": [',
    ...bundle.fixtures.map((f, i) => `    ${JSON.stringify(f)}${i + 1 < bundle.fixtures.length ? ',' : ''}`),
    '  ]',
    '}',
    '',
  ].join('\n');
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename);
if (isMain) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== '--check')) {
    process.stderr.write('usage: node scripts/build-conformance-bundle.mjs [--check]\n');
    process.exit(2);
  }
  const expected = formatBundle(buildBundle());
  if (args[0] === '--check') {
    if (!existsSync(outPath)) {
      process.stderr.write('conformance/bundle.json is missing; run: node scripts/build-conformance-bundle.mjs\n');
      process.exit(1);
    }
    const actual = readFileSync(outPath, 'utf8');
    if (actual !== expected) {
      process.stderr.write('conformance/bundle.json is out of date; run: node scripts/build-conformance-bundle.mjs\n');
      process.exit(1);
    }
  } else {
    writeFileSync(outPath, expected, 'utf8');
    process.stdout.write(`Wrote ${outPath} (${Buffer.byteLength(expected, 'utf8')} bytes)\n`);
  }
}
