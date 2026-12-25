// Draws the README pictures in docs/images from the built extension, in headless Chromium.
//   node scripts/build.mjs vscode && node scripts/capture-pictures.mjs
// CHROME_PATH names the browser. All the text here is made up. editor-current-syntax.png is not redrawn.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '..');
const dist = join(root, 'packages/vscode/dist');
const chrome = process.env.CHROME_PATH ?? 'chromium';
const temp = mkdtempSync(join(tmpdir(), 'fwmd-pictures-'));
const languages = ['writing-systems:', '  seh:', '    name: Sena', '  ar:', '    name: Arabic', '    direction: rtl'];
const doc = (...lines) => `${['---', 'fwmd: 1', 'vernacular: seh', 'analysis: en', ...languages, '---', '', ...lines].join('\n')}\n`;

const SENA = [
  '\\tx  ndapalita         bukhu  izolo      pa    msika   mkulu   kwene',
  '\\mb  nda- pa- lit -a   bukhu  izolo      pa    msika   m- kulu kwene',
  '\\ge  1SG- PST- buy -FV book   yesterday  at    market  3- big  very',
  '\\ps  pro- tns- v -sfx  n      adv        prep  n       cl- adj adv',
  "\\ft  'I bought a book yesterday at the very big market.'",
];
const TAMIL = [
  '\\tx  அதிலிருந்து      ஊரிலிருந்து      வானத்திலிருந்து',
  '\\mb  அத்- -ிலிருந்து   ஊர்- -ிலிருந்து    வானத்த்- -ிலிருந்து',
  '\\ge  that- ABL        village- ABL      sky- ABL',
  '\\ps  dem- case        n- case           n- case',
  "\\ft  'from that, from the village, from the sky'",
];
const gloss = (lines) => ['```{.gloss}', ...lines, '```'];
const analysis = doc(
  '## Tamil Accusative & Ablative Analysis',
  '',
  'The noun உலகத்தை (*world-ACC*) shows oblique stem lengthening before the accusative marker, whereas அதிலிருந்து (*from that*) takes the ablative suffix -ிலிருந்து.',
  '',
  ...gloss(TAMIL),
  '',
  'Other attested forms include இறைவனிடமிருந்து and என்னிடமிருந்து.',
);
const DARK = {
  'editor-background': '#1f1f1f',
  'editor-foreground': '#cccccc',
  'descriptionForeground': '#9d9d9d',
  'panel-border': '#3c3c3c',
  'editorWidget-background': '#262626',
  'editorWidget-border': '#454545',
  'textCodeBlock-background': '#2b2b2b',
  'textLink-foreground': '#4daafc',
  'input-background': '#313131',
  'input-foreground': '#cccccc',
};
const HOVER =
  '<p>parsed (1)</p><p>Word <b>உலகத்தை</b></p><table><tbody>' +
  [
    ['Morphemes', 'உலகம்', 'ை'],
    ['Lex. Entries', 'உலகம்', 'ை-'],
    ['Lex. Gloss', 'world', 'ACC'],
    ['Lex. Gram. Info.', 'n', 'n'],
  ]
    .map((row) => `<tr>${row.map((c) => `<td>${c}</td>`).join('')}</tr>`)
    .join('') +
  '</tbody></table><p><a href="command:vern.open">Open in panel</a></p>';

const PICTURES = [
  {
    name: 'editor-rich-light',
    size: [1080, 780],
    text: doc(
      '::: {.title}',
      '## Case Suffixes and Interlinear Examples',
      ':::',
      '',
      '::: {.description}',
      'In Tamil, the accusative suffix -ை attaches after oblique stem adjustment, as in உலகத்தை (*the world*), while the ablative -ிலிருந்து attaches directly to stems like ஊரிலிருந்து.[^1] Compare Sena [ndapalita]{.v} and Arabic [كِتَابًا]{lang=ar} (*a book*).',
      ':::',
      '',
      ...gloss(SENA),
      '',
      '::: {lang=ar dir=rtl}',
      'تُكْتَبُ هُنَا فِقْرَةٌ بِاللُّغَةِ الْعَرَبِيَّةِ مَعَ دَعْمِ الاتِّجَاهِ مِنَ الْيَمِينِ إِلَى الْيَسَارِ.',
      ':::',
      '',
      '::: {.discussion}',
      'Untouched blocks round-trip byte-for-byte identically to keep Git diffs minimal, while edited spans keep clean Pandoc bracket syntax. {.note}',
      ':::',
      '',
      '[^1]: Field notes collected from central Mozambique speakers.',
    ),
    async act(page) {
      await page.click('[data-fwmd-cell="tx"][data-word="0"]', 0.02);
    },
  },
  {
    name: 'editor-link-bubble',
    size: [1040, 420],
    text: doc(
      '## Cross-References and Links',
      '',
      'See the [FieldWorks Language Explorer](https://software.sil.org/fieldworks/) documentation for writing-system setup.[^1]',
      '',
      'Compare the Sena verb [ndapalita]{.v} (*I bought*) with the Tamil ablative ஊரிலிருந்து.',
      '',
      '[^1]: Links open with Alt+Enter or Ctrl+click (⌘+click on macOS); a plain click edits them.',
    ),
    async act(page) {
      await page.click('.ProseMirror a', 0.4);
      await page.wait(300);
    },
  },
  {
    name: 'editor-dark-hover',
    size: [1080, 540],
    dark: true,
    hover: HOVER,
    text: analysis,
    async act(page) {
      const [x, y] = await page.eval(
        `const p=document.querySelector('.ProseMirror p');const r=document.createRange();const t=p.firstChild;const i=t.data.indexOf('உலகத்தை');r.setStart(t,i);r.setEnd(t,i+7);const b=r.getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2]`,
      );
      await page.mouse('mouseMoved', x, y);
      await page.wait(1500);
    },
  },
  {
    name: 'editor-menu-search',
    size: [1040, 540],
    text: analysis,
    async act(page) {
      await page.click('.ProseMirror p', 0.99);
      await page.key('/', 'Slash', 191, 1);
      await page.send('Input.insertText', { text: 'gloss' });
    },
  },
  {
    name: 'editor-compact-responsive',
    size: [390, 620],
    text: doc(
      '## Past Tense Morphology',
      '',
      'The prefix pa- marks past tense in [ndapalita]{.v} (*I bought*).',
      '',
      ...gloss([
        '\\tx  ndapalita        bukhu  izolo',
        '\\mb  nda- pa- lit -a  bukhu  izolo',
        '\\ge  1SG- PST- buy -FV book  yesterday',
        "\\ft  'I bought a book yesterday.'",
      ]),
      '',
      '| Prefix | Meaning | Example | Gloss |',
      '|---|---|---|---|',
      '| nda- | 1SG subject | ndapalita | I bought |',
      '| pa- | Past tense | ndapalita | I bought |',
    ),
    async act() {},
  },
];

