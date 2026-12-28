// Random orders of typing, delivery, applying and outside edits: the editor and the file end up equal, outside edits
// survive and no text is damaged (#244). A failure names its seed; FWMD_FUZZ_FROM=<seed> FWMD_FUZZ_SEEDS=1 reruns it,
// and a larger FWMD_FUZZ_SEEDS searches further.
import assert from 'node:assert/strict';
import test from 'node:test';
import { twoSides } from './_two-sides.mjs';

const T = '---\nfwmd: 1\n---\n\nAlpha one.\n\nBravo two.\n\n```mermaid\ngraph\n```\n';
const FROM = Number(process.env.FWMD_FUZZ_FROM ?? 1);
const SEEDS = Number(process.env.FWMD_FUZZ_SEEDS ?? 8);

const common = ['type', 'type', 'type', 'host', 'host', 'host', 'web', 'web', 'apply', 'timer', 'timer', 'remount'];
const MODES = {
  quiet: [...common, 'erase', 'save'],
  undo: [...common, 'undo', 'redo'],
  host: [...common, 'erase', 'save', 'outside', 'outside', 'refuse'],
};

/** What is wrong after one random run, and the run itself; nothing wrong gives an empty list. */
function run(ops, seed) {
  let state = (seed * 7919 + 13) % 2147483647;
  const pick = (list) => list[Math.floor(((state = (state * 48271) % 2147483647) / 2147483647) * list.length)];
  return twoSides(T, async (s) => {
    const typed = [];
    const erased = [];
    const outside = [];
    const saves = [];
    const trace = [];
    let n = 0;
    let undone = false;
    for (let i = 0; i < 30; i++) {
      let op = pick(ops);
      if (op === 'type') {
        const after = pick(['Alpha', 'one', 'Bravo', 'two']);
        const token = `q${seed}x${n++}z`;
        if (s.type(` ${token}`, after)) typed.push({ token, after });
        op = `type ${token} after ${after}`;
      } else if (op === 'erase') {
        const last = typed.at(-1);
        if (last && s.editor.getText().includes(`${last.after} ${last.token}`)) {
          s.type('', last.after, last.token.length + 1);
          erased.push(typed.pop());
          op = `erase ${last.token}`;
        }
      } else if (op === 'host') await s.host();
      else if (op === 'web') await s.web();
      else if (op === 'apply') await s.settleApply();
      else if (op === 'refuse') await s.settleApply({ refuse: true });
      else if (op === 'timer') await s.timer();
      else if (op === 'remount') s.changeLanguages();
      else if (op === 'save') saves.push(s.save());
      else if (op === 'undo') undone = s.undo() || undone;
      else if (op === 'redo') s.redo();
      else if (op === 'outside') {
        const token = `H${seed}x${n++}H`;
        outside.push(token);
        await s.outside((t) => t.replace('---\n\n', `---\n\n${token}\n\n`));
        op = `outside ${token}`;
      }
      trace.push(op);
    }
    await s.drain();
    await Promise.all(saves);

    const bad = [];
    const file = s.doc.text;
    if (s.editor.getText() !== file) bad.push('the editor differs from the file');
    if (outside.some((token) => !file.includes(token))) bad.push('an outside edit is gone');
    let rest = file;
    for (const { token } of [...typed, ...erased]) rest = rest.replace(` ${token}`, '');
    for (const token of outside) rest = rest.replace(`${token}\n\n`, '');
    if (rest !== T) bad.push('text is damaged');
    const quiet = !ops.includes('outside');
    if (quiet && !undone && typed.some(({ token }) => !file.includes(token))) bad.push('typing is lost');
    // The host's count of the webview's texts still follows it, or no caret would be published.
    s.carets.length = 0;
    s.type('z', 'Bravo');
    await s.drain();
    if (s.carets.length === 0) bad.push('no caret is published any more');
    return { bad, trace };
  });
}

for (const [mode, ops] of Object.entries(MODES)) {
  test(`random orders, ${mode}`, async () => {
    const counts = {};
    let first;
    for (let seed = FROM; seed < FROM + SEEDS; seed++) {
      const { bad, trace } = await run(ops, seed);
      for (const what of bad) counts[what] = (counts[what] ?? 0) + 1;
      if (bad.length && !first) first = `seed ${seed}: ${bad.join(', ')}\n${trace.join('; ')}`;
    }
    assert.equal(first, undefined, `${mode}, ${SEEDS} seeds from ${FROM}: ${JSON.stringify(counts)}\n${first}`);
  });
}
