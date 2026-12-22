// Writes fixtures/<id>/expected-runs.json from the built reader. Review the diff before committing it.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { readBlock, readContext } from '../dist/esm/runs.js';

const fixtures = new URL('../../../fixtures/', import.meta.url);
for (const id of readdirSync(fixtures)) {
  const dir = new URL(`${id}/`, fixtures);
  if (!statSync(new URL(id, fixtures)).isDirectory()) continue;
  const src = readFileSync(new URL('input.md', dir), 'utf8');
  const { runs } = readBlock(src, { context: readContext(src, { fwmd: true }), offset: 0 });
  const lines = runs.map((r) => '  ' + JSON.stringify(r));
  writeFileSync(new URL('expected-runs.json', dir), runs.length ? `[\n${lines.join(',\n')}\n]\n` : '[]\n');
}