const profile = join(temp, 'profile');
const browser = spawn(
  chrome,
  ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--hide-scrollbars', '--allow-file-access-from-files', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'],
  // HOME holds the fonts a user installed, such as Tamil.
  { env: { PATH: process.env.PATH, HOME: process.env.HOME }, stdio: ['ignore', 'ignore', 'pipe'] },
);
const exited = new Promise((done) => browser.on('exit', done));
const base = await new Promise((done, fail) => {
  let log = '';
  browser.on('error', fail);
  browser.stderr.on('data', (chunk) => {
    log += chunk;
    const found = /DevTools listening on ws:\/\/([^/]+)/.exec(log);
    if (found) done(`http://${found[1]}`);
  });
});

async function open({ size: [width, height], text, dark, hover }) {
  const target = await (await fetch(`${base}/json/new?about:blank`, { method: 'PUT' })).json();
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done) => (socket.onopen = done));
  const waiting = new Map();
  let id = 0;
  socket.onmessage = ({ data }) => {
    const reply = JSON.parse(data);
    waiting.get(reply.id)?.(reply);
  };
  const send = (method, params = {}) =>
    new Promise((done, fail) => {
      waiting.set(++id, (r) => (r.error ? fail(new Error(r.error.message)) : done(r.result)));
      socket.send(JSON.stringify({ id, method, params }));
    });
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const evaluate = async (body) => {
    const r = await send('Runtime.evaluate', { expression: `(()=>{${body}})()`, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description);
    return r.result.value;
  };
  const mouse = (type, x, y) => send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 });
  const page = {
    send,
    wait,
    mouse,
    eval: evaluate,
    /** Clicks `across` the width of the first element that matches. */
    async click(selector, across) {
      const [x, y] = await evaluate(`const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return [r.x+r.width*${across},r.y+r.height/2]`);
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await mouse(type, x, y);
      await wait(200);
    },
    async key(key, code, windowsVirtualKeyCode, modifiers) {
      for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode, modifiers });
      await wait(200);
    },
  };
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const theme = dark ? Object.entries(DARK).map(([k, v]) => `--vscode-${k}:${v}`).join(';') : '';
  const init = { type: 'init', text, editable: true, writingSystems: {}, diagnostics: [], diagnosticsVersion: 0, customBlockLanguages: [] };
  const html = `<!doctype html><html style="${theme}"><meta charset="utf-8"><link rel="stylesheet" href="${pathToFileURL(join(dist, 'webview.css'))}">
<body class="${dark ? 'vscode-dark' : 'vscode-light'}"><div id="app"></div><script>
const reply = (m) => setTimeout(() => postMessage(m, '*'));
window.acquireVsCodeApi = () => ({ getState() {}, setState() {}, postMessage(m) {
  if (m.type === 'ready') reply(${JSON.stringify(init)});
  if (m.type === 'hoverRequest') reply({ type: 'hoverReply', id: m.id, hover: ${JSON.stringify(hover ? { contents: hover, isHtml: true, trusted: true } : null)} });
} });
</script><script src="${pathToFileURL(join(dist, 'webview.js'))}"></script>`;
  const file = join(temp, `${target.id}.html`);
  writeFileSync(file, html);
  await send('Page.navigate', { url: pathToFileURL(file).href });
  for (let i = 0; !(await evaluate(`return !!document.querySelector('.ProseMirror')`).catch(() => false)); i++) {
    if (i > 500) throw new Error('the editor did not load');
    await wait(20);
  }
  await evaluate('return document.fonts.ready.then(() => true)');
  await wait(300);
  return page;
}

try {
  for (const picture of PICTURES) {
    const page = await open(picture);
    await picture.act(page);
    await page.wait(300);
    const shot = await page.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(root, 'docs/images', `${picture.name}.png`), Buffer.from(shot.data, 'base64'));
    console.log(picture.name);
  }
} finally {
  browser.kill();
  await exited;
  rmSync(temp, { recursive: true, force: true });
}
