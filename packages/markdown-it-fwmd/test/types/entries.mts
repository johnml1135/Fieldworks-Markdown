// Compiled, not run: every published entry, as an ES module sees its types.
import fwmd, { check, parseFrontMatter } from 'markdown-it-fwmd';
import { resolveWritingSystem } from 'markdown-it-fwmd/ws';
import { check as check2, Diagnostic } from 'markdown-it-fwmd/check';
import { parseGloss, Tier } from 'markdown-it-fwmd/gloss';
import { advanceDivs, canSkipFindCuts, readBlock, readContext, readDefinitions, Run, updateCuts } from 'markdown-it-fwmd/runs';
import MarkdownIt from 'markdown-it';

const context = readContext('a');
const at = { context, offset: 0 };
const runs: Run[] = readBlock('a', { ...at, ...advanceDivs('', at), definitions: readDefinitions('a', at) }).runs;
const skip: boolean = canSkipFindCuts('alpha', 'axlpha', { offset: 0, bodyStart: context.bodyStart });
const cuts = updateCuts('alpha', [], 'axlpha', at);
const cutsFromNull = updateCuts('alpha', null, 'axlpha', at);
const tier: Tier = { marker: 'tx', tag: null, invalid: false, text: '', line: 1, where: { fence: true } };
const found: Diagnostic[] = [...check('a'), ...check2('a')];
new MarkdownIt().use(fwmd);
export { cuts, cutsFromNull, found, parseFrontMatter, parseGloss, resolveWritingSystem, runs, skip, tier };
