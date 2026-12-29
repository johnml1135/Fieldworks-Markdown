import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const webviewJs = pathToFileURL(join(pkgRoot, 'dist/webview.js')).href;
const webviewCss = pathToFileURL(join(pkgRoot, 'dist/webview.css')).href;

function findChrome() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const pwCache = join(homedir(), '.cache/ms-playwright');
  if (existsSync(pwCache)) {
    const dirs = readdirSync(pwCache)
      .filter((d) => d.startsWith('chromium-'))
      .sort()
      .reverse();
    for (const d of dirs) {
      const candidate = join(pwCache, d, 'chrome-linux64/chrome');
      if (existsSync(candidate)) return candidate;
      const legacy = join(pwCache, d, 'chrome-linux/chrome');
      if (existsSync(legacy)) return legacy;
    }
  }
  for (const bin of ['chromium', 'chromium-browser', 'google-chrome']) {
    try {
      const found = execFileSync('which', [bin], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (found && existsSync(found)) return found;
    } catch {
      // keep searching
    }
  }
  return null;
}

const SAMPLE_DOC = [
  '---',
  'fwmd: 1',
  'vernacular: seh',
  'analysis: en',
  'writing-systems:',
  '  seh:',
  '    name: Sena',
  '    font: DejaVu Serif',
  '    direction: ltr',
  '  ar:',
  '    name: Arabic',
  '    font: DejaVu Sans',
  '    direction: rtl',
  '  en:',
  '    name: English',
  '    font: sans-serif',
  '    direction: ltr',
  '---',
  '',
  '## Geometry Test',
  '',
  'In Sena, the past prefix attaches before the root, as in [ndapalita]{.v} and Arabic [كتاب]{lang=ar}.',
  '',
  '```{.gloss #ex-sena}',
  '\\tx-seh  ndapalita          bukhu  izolo      pa    msika   mkulu  kwene',
  '\\mb-seh  nda- pa-  lit  -a  bukhu  izolo      pa    msika   m-kulu kwene',
  '\\ge-en   1SG- PST- buy  -FV book   yesterday  at    market  3-big  very',
  '\\ps-en   pro- tns- v    -sfx n     adv        prep  n       cl-adj adv',
  "\\ft-en   'I bought a book yesterday at the very big market.'",
  '```',
  '',
  '```{.gloss #ex-ar}',
  '\\tx-ar   قَرَأْتُ  كِتَابًا',
  '\\mb-ar   قَرَأْتُ  كِتَابًا',
  '\\ge-en   read.PST  book.ACC',
  "\\ft-en   'I read a book.'",
  '```',
  '',
  '| Allomorph | Environment | Gloss | Example |',
  '| :--- | :--- | :---: | :--- |',
  '| nda- | First person singular | 1SG | [ndapalita]{.v} |',
  '| pa- | Past tense prefix | PST | [ndapalita]{.v} |',
  '',
  '::: {lang=ar dir=rtl}',
  'تكتب هنا فقرة باللغة العربية',
  ':::',
  '',
].join('\n');

const filler = (label) => Array.from({ length: 40 }, (_, i) => `${label} paragraph ${i} with a few words in it.`).join('\n\n');

/** Longer than the window, with a target of each kind far from the top. */
const LONG_DOC = [
  '---',
  'fwmd: 1',
  'vernacular: seh',
  '---',
  '',
  filler('First'),
  '',
  '| one | two |',
  '| --- | --- |',
  '| plain | cellword |',
  '',
  filler('Second'),
  '',
  '```{.gloss #ex}',
  '\\tx-seh   ndi-buku',
  '\\mb-seh   ndi -buku',
  '\\ge-en    be  -glossword',
  "\\ft-en   'It is a book.'",
  '```',
  '',
  filler('Third'),
  '',
  '![a picture](missing.png)',
  '',
  filler('Fourth'),
  '',
  'The last line ends in needle',
  '',
].join('\n');

function buildHarnessHtml({ editable = true, text = SAMPLE_DOC, style = '', controls } = {}) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<link rel="stylesheet" href="${webviewCss}" />
<style>html, body { margin: 0; padding: 0; background: #fff; color: #1f1f1f; }${style}</style>
<script>
  window.__errors = [];
  window.__sent = [];
  window.__mockHover = null;
  window.__ready = false;
  window.addEventListener('error', (e) => window.__errors.push(String(e.message || e.error)));
  window.addEventListener('unhandledrejection', (e) => window.__errors.push(String(e.reason)));
  window.acquireVsCodeApi = () => ({
    postMessage(msg) {
      window.__sent.push(msg);
      if (msg.type === 'codeActionsRequest') {
        setTimeout(() => {
          window.postMessage({ type: 'codeActionsReply', id: msg.id, actions: window.__mockActions || [] }, '*');
        }, 10);
      }
      if (msg.type === 'hoverRequest') {
        setTimeout(() => {
          window.postMessage({
            type: 'hoverReply',
            id: msg.id,
            hover: window.__mockHover,
          }, '*');
        }, 10);
      } else if (msg.type === 'ready') {
        setTimeout(() => {
          window.postMessage({
            type: 'init',
            text: ${JSON.stringify(text)},
            editable: ${editable},
            writingSystems: { ar: { fontSizeScale: 1.2 } },
            diagnostics: [],
            diagnosticsVersion: 0${controls ? `,\n            controls: ${JSON.stringify(controls)}` : ''}
          }, '*');
          setTimeout(() => { window.__ready = true; }, 120);
        }, 10);
      }
    },
    getState() { return undefined; },
    setState() {}
  });
</script>
</head>
<body class="vscode-light">
  <div id="app"></div>
  <script src="${webviewJs}"></script>
</body>
</html>`;
}

class CdpClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression: `(async () => { ${expression} })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res.result?.value;
  }
  close() {
    this.ws.close();
  }
}

// Chrome sometimes stays alive but never opens the DevTools port on a cold shared
// runner (issue #39: dbus noise on stderr, no "DevTools listening" line for 15 s).
// Waiting longer on that process does not help, so each attempt gets a fresh profile
// and a bounded wait, and a launch that went silent is killed and retried once.
const LAUNCH_ATTEMPT_MS = 20_000;
const LAUNCH_ATTEMPTS = 2;

function launchChromeOnce(chromePath, homeDir, attempt) {
  return new Promise((resolvePromise, reject) => {
    const started = Date.now();
    const profileDir = join(homeDir, `profile-${attempt}`);
    mkdirSync(profileDir, { recursive: true });
    const proc = spawn(
      chromePath,
      [
        '--headless=old',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--disable-crash-reporter',
        `--user-data-dir=${profileDir}`,
        '--remote-debugging-port=0',
        'about:blank',
      ],
      { env: { ...process.env, HOME: homeDir }, stdio: ['ignore', 'ignore', 'pipe'] },
    );
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      proc.kill('SIGKILL');
      reject(
        Object.assign(
          new Error(`Timed out waiting for Chrome DevTools after ${Date.now() - started} ms:\n${stderr.slice(-500)}`),
          { retryable: true },
        ),
      );
    }, LAUNCH_ATTEMPT_MS);
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m && !settled) {
        settled = true;
        clearTimeout(timer);
        console.log(`Chrome DevTools ready in ${Date.now() - started} ms (attempt ${attempt})`);
        resolvePromise({ proc, browserWsUrl: m[1] });
      }
    });
    proc.on('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}):\n${stderr.slice(-500)}`));
    });
  });
}

async function launchChrome(chromePath, homeDir) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await launchChromeOnce(chromePath, homeDir, attempt);
    } catch (err) {
      if (!err.retryable || attempt >= LAUNCH_ATTEMPTS) throw err;
      console.log(`Chrome launch attempt ${attempt} went silent, retrying once: ${err.message.split('\n')[0]}`);
    }
  }
}

async function openPage(browserWsUrl, htmlUrl, width, height) {
  const bws = new WebSocket(browserWsUrl);
  await new Promise((res, rej) => {
    bws.addEventListener('open', res, { once: true });
    bws.addEventListener('error', rej, { once: true });
  });
  const browser = new CdpClient(bws);
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
  const httpBase = browserWsUrl.replace(/^ws:\/\//, 'http://').replace(/\/devtools\/.*$/, '');
  const targets = await (await fetch(`${httpBase}/json/list`)).json();
  const pageTarget = targets.find((t) => t.id === targetId);
  assert.ok(pageTarget?.webSocketDebuggerUrl, 'expected page WebSocket URL');

  const pws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    pws.addEventListener('open', res, { once: true });
    pws.addEventListener('error', rej, { once: true });
  });
  const page = new CdpClient(pws);
  await page.send('Page.enable');
  await page.send('Runtime.enable');
  await page.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: width <= 440,
  });
  await page.send('Page.navigate', { url: htmlUrl });

  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const ready = await page.eval('return Boolean(window.__ready);').catch(() => false);
    if (ready) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const errors = await page.eval('return window.__errors;');
  assert.deepEqual(errors, [], 'expected zero uncaught JS errors on mount');
  return {
    page,
    async close() {
      page.close();
      await browser.send('Target.closeTarget', { targetId }).catch(() => {});
      browser.close();
    },
  };
}

const chromePath = findChrome();
const distReady = existsSync(join(pkgRoot, 'dist/webview.js')) && existsSync(join(pkgRoot, 'dist/webview.css'));
const skipReason = !chromePath
  ? 'Chromium not found'
  : !distReady
    ? 'dist/webview.{js,css} not built'
    : undefined;

let tmpDir;
let chromeProc;
let browserWsUrl;
let editUrl;
let readonlyUrl;
let longUrl;
let tallUrl;
let boxedUrl;
let wideUrl;

/** Short paragraphs, then one far longer than the window. */
const TALL_DOC = [
  ...Array.from({ length: 20 }, (_, i) => `Before ${i}.\n`),
  Array.from({ length: 400 }, (_, i) => `word${i}`).join(' '),
  '',
].join('\n');

before(async () => {
  if (skipReason) return;
  tmpDir = mkdtempSync(join(tmpdir(), 'fwmd-geom-'));
  const homeDir = join(tmpDir, 'home');
  mkdirSync(homeDir, { recursive: true });
  const editFile = join(tmpDir, 'edit.html');
  const roFile = join(tmpDir, 'readonly.html');
  writeFileSync(editFile, buildHarnessHtml({ editable: true }));
  writeFileSync(roFile, buildHarnessHtml({ editable: false }));
  editUrl = pathToFileURL(editFile).href;
  readonlyUrl = pathToFileURL(roFile).href;
  const longFile = join(tmpDir, 'long.html');
  writeFileSync(longFile, buildHarnessHtml({ text: LONG_DOC }));
  longUrl = pathToFileURL(longFile).href;
  const tallFile = join(tmpDir, 'tall.html');
  writeFileSync(tallFile, buildHarnessHtml({ text: TALL_DOC }));
  tallUrl = pathToFileURL(tallFile).href;
  // A host page whose editor scrolls in a box of its own.
  const boxedFile = join(tmpDir, 'boxed.html');
  writeFileSync(boxedFile, buildHarnessHtml({ text: TALL_DOC, style: '#app { height: 300px !important; min-height: 0 !important; overflow: auto !important; }' }));
  boxedUrl = pathToFileURL(boxedFile).href;
  const wideFile = join(tmpDir, 'wide.html');
  const row = (cell) => `|${` ${cell} |`.repeat(14)}`;
  writeFileSync(wideFile, buildHarnessHtml({ text: ['Text.', '', row('ndapalita'), row('---'), row('ndapalita'), ''].join('\n') }));
  wideUrl = pathToFileURL(wideFile).href;
  const launched = await launchChrome(chromePath, homeDir);
  chromeProc = launched.proc;
  browserWsUrl = launched.browserWsUrl;
});

after(() => {
  if (chromeProc) chromeProc.kill('SIGKILL');
  if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
});

const HELPERS = `
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const isVisible = (el) => {
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const rect = (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
  };
  const overlaps = (a, b) => a.right > b.left + 1 && a.left < b.right - 1 && a.bottom > b.top + 1 && a.top < b.bottom - 1;
`;

test('desktop (1120px): fewer default slim toolbar, plain labels, WS dropdown, live switch to more (Aa drawer), Alt+/ search, no overlap', { skip: skipReason }, async () => {
  const { page, close } = await openPage(browserWsUrl, editUrl, 1120, 820);
  try {
    const initial = await page.eval(`
      ${HELPERS}
      const main = document.querySelector('.fwmd-toolbar-main');
      const fm = document.querySelector('.fwmd-frontmatter');
      const btns = [...main.querySelectorAll('button')].filter(isVisible).map((b) => ({
        text: (b.textContent || b.getAttribute('aria-label') || '').trim(),
        r: rect(b),
      }));
      const pairOverlaps = [];
      for (let i = 0; i < btns.length; i++) {
        for (let j = i + 1; j < btns.length; j++) {
          if (overlaps(btns[i].r, btns[j].r)) pairOverlaps.push([btns[i].text, btns[j].text]);
        }
      }
      const rtlGloss = document.querySelector('.fwmd-gloss.is-rtl');
      const rtlNum = rtlGloss?.querySelector('.fwmd-gloss-num, .fwmd-ex-num');
      const rtlToggle = rtlGloss?.querySelector('.fwmd-gloss-raw-toggle');
      const wsBtn = document.querySelector('.fwmd-toolbar .fwmd-tb-ws-btn');
      return {
        isFewer: document.querySelector('.fwmd-editor')?.classList.contains('fwmd-controls-fewer') ?? false,
        scrollWidth: document.documentElement.scrollWidth,
        mainHeight: rect(main).height,
        fmVisible: isVisible(fm),
        btnCount: btns.length,
        btnTexts: btns.map((b) => b.text),
        wsLabel: wsBtn?.querySelector('.fwmd-ws-btn-name')?.textContent ?? '',
        outOfBounds: btns.filter((b) => b.r.left < -0.5 || b.r.right > 1120.5).map((b) => b.text),
        pairOverlaps,
        rtlOverlap: rtlNum && rtlToggle ? overlaps(rect(rtlNum), rect(rtlToggle)) : false,
      };
    `);
    assert.equal(initial.isFewer, true, 'default mode should be fewer');
    assert.ok(initial.scrollWidth <= 1121, `horizontal overflow: ${initial.scrollWidth}`);
    assert.ok(initial.mainHeight <= 52, `fewer toolbar wrapped to ${initial.mainHeight}px`);
    assert.equal(initial.fmVisible, false, 'inline frontmatter strip should be hidden when toolbar is shown');
    assert.ok(initial.btnCount >= 10, `expected >=10 visible toolbar buttons, got ${initial.btnCount}`);
    assert.ok(initial.btnTexts.includes('Document settings'), 'expected Document settings label');
    assert.ok(initial.btnTexts.includes('Edit Markdown'), 'expected Edit Markdown label');
    assert.equal(initial.wsLabel, 'English', 'expected active writing system name for untagged text');
    assert.deepEqual(initial.outOfBounds, [], 'toolbar buttons overflow viewport');
    assert.deepEqual(initial.pairOverlaps, [], 'toolbar buttons overlap each other');
    assert.equal(initial.rtlOverlap, false, 'RTL gloss Source toggle overlaps example number');

    // Switch live to more -> Aa drawer expands/collapses cleanly
    const aa = await page.eval(`
      ${HELPERS}
      window.postMessage({ type: 'setControls', controls: 'more' }, '*');
      await wait(50);
      const main = document.querySelector('.fwmd-toolbar-main');
      const moreHeight = rect(main).height;
      const btn = [...document.querySelectorAll('.fwmd-toolbar button')].find((b) => b.textContent?.trim() === 'Aa');
      btn.click();
      await wait(50);
      const row = document.querySelector('.fwmd-toolbar-format-row');
      const visible = isVisible(row);
      const rowBtns = [...row.querySelectorAll('button')].filter(isVisible).length;
      btn.click();
      await wait(30);
      return { moreHeight, visible, rowBtns, hiddenAfter: !isVisible(row) };
    `);
    assert.ok(aa.moreHeight <= 52, `more toolbar wrapped to ${aa.moreHeight}px`);
    assert.equal(aa.visible, true, 'Aa row should expand');
    assert.ok(aa.rowBtns >= 8, `expected >=8 formatting buttons in Aa row, got ${aa.rowBtns}`);
    assert.equal(aa.hiddenAfter, true, 'Aa row should collapse on second click');

    // Click Menus to open Alt+/ search popover
    const search = await page.eval(`
      ${HELPERS}
      const btn = [...document.querySelectorAll('.fwmd-toolbar button')].find((b) => b.textContent?.includes('Menus'));
      btn.click();
      await wait(60);
      const inp = document.querySelector('.fwmd-menu-search input, input[placeholder*="Search menus"]');
      inp.value = 'table';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      await wait(40);
      const popover = inp.closest('.fwmd-menu-search, .fwmd-menu-search-popover');
      const items = [...popover.querySelectorAll('button, [role="option"]')].filter(isVisible).length;
      const pr = rect(popover);
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await wait(30);
      return { items, inBounds: pr.left >= 0 && pr.right <= 1120 && pr.height > 40 };
    `);
    assert.ok(search.items >= 1, 'menu search should return matching table actions');
    assert.equal(search.inBounds, true, 'menu search popover should fit inside viewport');

    const div = await page.eval(`
      const el = document.querySelector('.fwmd-div');
      return { border: el ? getComputedStyle(el).borderStyle : '', label: el?.getAttribute('data-fwmd-label') ?? '' };
    `);
    assert.equal(div.border.includes('dashed'), false, 'fenced_div must not use dashed border');
    assert.ok(div.label.includes('RTL'), `expected RTL language label on fenced_div, got ${div.label}`);
  } finally {
    await close();
  }
});

test('the Source button asks the host for its text editor and keeps the Rich view', { skip: skipReason }, async () => {
  const { page, close } = await openPage(browserWsUrl, editUrl, 1120, 820);
  try {
    const res = await page.eval(`
      ${HELPERS}
      document.querySelector('.fwmd-tb-source').click();
      await wait(50);
      return {
        sent: window.__sent.map((m) => m.type),
        pmVisible: isVisible(document.querySelector('.fwmd-pm')),
        errors: window.__errors.slice(),
      };
    `);
    assert.equal(res.sent.filter((t) => t === 'openAsText').length, 1);
    assert.equal(res.pmVisible, true);
    assert.deepEqual(res.errors, []);
  } finally {
    await close();
  }
});

test('half-screen (640px): single toolbar row, wrapped FLEx words indented past labels', { skip: skipReason }, async () => {
  const { page, close } = await openPage(browserWsUrl, editUrl, 640, 920);
  try {
    const res = await page.eval(`
      ${HELPERS}
      const main = document.querySelector('.fwmd-toolbar-main');
      const btns = [...main.querySelectorAll('button')].filter(isVisible);
      const outOfBounds = btns.filter((b) => rect(b).right > 640.5 || rect(b).left < -0.5).map((b) => b.textContent?.trim());
      const gloss = document.querySelector('.fwmd-gloss:not(.is-rtl)');
      const labels = gloss.querySelector('.fwmd-flex-labels');
      const words = [...gloss.querySelectorAll('.fwmd-flex-word')].map(rect);
      const lr = rect(labels);
      const gr = rect(gloss);
      const anyLeftOfLabels = words.some((w) => w.left < lr.right - 2);
      const anyPastCard = words.some((w) => w.right > gr.right + 2);
      const rows = new Set(words.map((w) => Math.round(w.top / 10))).size;
      return {
        scrollWidth: document.documentElement.scrollWidth,
        mainHeight: rect(main).height,
        outOfBounds,
        labelsVisible: isVisible(labels),
        anyLeftOfLabels,
        anyPastCard,
        rows,
      };
    `);
    assert.ok(res.scrollWidth <= 641, `640px overflow: ${res.scrollWidth}`);
    assert.ok(res.mainHeight <= 52, `640px toolbar wrapped to ${res.mainHeight}px`);
    assert.deepEqual(res.outOfBounds, [], '640px toolbar buttons overflow');
    assert.equal(res.labelsVisible, true, 'FLEx label gutter should be visible at 640px');
    assert.ok(res.rows >= 2, '7-word Sena gloss should wrap onto >=2 rows at 640px');
    assert.equal(res.anyLeftOfLabels, false, 'wrapped FLEx words must align right of labels column');
    assert.equal(res.anyPastCard, false, 'FLEx words must stay inside gloss card');
  } finally {
    await close();
  }
});

test('phone (390px): single compact bar, FLEx legend instead of orphan labels, scrollable table', { skip: skipReason }, async () => {
  const { page, close } = await openPage(browserWsUrl, editUrl, 390, 920);
  try {
    const res = await page.eval(`
      ${HELPERS}
      const main = document.querySelector('.fwmd-toolbar-main');
      const btns = [...main.querySelectorAll('button')].filter(isVisible);
      const outOfBounds = btns.filter((b) => rect(b).right > 390.5 || rect(b).left < -0.5).map((b) => b.textContent?.trim());
      const gloss = document.querySelector('.fwmd-gloss:not(.is-rtl)');
      const labels = gloss.querySelector('.fwmd-flex-labels');
      const legend = gloss.querySelector('.fwmd-flex-legend');
      const tw = document.querySelector('.tableWrapper, .fwmd-pm table');
      const twCs = tw ? getComputedStyle(tw) : null;
      return {
        scrollWidth: document.documentElement.scrollWidth,
        mainHeight: rect(main).height,
        outOfBounds,
        labelsHidden: !isVisible(labels),
        legendVisible: isVisible(legend),
        tableScrollable: twCs ? (twCs.overflowX === 'auto' || twCs.overflowX === 'scroll') : false,
        tableInBounds: tw ? rect(tw).right <= 390.5 : false,
      };
    `);
    assert.ok(res.scrollWidth <= 391, `390px overflow: ${res.scrollWidth}`);
    assert.ok(res.mainHeight <= 52, `390px toolbar wrapped to ${res.mainHeight}px`);
    assert.deepEqual(res.outOfBounds, [], `390px toolbar buttons overflow: ${res.outOfBounds.join(', ')}`);
    assert.equal(res.labelsHidden, true, 'FLEx left label column should hide at 390px');
    assert.equal(res.legendVisible, true, 'compact FLEx legend should show at 390px');
    assert.equal(res.tableScrollable, true, 'tableWrapper should scroll horizontally at 390px');
    assert.equal(res.tableInBounds, true, 'tableWrapper should not overflow 390px viewport');
  } finally {
    await close();
  }
});

test('read-only (editable: false): toolbar and gloss Source toggles hidden, inline metadata visible', { skip: skipReason }, async () => {
  const { page, close } = await openPage(browserWsUrl, readonlyUrl, 1120, 820);
  try {
    const res = await page.eval(`
      ${HELPERS}
      const tb = document.querySelector('.fwmd-toolbar');
      const toggles = [...document.querySelectorAll('.fwmd-gloss-raw-toggle')].filter(isVisible).length;
      const fm = document.querySelector('.fwmd-frontmatter');
      return {
        toolbarHidden: !isVisible(tb),
        visibleToggles: toggles,
        fmVisible: isVisible(fm),
      };
    `);
    assert.equal(res.toolbarHidden, true, 'toolbar should be hidden in read-only mode');
    assert.equal(res.visibleToggles, 0, 'gloss Source toggles should be hidden in read-only mode');
    assert.equal(res.fmVisible, true, 'inline View metadata strip should be visible in read-only mode');
  } finally {
    await close();
  }
});

test('regressions: Link focus/anchor, and the raw gloss box grows with its wrapped lines', { skip: skipReason }, async () => {
  const { page, close } = await openPage(browserWsUrl, editUrl, 1120, 820);
  try {
    // Alt+/ -> Link when Aa row is collapsed: Link input keeps focus and popover is anchored (top > 20)
    const linkRes = await page.eval(`
      ${HELPERS}
      const formatRow = document.querySelector('.fwmd-toolbar-format-row');
      const aaCollapsed = formatRow?.hidden === true;
      const searchBtn = [...document.querySelectorAll('.fwmd-toolbar button')].find((b) => b.textContent?.includes('Menus'));
      searchBtn.click();
      await wait(40);
      const searchInput = document.querySelector('.fwmd-menu-search-input');
      searchInput.value = 'Link';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      await wait(30);
      searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await wait(40);
      const pop = document.querySelector('.fwmd-link-popover');
      const linkInput = pop?.querySelector('.fwmd-link-input');
      const popVisible = isVisible(pop);
      const pr = pop ? rect(pop) : { left: 0, top: 0 };
      const focusedLinkInput = document.activeElement === linkInput;
      linkInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return { aaCollapsed, popVisible, focusedLinkInput, top: pr.top, left: pr.left };
    `);
    assert.equal(linkRes.aaCollapsed, true, 'Aa row should start collapsed');
    assert.equal(linkRes.popVisible, true, 'Alt+/ Link should open link popover');
    assert.equal(linkRes.focusedLinkInput, true, 'Alt+/ menu search must not steal focus from link input');
    assert.ok(linkRes.top > 20, `Link popover should anchor visibly below toolbar, got top=${linkRes.top}`);

    // The raw gloss box grows when a narrower window wraps its lines
    await page.send('Emulation.setDeviceMetricsOverride', {
      width: 1120,
      height: 820,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const wideH = await page.eval(`
      ${HELPERS}
      document.querySelector('.fwmd-gloss-raw-toggle').click();
      await wait(40);
      const box = document.querySelector('.fwmd-gloss-raw');
      box.value = '\\ft ' + 'Long line for wrapping test '.repeat(12).trim();
      box.dispatchEvent(new Event('input', { bubbles: true }));
      await wait(40);
      return box.clientHeight;
    `);
    await page.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 820,
      deviceScaleFactor: 1,
      mobile: true,
    });
    const narrowDims = await page.eval(`
      ${HELPERS}
      await wait(120);
      const inp = document.querySelector('.fwmd-gloss-raw');
      return { clientHeight: inp.clientHeight, scrollHeight: inp.scrollHeight };
    `);
    assert.ok(narrowDims.clientHeight > wideH, `expected the box's height to grow on narrow resize (${wideH} -> ${narrowDims.clientHeight})`);
    assert.ok(narrowDims.scrollHeight <= narrowDims.clientHeight + 4, `expected no clipped wrapped lines (scrollHeight=${narrowDims.scrollHeight}, clientHeight=${narrowDims.clientHeight})`);
  } finally {
    await close();
  }
});

test('rich hover: renders Vern HTML table safely, stays interactive on mouse move, and emits hoverCommand on click', { skip: skipReason }, async () => {
  const { page, close } = await openPage(browserWsUrl, editUrl, 1120, 820);
  try {
    const cmdUri = 'command:vern.showAnalysis?%5B%22123%22%5D';
    const vernHtml =
      '<div><div style="color:var(--vscode-descriptionForeground)"><small>parsed (1)</small></div>' +
      '<table><tr><th align="left">Morpheme</th><th align="left" colspan="2">Gloss</th></tr>' +
      '<tr><td>ndapalita</td><td>1SG-PST-buy-FV</td><td>verb</td></tr></table>' +
      `<div><a href="${cmdUri}" style="color:var(--vscode-textLink-foreground)">Open in panel</a></div></div>`;

    const coords = await page.eval(`
      window.__mockHover = {
        contents: ${JSON.stringify(vernHtml)},
        isHtml: true,
        trusted: true,
      };
      const span = document.querySelector('.fwmd-v');
      const r = span.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    `);

    // Hover over the .fwmd-v span and wait past 250ms debounce
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: coords.x, y: coords.y });
    const tipCheck = await page.eval(`
      ${HELPERS}
      await wait(340);
      const tip = document.querySelector('.fwmd-tooltip');
      const hoverBox = tip?.querySelector('.fwmd-tooltip-hover');
      const tables = hoverBox?.querySelectorAll('table').length ?? 0;
      const link = hoverBox?.querySelector('a');
      const lr = link ? rect(link) : null;
      return {
        tipVisible: isVisible(tip),
        tables,
        hasRawDivText: (hoverBox?.textContent || '').includes('<div>'),
        linkText: link?.textContent || '',
        linkCenter: lr ? { x: lr.left + lr.width / 2, y: lr.top + lr.height / 2 } : null,
      };
    `);
    assert.equal(tipCheck.tipVisible, true, 'tooltip should appear when hovering .fwmd-v');
    assert.equal(tipCheck.tables, 1, 'Vern HTML table should render inside .fwmd-tooltip-hover');
    assert.equal(tipCheck.hasRawDivText, false, 'raw HTML tags must not appear as text');
    assert.equal(tipCheck.linkText, 'Open in panel');
    assert.ok(tipCheck.linkCenter, 'expected rendered command link coordinates');

    // Move mouse over the tooltip link (Wait > 180ms grace timer to verify it stays open!)
    await page.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: tipCheck.linkCenter.x,
      y: tipCheck.linkCenter.y,
    });
    const stayedOpen = await page.eval(`
      ${HELPERS}
      await wait(240);
      return isVisible(document.querySelector('.fwmd-tooltip'));
    `);
    assert.equal(stayedOpen, true, 'tooltip must remain visible while pointer is inside it');

    // Click "Open in panel"
    await page.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: tipCheck.linkCenter.x,
      y: tipCheck.linkCenter.y,
      button: 'left',
      clickCount: 1,
    });
    await page.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: tipCheck.linkCenter.x,
      y: tipCheck.linkCenter.y,
      button: 'left',
      clickCount: 1,
    });
    const cmdRes = await page.eval(`
      ${HELPERS}
      await wait(50);
      return {
        cmds: window.__sent.filter((m) => m.type === 'hoverCommand').map((m) => m.uri),
        errors: window.__errors,
      };
    `);
    assert.deepEqual(cmdRes.cmds, [cmdUri], 'clicking command link should emit hoverCommand');
    assert.deepEqual(cmdRes.errors, []);
  } finally {
    await close();
  }
});

test('diagnostics: cSpell suppressed on vernacular span, kept on English prose, and tooltip displays source', { skip: skipReason }, async () => {
  const { page, close } = await openPage(browserWsUrl, editUrl, 1120, 820);
  try {
    const setup = await page.eval(`
      ${HELPERS}
      const doc = ${JSON.stringify(SAMPLE_DOC)};
      const enIdx = doc.indexOf('prefix');
      const vIdx = doc.indexOf('[ndapalita]{.v}') + 1;
      window.postMessage({
        type: 'setDiagnostics',
        version: 0,
        diagnostics: [
          { severity: 'info', message: '"prefix": Unknown word.', source: 'cSpell', from: enIdx, to: enIdx + 6 },
          { severity: 'info', message: '"ndapalita": Unknown word.', source: 'cSpell', from: vIdx, to: vIdx + 9 },
        ],
      }, '*');
      await wait(40);
      const diags = [...document.querySelectorAll('.fwmd-diag-info')].map((el) => el.textContent);
      const enSpan = [...document.querySelectorAll('.fwmd-diag-info')].find((el) => el.textContent.includes('prefix'));
      const r = enSpan.getBoundingClientRect();
      return { diags, x: r.left + r.width / 2, y: r.top + r.height / 2 };
    `);
    assert.deepEqual(setup.diags, ['prefix'], 'cSpell must highlight English prose and stay suppressed on .v vernacular');

    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: setup.x, y: setup.y });
    const tip = await page.eval(`
      ${HELPERS}
      await wait(320);
      const el = document.querySelector('.fwmd-tooltip-diag');
      return {
        visible: isVisible(el),
        text: el?.textContent || '',
      };
    `);
    assert.equal(tip.visible, true);
    assert.ok(tip.text.includes('(cSpell)'), `expected tooltip to display (cSpell) source, got: ${tip.text}`);
  } finally {
    await close();
  }
});

test('quick fix: the hover under the resting mouse does not take the click meant for the menu', { skip: skipReason }, async () => {
  const { page, close } = await openPage(browserWsUrl, editUrl, 1120, 820);
  const click = async ({ x, y }) => {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    }
  };
  try {
    const word = await page.eval(`
      ${HELPERS}
      const doc = ${JSON.stringify(SAMPLE_DOC)};
      const from = doc.indexOf('prefix');
      window.__mockActions = [{ title: 'Replace with "PREFIX"', edits: [{ from, to: from + 6, insert: 'PREFIX' }] }];
      window.postMessage({
        type: 'setDiagnostics',
        version: 0,
        diagnostics: [{ severity: 'info', message: '"prefix": Unknown word.', source: 'cSpell', from, to: from + 6 }],
      }, '*');
      await wait(40);
      const span = document.querySelector('.fwmd-diag-info');
      span.scrollIntoView({ block: 'center' });
      await wait(60);
      const r = span.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    `);
    const press = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
      for (const type of ['rawKeyDown', 'keyUp']) {
        await page.send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode, modifiers });
      }
      await page.eval('await new Promise((r) => setTimeout(r, 100));');
    };
    const quickFix = () => press('.', 'Period', 190, 2);
    await click(word);
    // The two boxes share a z-index, so the later element paints on top: once the menu has been used, that is the hover.
    await quickFix();
    await press('Escape', 'Escape', 27);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: word.x + 1, y: word.y });
    const hoverShown = await page.eval(`
      ${HELPERS}
      await wait(340);
      return isVisible(document.querySelector('.fwmd-tooltip'));
    `);
    assert.equal(hoverShown, true, 'the hover must be showing before Ctrl+.');

    await quickFix();
    const entry = await page.eval(`
      ${HELPERS}
      const item = document.querySelector('.fwmd-quickfix-item');
      const r = item.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      return { x, y, hit: hit?.className, isEntry: hit === item };
    `);
    assert.equal(entry.isEntry, true, `the first entry is covered by .${entry.hit}`);

    await click(entry);
    const after = await page.eval(`
      ${HELPERS}
      await wait(100);
      return { text: document.querySelector('.fwmd-pm').textContent, errors: window.__errors };
    `);
    assert.ok(after.text.includes('PREFIX'), 'clicking the entry must run the fix');
    assert.deepEqual(after.errors, []);
  } finally {
    await close();
  }
});

test('quick fix by pointer: click and tap open the fixes; drag and double-click select; typing goes on', { skip: skipReason }, async () => {
  const { page, close } = await openPage(browserWsUrl, editUrl, 1120, 820);
  const mouse = (type, x, y, clickCount = 1, buttons = 0) =>
    page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount });
  const click = async ({ x, y }, clickCount = 1) => {
    await mouse('mousePressed', x, y, clickCount, 1);
    await mouse('mouseReleased', x, y, clickCount);
  };
  const settle = () =>
    page.eval(`
      ${HELPERS}
      await wait(200);
      return {
        menu: isVisible(document.querySelector('.fwmd-quickfix-popover')),
        focused: document.activeElement === document.querySelector('.fwmd-pm'),
        selected: String(getSelection()),
        text: document.querySelector('.fwmd-pm').textContent,
      };
    `);
  try {
    const word = await page.eval(`
      ${HELPERS}
      const doc = ${JSON.stringify(SAMPLE_DOC)};
      const from = doc.indexOf('prefix');
      window.__mockActions = [{ title: 'Replace with "PREFIX"', edits: [{ from, to: from + 6, insert: 'PREFIX' }] }];
      window.postMessage({
        type: 'setDiagnostics',
        version: 0,
        diagnostics: [{ severity: 'info', message: '"prefix": Unknown word.', source: 'cSpell', from, to: from + 6 }],
      }, '*');
      await wait(40);
      const span = document.querySelector('.fwmd-diag-info');
      span.scrollIntoView({ block: 'center' });
      await wait(60);
      const r = span.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left + 1, right: r.right - 1 };
    `);
    const away = { x: word.x, y: 800 };

    await click(word);
    let state = await settle();
    assert.equal(state.menu, true, 'a click opens the fixes');
    assert.equal(state.focused, true, 'the keyboard stays in the text');
    await page.send('Input.insertText', { text: 'Q' });
    state = await settle();
    assert.equal(state.menu, false, 'typing closes the menu');
    assert.match(state.text, /pr[a-z]*Q[a-z]*ix/, 'and types at the caret that was clicked');

    await click(away);
    await mouse('mousePressed', word.left, word.y, 1, 1);
    await mouse('mouseMoved', word.right, word.y, 1, 1);
    await mouse('mouseReleased', word.right, word.y);
    state = await settle();
    assert.notEqual(state.selected, '', 'a drag selects');
    assert.equal(state.menu, false, 'and opens nothing');

    await click(away);
    await settle();
    await click(word);
    await click(word, 2);
    state = await settle();
    assert.notEqual(state.selected, '', 'a double-click selects the word');
    assert.equal(state.menu, false, 'and leaves no menu');

    await click(away);
    await settle();
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: word.x, y: word.y }] });
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    state = await settle();
    assert.equal(state.menu, true, 'a tap opens the fixes');
    assert.deepEqual(await page.eval('return window.__errors;'), []);
  } finally {
    await close();
  }
});

test('quick fix in a gloss cell: click and tap open the fixes and keep the caret; drag and double-click select', { skip: skipReason }, async () => {
  const { page, close } = await openPage(browserWsUrl, editUrl, 1120, 820);
  const mouse = (type, x, y, clickCount = 1, buttons = 0) =>
    page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount });
  const click = async ({ x, y }, clickCount = 1) => {
    await mouse('mousePressed', x, y, clickCount, 1);
    await mouse('mouseReleased', x, y, clickCount);
  };
  const key = async (name, code) => {
    for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: name, windowsVirtualKeyCode: code });
  };
  const settle = () =>
    page.eval(`
      ${HELPERS}
      await wait(200);
      const cell = document.querySelector('[data-fwmd-cell].fwmd-diag-info');
      return {
        menu: isVisible(document.querySelector('.fwmd-quickfix-popover')),
        focused: !!cell && document.activeElement === cell,
        marked: document.querySelectorAll('[data-fwmd-cell].fwmd-diag-info').length,
        selected: String(getSelection()),
        cell: cell?.textContent,
      };
    `);
  try {
    const word = await page.eval(`
      ${HELPERS}
      const doc = ${JSON.stringify(SAMPLE_DOC)};
      const from = doc.indexOf('yesterday');
      window.__mockActions = [{ title: 'Replace', edits: [{ from, to: from + 9, insert: 'today' }] }];
      window.postMessage({
        type: 'setDiagnostics',
        version: 0,
        diagnostics: [{ severity: 'info', message: 'Unknown word.', from, to: from + 9 }],
      }, '*');
      await wait(40);
      const cell = document.querySelector('[data-fwmd-cell].fwmd-diag-info');
      cell.scrollIntoView({ block: 'center' });
      await wait(60);
      const r = cell.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left + 1, right: r.right - 1,
        line: getComputedStyle(cell).textDecorationLine };
    `);
    assert.equal(word.line, 'underline');
    const away = { x: 5, y: 800 };

    await click(word);
    let state = await settle();
    assert.equal(state.marked, 1);
    assert.equal(state.menu, true, 'a click opens the fixes');
    assert.equal(state.focused, true, 'the keyboard stays in the cell');
    await key('Escape', 27);
    state = await settle();
    assert.equal(state.menu, false, 'Escape closes the menu');
    assert.equal(state.focused, true, 'and leaves the keyboard in the cell');

    await click(away);
    await click(word);
    await settle();
    await page.send('Input.insertText', { text: 'Q' });
    state = await settle();
    assert.equal(state.menu, false, 'typing closes the menu');
    assert.equal(state.focused, true);
    assert.match(state.cell, /^[a-z]+Q[a-z]+$/, 'and types at the caret that was clicked');
    // The mock's fix is for the text as it was.
    for (const type of ['keyDown', 'keyUp']) {
      await page.send('Input.dispatchKeyEvent', { type, key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 2 });
    }
    state = await settle();
    assert.equal(state.cell, 'yesterday', 'undo keeps the mark');

    await click(away);
    await mouse('mousePressed', word.left, word.y, 1, 1);
    await mouse('mouseMoved', word.right, word.y, 1, 1);
    await mouse('mouseReleased', word.right, word.y);
    state = await settle();
    assert.notEqual(state.selected, '', 'a drag selects');
    assert.equal(state.menu, false, 'and opens nothing');

    await click(away);
    await settle();
    await click(word);
    await click(word, 2);
    state = await settle();
    assert.notEqual(state.selected, '', 'a double-click selects the word');
    assert.equal(state.menu, false, 'and leaves no menu');

    await click(away);
    await settle();
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: word.x, y: word.y }] });
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    state = await settle();
    assert.equal(state.menu, true, 'a tap opens the fixes');

    const fix = await page.eval(`
      const r = document.querySelector('.fwmd-quickfix-item').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    `);
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await click(fix);
    const after = await page.eval(`
      ${HELPERS}
      await wait(200);
      const active = document.activeElement;
      return { kind: active.getAttribute('data-fwmd-cell'), text: active.textContent };
    `);
    assert.deepEqual(after, { kind: 'ge', text: 'today' }, 'the fix is made and the caret stays in the cell');

    // The host keeps the fixes of one menu together, so both requests of a cell with two findings say which.
    const menus = await page.eval(`
      ${HELPERS}
      const cell = document.querySelectorAll('[data-fwmd-cell="tx"]')[0];
      const doc = ${JSON.stringify(SAMPLE_DOC)};
      const from = doc.indexOf(cell.textContent, doc.indexOf('{.gloss'));
      const found = { severity: 'info', from, to: from + cell.textContent.length };
      window.postMessage({ type: 'setDiagnostics', version: 99, diagnostics: [{ ...found, message: 'a' }, { ...found, message: 'b' }] }, '*');
      await wait(60);
      window.__sent.length = 0;
      for (let i = 0; i < 2; i++) {
        cell.focus();
        cell.dispatchEvent(new KeyboardEvent('keydown', { key: '.', ctrlKey: true, bubbles: true }));
        await wait(100);
        cell.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await wait(100);
      }
      return window.__sent.filter((m) => m.type === 'codeActionsRequest').map((m) => m.menu);
    `);
    assert.equal(menus.length, 4);
    assert.ok(menus[0] === menus[1] && menus[2] === menus[3] && menus[1] < menus[2], String(menus));
    assert.deepEqual(await page.eval('return window.__errors;'), []);
  } finally {
    await close();
  }
});

/** Sends `revealRange` as the extension does and reads what is then on screen. */
async function reveal(page, needle, focus) {
  const from = LONG_DOC.indexOf(needle);
  const to = from + needle.length;
  const result = await page.eval(`
    ${HELPERS}
    // An editor that has not been given the keyboard: this page has the focus, which loading hands to the text.
    if (document.querySelector('.fwmd-pm').contains(document.activeElement)) document.activeElement.blur();
    window.__sent.length = 0;
    window.postMessage({ type: 'revealRange', from: ${from}, to: ${to}, focus: ${focus}, id: 1 }, '*');
    await wait(400);
    const needle = ${JSON.stringify(needle)};
    const pm = document.querySelector('.fwmd-pm');
    let target = null;
    const walker = document.createTreeWalker(pm, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n && !target; n = walker.nextNode()) {
      const at = n.textContent.indexOf(needle);
      if (at >= 0) {
        const range = document.createRange();
        range.setStart(n, at);
        range.setEnd(n, at + needle.length);
        target = range;
      }
    }
    if (needle === 'a picture') target = pm.querySelector('figure, img');
    const r = target?.getBoundingClientRect();
    const reports = window.__sent.filter((m) => m.type === 'viewState');
    const active = document.activeElement;
    return {
      top: r?.top,
      bottom: r?.bottom,
      toolbar: document.querySelector('.fwmd-toolbar').getBoundingClientRect().bottom,
      height: innerHeight,
      scrollY,
      focusInEditor: pm.contains(active),
      first: reports.find((m) => m.revealed),
      last: reports.at(-1),
      // The report the scroll itself causes, which is what a host waiting for visible ranges gets.
      scrolled: reports.find((m) => !m.revealed),
    };
  `);
  return { from, to, ...result };
}

for (const focus of [true, false]) {
  for (const needle of ['needle', 'cellword', 'glossword', 'a picture', 'Third paragraph 20', 'vernacular']) {
    test(`revealRange scrolls an editor that never had focus to "${needle}" (focus: ${focus})`, { skip: skipReason }, async () => {
      const { page, close } = await openPage(browserWsUrl, longUrl, 900, 600);
      try {
        // The front matter is at the top: start it from the bottom.
        if (needle === 'vernacular') await page.eval('scrollTo(0, document.body.scrollHeight);');
        const r = await reveal(page, needle, focus);
        if (needle === 'vernacular') assert.equal(r.scrollY, 0, JSON.stringify(r));
        else assert.ok(r.top >= r.toolbar - 1 && r.bottom <= r.height + 1, `not on screen: ${JSON.stringify(r)}`);
        if (!focus) assert.equal(r.focusInEditor, false, 'focus moved');
        // Front matter is selected as a whole.
        if (needle !== 'vernacular') assert.deepEqual([r.last.anchor, r.last.head], [r.from, r.to]);
        // Front matter is hidden behind the toolbar, so no visible range holds it.
        if (needle !== 'vernacular') {
          assert.ok(
            r.scrolled?.visible.some((v) => v.from <= r.from && v.to >= r.to),
            `no visible-ranges report after the scroll: ${JSON.stringify(r)}`,
          );
        }
        if (needle === 'needle') {
          for (const report of [r.first, r.last]) {
            assert.ok(report.visible.at(-1).to >= LONG_DOC.trimEnd().length, `last block not visible: ${JSON.stringify(report)}`);
          }
        }
      } finally {
        await close();
      }
    });
  }
}

/** Reveals `needle` of `text` and reads where the page and the word ended up. */
async function revealWord(page, text, needle, before = '') {
  const from = text.indexOf(needle);
  return page.eval(`
    ${HELPERS}
    const pm = document.querySelector('.fwmd-pm');
    const rectOf = () => {
      const walker = document.createTreeWalker(pm, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const at = n.textContent.indexOf(${JSON.stringify(needle)});
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(n, at);
        range.setEnd(n, at + ${needle.length});
        return range.getBoundingClientRect();
      }
    };
    const toolbar = () => document.querySelector('.fwmd-toolbar').getBoundingClientRect().bottom;
    ${before}
    await wait(50);
    const was = { scrollY, top: rectOf().top };
    window.postMessage({ type: 'revealRange', from: ${from}, to: ${from + needle.length}, focus: true }, '*');
    await wait(200);
    const r = rectOf();
    const box = document.querySelector('#app').getBoundingClientRect();
    return { was, scrollY, top: r.top, bottom: r.bottom, toolbar: toolbar(), height: innerHeight, boxTop: box.top, boxBottom: box.bottom };
  `);
}

test('revealing a word already on screen moves nothing, though its paragraph runs off the window', { skip: skipReason }, async () => {
  const { page, close } = await openPage(browserWsUrl, tallUrl, 900, 600);
  try {
    // The paragraph starts near the bottom of the window and runs on below it.
    const r = await revealWord(page, TALL_DOC, 'word2 ', 'scrollBy(0, rectOf().top - 550);');
    assert.ok(r.was.top > r.toolbar && r.was.top < r.height - 30, JSON.stringify(r));
    assert.equal(r.scrollY, r.was.scrollY, JSON.stringify(r));
    assert.equal(r.top, r.was.top, JSON.stringify(r));
  } finally {
    await close();
  }
});

test('revealRange brings a word of a tall paragraph into view inside a scrolling box of the host', { skip: skipReason }, async () => {
  const { page, close } = await openPage(browserWsUrl, boxedUrl, 900, 600);
  try {
    const r = await revealWord(page, TALL_DOC, 'word399');
    assert.ok(r.top >= r.boxTop && r.bottom <= r.boxBottom, `not in the box: ${JSON.stringify(r)}`);
  } finally {
    await close();
  }
});

test('revealRange brings a gloss cell out from under the toolbar', { skip: skipReason }, async () => {
  const { page, close } = await openPage(browserWsUrl, longUrl, 900, 600);
  try {
    // In the window, so the browser's own focus leaves it where it is, but behind the toolbar.
    // Twice: the first scroll can bring blocks on screen that change height.
    const under = 'scrollBy(0, rectOf().top - 2); await wait(100); scrollBy(0, rectOf().top - 2);';
    const r = await revealWord(page, LONG_DOC, 'glossword', under);
    assert.ok(r.was.top >= 0 && r.was.top < r.toolbar, `not covered to begin with: ${JSON.stringify(r)}`);
    assert.ok(r.top >= r.toolbar - 1 && r.bottom <= r.height + 1, `still covered: ${JSON.stringify(r)}`);
  } finally {
    await close();
  }
});

test('revealRange with focus: false leaves the focus alone when the source text cannot be read', { skip: skipReason }, async () => {
  const { page, close } = await openPage(browserWsUrl, longUrl, 900, 600);
  try {
    const focused = await page.eval(`
      ${HELPERS}
      const other = document.body.appendChild(document.createElement('input'));
      other.id = 'elsewhere';
      other.focus();
      window.postMessage({ type: 'setText', text: '<<<<<<< ours\\na\\n=======\\nb\\n>>>>>>> theirs\\n' }, '*');
      window.postMessage({ type: 'revealRange', from: 0, to: 1, focus: false }, '*');
      await wait(200);
      return document.activeElement.id;
    `);
    assert.equal(focused, 'elsewhere');
  } finally {
    await close();
  }
});

// An input method (Tamil, Keyman) is aborted when the text it composes moves, so it must be typed where it stays.
test('composing at the end of a text with a {...} puts the text before it, and nothing moves', { skip: skipReason }, async () => {
  const sources = {
    paragraph: 'Bonjour {lang=fr}\n',
    item: '- Bonjour {lang=fr}\n',
    cell: '| h |\n| --- |\n| Bonjour {lang=fr} |\n',
  };
  for (const [name, source] of Object.entries(sources)) {
    const file = join(tmpDir, 'compose.html');
    writeFileSync(file, buildHarnessHtml({ text: source }));
    const { page, close } = await openPage(browserWsUrl, pathToFileURL(file).href, 900, 600);
    try {
      const point = await page.eval(`
        const marked = document.querySelector('.fwmd-attr-space');
        const block = marked.parentElement;
        // the text node an input method should be composing in
        window.__text = marked.previousSibling;
        window.__ends = 0;
        document.addEventListener('compositionend', () => window.__ends++, true);
        const r = marked.getBoundingClientRect();
        return { x: r.right + 4, y: r.top + r.height / 2 };
      `);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await page.send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
      }
      const text = async () => {
        await new Promise((r) => setTimeout(r, 60));
        return page.eval(`
          window.__sent.length = 0;
          window.postMessage({ type: 'flushRequest', id: 1 }, '*');
          await new Promise((r) => setTimeout(r, 30));
          return window.__sent.find((m) => m.type === 'flushDone').text;
        `);
      };
      await text();
      for (const part of ['n', 'ni', 'நி']) {
        await page.send('Input.imeSetComposition', { text: part, selectionStart: part.length, selectionEnd: part.length });
        await text();
        // text typed anywhere else would have to be moved, which aborts a real input method
        const where = await page.eval('return window.__text?.isConnected ? window.__text.data : null;');
        assert.equal(where, `Bonjour${part}`, name);
      }
      await page.send('Input.insertText', { text: 'நி' });
      const composed = source.replace('Bonjour', 'Bonjourநி');
      assert.equal(await text(), composed, name);
      assert.equal(await page.eval('return window.__ends;'), 1, name);
      for (const [key, expected] of [['z', source], ['y', composed]]) {
        for (const type of ['keyDown', 'keyUp']) {
          const vk = key.toUpperCase().charCodeAt(0);
          await page.send('Input.dispatchKeyEvent', { type, key, code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: vk, modifiers: 2 });
        }
        assert.equal(await text(), expected, `${name}: Ctrl+${key.toUpperCase()}`);
      }
    } finally {
      await close();
    }
  }
});

// The caret in a gloss cell, with real keys and a real window focus: jsdom has neither.
const GLOSS_DOC = [
  '---',
  'fwmd: 1',
  'vernacular: swh',
  'analysis: en',
  '---',
  '',
  '```{.gloss}',
  '\\tx abcd ij',
  '\\mb abcd ij',
  '\\ge house dog',
  '```',
  '',
].join('\n');

test('a gloss cell keeps its caret through a window switch and a redraw, and typing stays before a joiner', { skip: skipReason }, async () => {
  const file = join(tmpDir, 'gloss.html');
  writeFileSync(file, buildHarnessHtml({ text: GLOSS_DOC }));
  const { page, close } = await openPage(browserWsUrl, pathToFileURL(file).href, 1120, 820);
  const other = await openPage(browserWsUrl, readonlyUrl, 1120, 820);
  const type = async (text) => {
    for (const ch of text) {
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch });
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
    }
  };
  const cell = (tier, word = 0, morph = 0) => `[data-fwmd-cell="${tier}"][data-word="${word}"][data-morph="${morph}"]`;
  // Selects all of a cell, or puts the caret at its end.
  const enter = (selector, all) =>
    page.eval(`
      document.querySelector(${JSON.stringify(selector)}).focus();
      // Leaving a divided cell redraws the grid, which replaces the cells.
      await new Promise((r) => setTimeout(r, 50));
      const el = document.querySelector(${JSON.stringify(selector)});
      const range = document.createRange();
      range.selectNodeContents(el);
      if (!${all}) range.collapse(false);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    `);
  const away = async () => {
    await page.eval(`window.__blurs = 0; document.activeElement.addEventListener('blur', () => window.__blurs++, { once: true });`);
    await other.page.send('Page.bringToFront');
    await new Promise((r) => setTimeout(r, 100));
    await page.send('Page.bringToFront');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(await page.eval('return window.__blurs;'), 1, 'the window switch blurs the cell');
  };
  const shown = (selector) => page.eval(`return document.querySelector(${JSON.stringify(selector)}).textContent;`);
  const lines = async () => {
    const text = await page.eval(`
      window.__sent = window.__sent.filter((m) => m.type !== 'flushDone');
      window.postMessage({ type: 'flushRequest', id: 1 }, '*');
      await new Promise((r) => setTimeout(r, 50));
      return window.__sent.find((m) => m.type === 'flushDone').text;
    `);
    return Object.fromEntries(
      text.split('\n').filter((l) => l.startsWith('\\')).map((l) => [l.slice(1, 3), l.slice(3).trim().split(/\s+/).join(' ')]),
    );
  };
  try {
    await page.send('Page.bringToFront');
    await enter(cell('ge'), true);
    await type('some people ');
    await away();
    await type('here');
    assert.equal((await lines()).ge, 'some.people.here dog');

    await enter(cell('mb'), true);
    await type('ab-cd');
    await away();
    await type('ef');
    assert.equal((await lines()).mb, 'ab- cdef ij');

    // The text changes outside while the grid is behind a divided cell.
    await enter(cell('mb', 1), true);
    await type('pq-rs');
    await page.eval(`
      window.postMessage({ type: 'flushRequest', id: 2 }, '*');
      await new Promise((r) => setTimeout(r, 50));
      const text = window.__sent.find((m) => m.type === 'flushDone' && m.id === 2).text;
      window.postMessage({ type: 'setText', text: text.replace('some.people.here', 'home') }, '*');
      await new Promise((r) => setTimeout(r, 100));
    `);
    await type('Z');
    assert.equal((await lines()).mb, 'ab- cdef pq- rsZ');

    // The cells now show joiners.
    await enter(cell('mb'), false);
    await type('q');
    assert.equal(await shown(cell('mb')), 'abq-');
    await enter(cell('mb'), false);
    await page.send('Input.imeSetComposition', { text: 'x', selectionStart: 1, selectionEnd: 1 });
    await page.send('Input.insertText', { text: 'x' });
    assert.equal(await shown(cell('mb')), 'abqx-');
    assert.equal((await lines()).mb, 'abqx- cdef pq- rsZ');

    assert.deepEqual(await page.eval('return window.__errors;'), []);
  } finally {
    await other.close();
    await close();
  }
});

/** A page with the editor, and real clicks and keys for it. */
async function withEditor(url, body) {
  const { page, close } = await openPage(browserWsUrl, url, 1120, 820);
  const tools = {
    page,
    wait: () => new Promise((r) => setTimeout(r, 120)),
    // A real click, on the middle or the left edge of an element.
    async click(selector, at = 'middle') {
      const { x, y } = await page.eval(`
        const el = document.querySelector(${JSON.stringify(selector)});
        el.scrollIntoView({ block: 'center' });
        const r = el.getBoundingClientRect();
        return { x: ${at === 'start'} ? r.x + 1 : r.x + r.width / 2, y: r.y + r.height / 2 };
      `);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
      }
      await tools.wait();
    },
    async type(text) {
      for (const ch of text) {
        await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch });
        await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
      }
      await tools.wait();
    },
    focused: () => page.eval('return document.activeElement.className;'),
    async text() {
      return page.eval(`
        window.__sent = window.__sent.filter((m) => m.type !== 'flushDone');
        window.postMessage({ type: 'flushRequest', id: 1 }, '*');
        await new Promise((r) => setTimeout(r, 50));
        return window.__sent.find((m) => m.type === 'flushDone').text;
      `);
    },
  };
  try {
    await body(tools);
    assert.deepEqual(await page.eval('return window.__errors;'), []);
  } finally {
    await close();
  }
}

const UNIT_DOC = [
  '---',
  'fwmd: 1',
  'vernacular: swh',
  'analysis: en',
  '---',
  '',
  'intro',
  '',
  '```{.gloss}',
  '\\tx abcd',
  '\\mb ab -cd',
  '\\ge house -PL',
  '```',
  '',
  '<div>hi</div>',
  '',
  '![cap](x.png)',
  '',
  '{lang=fr}',
  'bonjour',
  '',
  'end',
  '',
].join('\n');

test('typing before a leading joiner keeps it first, and Undo in an emptied cell brings the word back', { skip: skipReason }, async () => {
  const file = join(tmpDir, 'units.html');
  writeFileSync(file, buildHarnessHtml({ text: UNIT_DOC }));
  const url = pathToFileURL(file).href;
  const run = (body) => withEditor(url, body);
  const cell = (tier, morph = 0) => `[data-fwmd-cell="${tier}"][data-word="0"][data-morph="${morph}"]`;

  await run(async ({ page, click, type, text }) => {
    await click(cell('ge', 1), 'start');
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 });
    await type('q');
    assert.match((await text()).replace(/ +/g, ' '), /\\ge house -qPL/);
  });

  // Undo in an emptied cell brings the word back with the caret after it.
  await run(async ({ page, click, type, text }) => {
    await click(cell('ge'));
    const press = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
      await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode, modifiers });
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, windowsVirtualKeyCode, modifiers });
    };
    await press('End', 'End', 35);
    for (let i = 0; i < 'house'.length; i++) await press('Backspace', 'Backspace', 8);
    await press('z', 'KeyZ', 90, 2);
    await type('Q');
    assert.match((await text()).replace(/ +/g, ' '), /\\ge houseQ -PL/);
  });
});

test('a copied footnote reference is in the plain text, and pastes into a code block as written', { skip: skipReason }, async () => {
  const file = join(tmpDir, 'notes.html');
  writeFileSync(file, buildHarnessHtml({ text: 'alpha[^a] beta\n\n```\ncode here\n```\n\n[^a]: note a\n' }));
  const { page, close } = await openPage(browserWsUrl, pathToFileURL(file).href, 1000, 700);
  const key = async (name, commands) => {
    await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: name, modifiers: 2, commands });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, modifiers: 2 });
    await new Promise((r) => setTimeout(r, 100));
  };
  // The editor takes a selection from the page a moment after it is made.
  const select = (script) =>
    page.eval(`
      const range = document.createRange();
      ${script}
      document.querySelector('.fwmd-pm').focus();
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      await new Promise((r) => setTimeout(r, 100));
    `);
  try {
    await page.send('Page.bringToFront');
    await page.eval(`
      document.addEventListener('copy', (e) => { window.__copied = e.clipboardData.getData('text/plain'); });
    `);
    await select(`range.selectNodeContents(document.querySelector('.fwmd-pm p'));`);
    await key('c', ['copy']);
    assert.equal(await page.eval('return window.__copied;'), 'alpha[^a] beta');
    await select(`
      const code = document.querySelector('.fwmd-pm pre:not(.fwmd-note-def)');
      const text = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = text.nextNode()) && !node.data.includes('code here'));
      range.setStart(node, node.data.indexOf('here'));
    `);
    await key('v', ['paste']);
    const out = await page.eval(`
      window.postMessage({ type: 'flushRequest', id: 1 }, '*');
      await new Promise((r) => setTimeout(r, 50));
      return window.__sent.find((m) => m.type === 'flushDone').text;
    `);
    assert.equal(out, 'alpha[^a] beta\n\n```\ncode alpha[^a] betahere\n```\n\n[^a]: note a\n');
    assert.deepEqual(await page.eval('return window.__errors;'), []);
  } finally {
    await close();
  }
});

const CLICK_DOC = [
  '---', 'fwmd: 1', 'vernacular: swh', 'analysis: en', '---', '',
  'Intro para.', '',
  '```{.gloss}', '\\tx ab cd', '\\mb ab cd', '\\ge house dog', '```', '',
  '![Cap tion](x.png)', '',
  '- one', '- two', '',
  '```', 'code', '```', '',
  '| a | b |', '|---|---|', '| c | d |', '',
  '> quoted text', '',
  '::: note', 'inside', '', 'second inside', '::::', '',
  'start ' + 'wrapped words go on '.repeat(14) + 'finish', '',
  'End para.', '',
].join('\n');

test('a new footnote is written with the slash menu, and is disabled from a gloss cell', { skip: skipReason }, async () => {
  const source = 'Word\n\n```{.gloss}\n\\tx ab\n\\mb ab\n\\ge cd\n```\n';
  const file = join(tmpDir, 'footnote.html');
  writeFileSync(file, buildHarnessHtml({ text: source, controls: 'more' }));
  await withEditor(pathToFileURL(file).href, async ({ page, wait, click, type, text }) => {
    const press = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
      await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode, modifiers });
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode, modifiers });
      await wait();
    };
    const offered = () =>
      page.eval(`return [...document.querySelectorAll('.fwmd-menu-search-item:not([aria-disabled="true"]) .fwmd-menu-search-title')].map((e) => e.textContent);`);
    await click('[data-fwmd-cell="ge"]');
    await press('/', 'Slash', 191, 1);
    await type('footnote');
    assert.deepEqual(await offered(), []);
    await press('Escape', 'Escape', 27);

    await click('.ProseMirror p');
    await press('End', 'End', 35);
    await type(' /foot');
    await press('Enter', 'Enter', 13);
    await type('note');
    assert.equal(await text(), source.replace('Word', 'Word [^1]') + '\n[^1]: note\n');
  });
});

const FIELD_DOC = [
  '---', 'fwmd: 1', 'vernacular: seh', 'analysis: en', '---', '',
  'intro', '',
  '::::: {.example}', '```{.gloss}', '\\tx ab', '\\mb ab', '\\ge ingroup', '```', ':::::', '',
  '```{.gloss}', '\\tx cd', '\\mb cd', '\\ge alone', '```', '',
  '| a |', '|---|', '| ![cap](x.png) |', '',
  'last para', '',
].join('\n');

/** What a new block of each kind starts with in the file. */
const NEW_BLOCKS = {
  'Insert 3×3 table': /^\| +\|/,
  'Code block': /^```\n```/,
  'Insert divider': /^(---|\*\*\*|___)/,
  'Insert interlinear example': /^```[^\n]*\n\\tx-seh +word/,
  'Example group (:::)': /^::+ \{\.example\}\n/,
  'Language section: English': /^::+ \{\.a\}\n/,
};

async function fieldPage(controls) {
  const file = join(tmpDir, `field-${controls}.html`);
  writeFileSync(file, buildHarnessHtml({ text: FIELD_DOC, controls }));
  return pathToFileURL(file).href;
}

/** Tools for a menu: real clicks on the item with this title, and Alt+/. */
function menuTools({ page, wait, type }) {
  const mark = async (find) => {
    const at = await page.eval(`
      const el = ${find};
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    `);
    assert.ok(at, `nothing to click: ${find}`);
    for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
    await wait();
  };
  const byText = (selector, title) =>
    `[...document.querySelectorAll('${selector}')].find((e) => e.textContent.startsWith(${JSON.stringify(title)}) && e.getBoundingClientRect().width)`;
  const button = (label) => mark(`[...document.querySelectorAll('.fwmd-toolbar button[aria-label="${label}"]')].find((e) => e.getBoundingClientRect().width)`);
  const item = (title) => mark(byText('.fwmd-dropdown-item', title));
  const search = async (query) => {
    const key = { key: '/', code: 'Slash', windowsVirtualKeyCode: 191, modifiers: 1 };
    await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
    await wait();
    await type(query);
  };
  const rows = () =>
    page.eval(`return [...document.querySelectorAll('.fwmd-menu-search-item')].map((e) => [e.querySelector('.fwmd-menu-search-title').textContent, e.ariaDisabled === 'true']);`);
  return { mark, byText, button, item, search, rows };
}

/** The text after the block that `end` closes. */
const textAfter = (text, end) => {
  const at = text.indexOf(end);
  assert.ok(at >= 0, `no ${JSON.stringify(end)} in ${text}`);
  return text.slice(at + end.length).replace(/^[\n:]*\n/, '');
};

const INSERTS = [
  { title: 'Insert 3×3 table', open: ['Table', 'Insert 3×3 table'] },
  { title: 'Code block', open: ['Block type', 'Code block'] },
  { title: 'Insert divider', open: ['Insert divider'], row: true },
  { title: 'Insert interlinear example', open: ['Insert interlinear example'] },
  { title: 'Example group (:::)', open: ['Section', 'Example group (:::)'] },
  { title: 'Language section: English', open: ['Section', 'Language section: English'] },
];

for (const { title, open: [first, second], row } of INSERTS) {
  test(`${title} from a gloss cell goes after that example, not where the text caret was`, { skip: skipReason }, async () => {
    await withEditor(await fieldPage('more'), async (tools) => {
      const { button, item, mark, byText } = menuTools(tools);
      await mark(byText('.ProseMirror > p', 'last para'));
      await mark(`[...document.querySelectorAll('[data-fwmd-cell="ge"]')].find((e) => e.textContent === 'alone')`);
      if (row) await button('Formatting options');
      await button(first);
      if (second) await item(second);
      const text = await tools.text();
      assert.match(textAfter(text, '\\ge alone\n```\n'), NEW_BLOCKS[title]);
      assert.ok(text.endsWith('last para\n'), text);
    });
  });
}

test('in an example group a new block stays in the group, and a new example group goes after it', { skip: skipReason }, async () => {
  for (const [first, second, inside] of [
    ['Table', 'Insert 3×3 table', true],
    ['Section', 'Example group (:::)', false],
  ]) {
    await withEditor(await fieldPage('more'), async (tools) => {
      const { button, item, mark } = menuTools(tools);
      await mark(`[...document.querySelectorAll('[data-fwmd-cell="ge"]')].find((e) => e.textContent === 'ingroup')`);
      await button(first);
      await item(second);
      const text = await tools.text();
      const rest = text.slice(text.indexOf('\\ge ingroup\n```\n') + '\\ge ingroup\n```\n'.length);
      if (inside) assert.match(rest, /^\n\| +\|[^:]*\n:::::\n/);
      else assert.match(rest, /^:::::\n\n::+ \{\.example\}\n/);
    });
  }
});

test('in a gloss cell, what acts on the text is shown disabled in the toolbar and Alt+/', { skip: skipReason }, async () => {
  await withEditor(await fieldPage('more'), async (tools) => {
    const { button, mark, byText, search, rows } = menuTools(tools);
    const disabled = () =>
      tools.page.eval(`return [...document.querySelectorAll('.fwmd-toolbar button:is(:disabled, [aria-disabled="true"])')].map((e) => e.getAttribute('aria-label'));`);
    await mark(byText('.ProseMirror > p', 'last para'));
    assert.ok(!(await disabled()).includes('Bullet list'));
    await mark(`[...document.querySelectorAll('[data-fwmd-cell="ge"]')].find((e) => e.textContent === 'alone')`);
    await button('Formatting options');
    const off = await disabled();
    for (const label of ['Bold', 'Link', 'Bullet list', 'Numbered list', 'Blockquote', 'Vernacular writing system', 'Writing system'])
      assert.ok(off.includes(label), `${label} in ${off}`);

    await button('Bold');
    assert.equal(await tools.focused(), 'fwmd-flex-cell-input', 'a disabled button leaves the keyboard in the cell');

    await button('Block type');
    const items = await tools.page.eval(`return [...document.querySelectorAll('.fwmd-dropdown-item')].map((e) => [e.firstChild.textContent, e.ariaDisabled === 'true']);`);
    assert.deepEqual(items.filter(([, off]) => !off).map(([t]) => t), ['Code block']);
    assert.ok(items.some(([t]) => t === 'Heading 1') && items.some(([t]) => t === 'Quote'));
    await mark(byText('.fwmd-dropdown-item', 'Heading 1'));
    assert.equal(await tools.focused(), 'fwmd-flex-cell-input');
    await button('Block type');

    for (const [query, title] of [['heading 1', 'Heading 1'], ['bullet', 'Bullet list'], ['footnote', 'Insert footnote'], ['quote', 'Quote']]) {
      await mark(`[...document.querySelectorAll('[data-fwmd-cell="ge"]')].find((e) => e.textContent === 'alone')`);
      await search(query);
      assert.deepEqual((await rows()).filter(([t]) => t === title), [[title, true]]);
      await mark(byText('.fwmd-menu-search-item', title));
      assert.equal(await tools.focused(), 'fwmd-menu-search-input');
      await tools.page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
      await tools.page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await tools.wait();
    }
    assert.equal(await tools.text(), FIELD_DOC);

    await mark(byText('.ProseMirror > p', 'last para'));
    assert.ok(!(await disabled()).includes('Bullet list'));
  });
});

test('a "/" left in the text does not bring its menu back while a gloss cell is typed in', { skip: skipReason }, async () => {
  await withEditor(await fieldPage('more'), async (tools) => {
    const { mark, byText } = menuTools(tools);
    const open = () => tools.page.eval(`return !document.querySelector('.fwmd-slash-menu').hidden;`);
    await mark(byText('.ProseMirror > p', 'last para'));
    await tools.type(' /');
    assert.equal(await open(), true);
    await mark(`[...document.querySelectorAll('[data-fwmd-cell="ge"]')].find((e) => e.textContent === 'alone')`);
    await tools.type('x');
    assert.equal(await open(), false);
  });
});

test('Alt+/ from a gloss cell puts a table after that example', { skip: skipReason }, async () => {
  await withEditor(await fieldPage('fewer'), async (tools) => {
    const { mark, byText, search } = menuTools(tools);
    await mark(byText('.ProseMirror > p', 'last para'));
    await mark(`[...document.querySelectorAll('[data-fwmd-cell="ge"]')].find((e) => e.textContent === 'alone')`);
    await search('table');
    await mark(byText('.fwmd-menu-search-item', 'Insert 3×3 table'));
    assert.match(textAfter(await tools.text(), '\\ge alone\n```\n'), NEW_BLOCKS['Insert 3×3 table']);
  });
});

test('Alt+/ from a gloss cell: real arrows reach every usable row, keep it in sight, and Enter inserts it', { skip: skipReason }, async () => {
  await withEditor(await fieldPage('fewer'), async (tools) => {
    const { mark, byText, search, rows } = menuTools(tools);
    const KEYS = { ArrowDown: 40, ArrowUp: 38, Escape: 27, Enter: 13 };
    const press = async (key) => {
      const event = { key, code: key, windowsVirtualKeyCode: KEYS[key], ...(key === 'Enter' && { text: '\r' }) };
      await tools.page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...event });
      await tools.page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key });
      await tools.wait();
    };
    /** The selected rows as [title, whether all of it can be seen]. */
    const selected = () =>
      tools.page.eval(`
        const list = document.querySelector('.fwmd-menu-search-list').getBoundingClientRect();
        return [...document.querySelectorAll('.fwmd-menu-search-item[aria-selected="true"]')].map((e) => {
          const r = e.getBoundingClientRect();
          return [e.querySelector('.fwmd-menu-search-title').textContent, r.top >= list.top - 1 && r.bottom <= list.bottom + 1 && r.bottom <= innerHeight];
        });
      `);
    await mark(byText('.ProseMirror > p', 'last para'));
    for (const query of ['', 'insert']) {
      await mark(`[...document.querySelectorAll('[data-fwmd-cell="ge"]')].find((e) => e.textContent === 'alone')`);
      await search(query);
      const usable = (await rows()).filter(([, off]) => !off).map(([title]) => title);
      assert.ok(usable.length > 1, `${usable}`);
      assert.deepEqual(await selected(), [[usable[0], true]], `on open, ${query}`);
      for (const [key, order] of [['ArrowDown', [...usable.slice(1), usable[0]]], ['ArrowUp', [...usable].reverse()]]) {
        for (const title of order) {
          await press(key);
          assert.deepEqual(await selected(), [[title, true]], `${key}, ${query}`);
        }
      }
      await press('Escape');
    }
    assert.equal(await tools.text(), FIELD_DOC);
    await mark(`[...document.querySelectorAll('[data-fwmd-cell="ge"]')].find((e) => e.textContent === 'alone')`);
    await search('insert');
    await press('ArrowDown');
    await press('ArrowUp');
    assert.deepEqual(await selected(), [['Insert 3×3 table', true]]);
    await press('Enter');
    assert.match(textAfter(await tools.text(), '\\ge alone\n```\n'), NEW_BLOCKS['Insert 3×3 table']);
  });
});

test('typing in a gloss cell does not bring back the bubble menu of the text selection', { skip: skipReason }, async () => {
  await withEditor(await fieldPage('fewer'), async (tools) => {
    const { mark, byText } = menuTools(tools);
    const bubble = () => tools.page.eval(`return !document.querySelector('.fwmd-bubble-menu').hidden;`);
    const at = await tools.page.eval(`
      const range = document.createRange();
      range.selectNodeContents([...document.querySelectorAll('.ProseMirror > p')].find((e) => e.textContent === 'last para'));
      const r = range.getBoundingClientRect();
      return { x: r.x + 8, y: r.y + r.height / 2 };
    `);
    for (const clickCount of [1, 2])
      for (const type of ['mousePressed', 'mouseReleased']) await tools.page.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount });
    await tools.wait();
    assert.equal(await bubble(), true, 'a double-click selects the word');
    await mark(`[...document.querySelectorAll('[data-fwmd-cell="ge"]')].find((e) => e.textContent === 'alone')`);
    await tools.type('x');
    await tools.wait();
    assert.equal(await tools.focused(), 'fwmd-flex-cell-input');
    assert.equal(await bubble(), false);
  });
});

test('from a caption, a new block goes after the block with the picture, here a table', { skip: skipReason }, async () => {
  await withEditor(await fieldPage('fewer'), async (tools) => {
    const { mark, byText, button, item } = menuTools(tools);
    await mark(byText('.ProseMirror > p', 'intro'));
    await tools.click('.fwmd-caption p');
    await button('Insert');
    const items = await tools.page.eval(`return [...document.querySelectorAll('.fwmd-dropdown-item')].map((e) => [e.firstChild.textContent, e.ariaDisabled === 'true']);`);
    assert.deepEqual(items.filter(([, off]) => off).map(([t]) => t), ['Insert footnote']);
    await item('Insert interlinear example');
    assert.match(textAfter(await tools.text(), '| ![cap](x.png) |\n'), NEW_BLOCKS['Insert interlinear example']);
  });
});

test('wide (1120px): text in a centred 750px column, and a wider table scrolls by itself', { skip: skipReason }, async () => {
  const { page, close } = await openPage(browserWsUrl, wideUrl, 1120, 820);
  try {
    const got = await page.eval(`
      const p = document.querySelector('.ProseMirror p').getBoundingClientRect();
      const table = document.querySelector('.ProseMirror table');
      return {
        width: p.width,
        offCentre: Math.abs(p.left - (document.documentElement.clientWidth - p.right)),
        tableScrolls: table.scrollWidth > table.clientWidth && table.clientWidth <= 750,
        pageScrolls: document.documentElement.scrollWidth > 1121,
      };
    `);
    assert.ok(Math.abs(got.width - 750) <= 1, `column is ${got.width}px`);
    assert.ok(got.offCentre <= 1, `off centre by ${got.offCentre}px`);
    assert.equal(got.tableScrolls, true);
    assert.equal(got.pageScrolls, false);
  } finally {
    await close();
  }
});

// VS Code takes its keys from the window of the webview, so what reaches the window is what it can act on.
const KEYS_DOC = [
  '---',
  'fwmd: 1',
  'vernacular: swh',
  '---',
  '',
  'hello world',
  '',
  '```',
  'code here',
  '```',
  '',
  '![a caption](missing.png)',
  '',
  '```{.gloss}',
  '\\tx abcd ij',
  '\\mb abcd ij',
  '\\ge house dog',
  '```',
  '',
  '| one | two |',
  '| --- | --- |',
  '| c | d |',
  '',
].join('\n');

test('a shortcut of the editor stops before the window, in the text, a caption, a gloss cell, the metadata and the link box', { skip: skipReason }, async () => {
  const file = join(tmpDir, 'keys.html');
  writeFileSync(file, buildHarnessHtml({ text: KEYS_DOC }));
  const { page, close } = await openPage(browserWsUrl, pathToFileURL(file).href, 1120, 820);
  const chord = async (key, code, vk, modifiers) => {
    await page.eval('window.__keys = [];');
    for (const type of ['rawKeyDown', 'keyUp']) {
      await page.send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: vk, modifiers });
    }
    await new Promise((r) => setTimeout(r, 60));
    return page.eval('return window.__keys;');
  };
  const B = ['b', 'KeyB', 66, 2];
  const J = ['j', 'KeyJ', 74, 2];
  const CTRL_ALT_V = ['v', 'KeyV', 86, 3];
  const CTRL_SHIFT_V = ['V', 'KeyV', 86, 10];
  const Z = ['z', 'KeyZ', 90, 2];
  const ESCAPE = (modifiers) => ['Escape', 'Escape', 27, modifiers];
  const ENTER = (modifiers) => ['Enter', 'Enter', 13, modifiers];
  const [CTRL, SHIFT] = [2, 8];
  const focus = (expression) =>
    page.eval(`
      const el = ${expression};
      el.focus();
      const range = document.createRange();
      range.selectNodeContents(el.firstElementChild ?? el);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      await new Promise((r) => setTimeout(r, 50));
    `);
  const stopped = async (keys, where) => assert.deepEqual(await chord(...keys), [], `${where}: ${keys[0]} must stop`);
  const passed = async (keys, where) =>
    assert.equal((await chord(...keys)).length, 1, `${where}: ${keys[0]} must reach the window`);
  /** A shortcut the field has no use for: it goes no further than the document, and types nothing. */
  const swallowed = async (keys, where) => {
    await page.eval('window.__prevented = null;');
    await stopped(keys, where);
    assert.equal(await page.eval('return window.__prevented;'), true, `${where}: ${keys[0]} must be prevented`);
  };
  try {
    await page.send('Page.bringToFront');
    await page.eval(`window.addEventListener('keydown', (e) => window.__keys.push({ key: e.key }));`);
    // Added after the webview's own listener on the document, so it sees what that one did.
    await page.eval(`document.addEventListener('keydown', (e) => { window.__prevented = e.defaultPrevented; });`);

    await focus(`document.querySelector('.fwmd-pm > p')`);
    await page.eval(`getSelection().selectAllChildren(document.querySelector('.fwmd-pm > p')); await new Promise((r) => setTimeout(r, 50));`);
    for (const keys of [B, CTRL_ALT_V, CTRL_SHIFT_V, Z]) await stopped(keys, 'text');
    await passed(J, 'text');
    // prosemirror-view prevents these whether or not anything uses them.
    await focus(`document.querySelector('.fwmd-pm > p')`);
    await page.eval(`getSelection().collapseToStart(); await new Promise((r) => setTimeout(r, 50));`);
    for (const keys of [ESCAPE(0), ESCAPE(SHIFT), ESCAPE(CTRL), ENTER(CTRL), ENTER(0), ENTER(SHIFT)]) await passed(keys, 'text');

    await focus(`document.querySelector('.fwmd-pm pre code').closest('.fwmd-pm')`);
    await page.eval(`
      const code = document.querySelector('.fwmd-pm pre code');
      getSelection().collapse(code.firstChild, 2);
      await new Promise((r) => setTimeout(r, 50));
    `);
    // No formatting in a code block: these keys do nothing there, and the toolbar and the line look as before.
    const shown = `await new Promise((r) => setTimeout(r, 100));
      return document.querySelector('.fwmd-toolbar').innerHTML + document.querySelector('.fwmd-pm pre').outerHTML;`;
    const plain = await page.eval(shown);
    const CTRL_ALT_A = ['a', 'KeyA', 65, 3];
    const CTRL_K = ['k', 'KeyK', 75, 2];
    for (const keys of [B, CTRL_ALT_V, CTRL_ALT_A, CTRL_K]) await swallowed(keys, 'code block');
    assert.equal(await page.eval(shown), plain, 'code block: nothing is shown');
    // Every other key is the host's, and so are indent and outdent outside a list.
    const hosts = [
      ['s', 'KeyS', 83, 2], ['p', 'KeyP', 80, 2], ['P', 'KeyP', 80, 10], ['F1', 'F1', 112, 0], ['Tab', 'Tab', 9, 2],
      ['Tab', 'Tab', 9, 10], [']', 'BracketRight', 221, 2], ['[', 'BracketLeft', 219, 2],
    ];
    for (const keys of hosts) await passed(keys, 'code block');
    await stopped(ENTER(CTRL), 'code block');

    await focus(`document.querySelector('.fwmd-caption')`);
    for (const keys of [B, CTRL_ALT_V, CTRL_SHIFT_V, Z]) await stopped(keys, 'caption');
    await passed(J, 'caption');

    const openers = {
      'gloss cell': () => focus(`document.querySelector('[data-fwmd-cell="ge"]')`),
      metadata: async () => {
        await page.eval(`document.querySelector('.fwmd-tb-meta').click(); await new Promise((r) => setTimeout(r, 50));`);
        await page.eval(`
          document.querySelector('.fwmd-toolbar-meta-drawer').querySelector('input, textarea').focus();
          await new Promise((r) => setTimeout(r, 50));
        `);
      },
      'link box': async () => {
        await page.eval(`document.querySelector('.fwmd-pm').focus(); await new Promise((r) => setTimeout(r, 50));`);
        await focus(`document.querySelector('.fwmd-pm > p')`);
        await chord('k', 'KeyK', 75, 2);
        assert.equal(await page.eval(`return document.activeElement.className;`), 'fwmd-link-input');
      },
    };
    const inField = `const el = document.activeElement; return el.value ?? el.textContent;`;
    for (const [where, open] of Object.entries(openers)) {
      await open();
      const before = await page.eval(inField);
      // The editor's own shortcuts, also on a Cyrillic layout.
      const CYRILLIC_B = ['и', 'KeyB', 66, 2];
      for (const keys of [B, CYRILLIC_B, CTRL_ALT_V, ['i', 'KeyI', 73, 2], ['k', 'KeyK', 75, 2]]) await swallowed(keys, where);
      assert.equal(await page.eval(inField), before, `${where}: nothing is typed`);
      // Undo and plain paste are used there.
      for (const keys of [Z, CTRL_SHIFT_V]) await stopped(keys, where);
      // Every other key is the host's. Cut, paste and select all come last, since they act on the field.
      const others = ['s', 'p', 'f', 'j', 'c', 'x', 'v', 'a'].map((k) => [k, `Key${k.toUpperCase()}`, k.toUpperCase().charCodeAt(0), 2]);
      // German ö and ß are on the keys where a US keyboard has ` and [.
      const german = [['ö', 'Semicolon', 192, 2], ['ß', 'Minus', 219, 2]];
      for (const keys of [['P', 'KeyP', 80, 10], ['F1', 'F1', 112, 0], ...german, ...others]) await passed(keys, where);
    }
    await chord(...ESCAPE(0));
    assert.equal(await page.eval(`return document.querySelector('.fwmd-link-input');`), null, 'Escape closes the link box');

    // Ctrl+Tab and Ctrl+Shift+Tab switch editors in VS Code, wherever the caret is.
    const switches = [2, 10].map((modifiers) => ['Tab', 'Tab', 9, modifiers]);
    const goes = async (where) => {
      for (const keys of switches) await passed(keys, where);
    };
    const at = () =>
      page.eval(`
        const el = document.activeElement;
        const node = getSelection().anchorNode;
        const cell = (node?.nodeType === 1 ? node : node?.parentElement)?.closest('td, th');
        return el.getAttribute('data-fwmd-cell') ? [...document.querySelectorAll('[data-fwmd-cell]')].indexOf(el) : cell?.textContent;
      `);
    const caret = (expression) =>
      page.eval(`
        document.querySelector('.fwmd-pm').focus();
        const el = ${expression};
        getSelection().collapse(el.firstChild ?? el, el.textContent.length ? 1 : 0);
        await new Promise((r) => setTimeout(r, 50));
      `);
    const moves = async (where) => {
      const from = await at();
      await chord('Tab', 'Tab', 9, 0);
      const next = await at();
      assert.notEqual(next, from, `${where}: Tab moves on`);
      await chord('Tab', 'Tab', 9, 8);
      assert.equal(await at(), from, `${where}: Shift+Tab moves back`);
    };

    await caret(`document.querySelector('.fwmd-pm > p')`);
    await goes('text');
    await caret(`[...document.querySelectorAll('.fwmd-pm td')][0]`);
    await goes('table cell');
    await moves('table cell');
    await focus(`document.querySelector('.fwmd-caption')`);
    await goes('caption');
    await focus(`[...document.querySelectorAll('[data-fwmd-cell="ge"]')][0]`);
    await goes('gloss cell');
    await moves('gloss cell');
    await page.eval(`
      if (!document.querySelector('.fwmd-toolbar-meta-drawer')?.querySelector('input, textarea')?.offsetParent) document.querySelector('.fwmd-tb-meta').click();
      await new Promise((r) => setTimeout(r, 50));
      document.querySelector('.fwmd-toolbar-meta-drawer').querySelector('input, textarea').focus();
    `);
    await goes('metadata box');
    await page.eval(`window.postMessage({ type: 'setControls', controls: 'more' }, '*'); await new Promise((r) => setTimeout(r, 50));`);
    await caret(`document.querySelector('.fwmd-pm > p')`);
    await chord('End', 'End', 35, 0);
    await page.send('Input.insertText', { text: ' /' });
    await new Promise((r) => setTimeout(r, 100));
    const menu = `const m = document.querySelector('.fwmd-slash-menu'); return !!m && !m.hidden && getComputedStyle(m).display !== 'none';`;
    assert.equal(await page.eval(menu), true, 'the slash menu is open');
    const words = await page.eval(`return document.querySelector('.fwmd-pm').innerHTML;`);
    await goes('slash menu');
    assert.equal(await page.eval(`return document.querySelector('.fwmd-pm').innerHTML;`), words, 'slash menu: nothing is picked');
  } finally {
    await close();
  }
});

const BAD_EXAMPLE = ['```{.gloss}', '\\tx-seh  rawtarget two', '\\mb-seh  a- b- c-', '\\ge-en   only', '```'].join('\n');
const GOOD_EXAMPLE = ['```{.gloss}', '\\tx-seh  goodword two', '\\mb-seh  goodword two', '\\ge-en   one one', '```'].join('\n');
const REVEAL_DOC = ['Alpha omega.', '', BAD_EXAMPLE, '', GOOD_EXAMPLE, '', '<div>htmltarget</div>', '', '---', '', 'Tail.', ''].join('\n');

/** Opens `text` and gives a way to reveal in it, type and read it back. */
async function openForTyping(text, name) {
  const file = join(tmpDir, `${name}.html`);
  writeFileSync(file, buildHarnessHtml({ text }));
  const opened = await openPage(browserWsUrl, pathToFileURL(file).href, 1120, 820);
  const { page } = opened;
  await page.send('Page.bringToFront');
  let id = 0;
  return {
    ...opened,
    async reveal(from, to, focus = true) {
      await page.eval(`
        window.postMessage({ type: 'revealRange', from: ${from}, to: ${to}, focus: ${focus}, id: 1 }, '*');
        await new Promise((r) => setTimeout(r, 300));
      `);
    },
    async type(ch) {
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch });
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
    },
    async undo() {
      for (const type of ['keyDown', 'keyUp']) {
        await page.send('Input.dispatchKeyEvent', { type, key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 2 });
      }
    },
    text: () =>
      page.eval(`
        window.postMessage({ type: 'flushRequest', id: ${++id} }, '*');
        await new Promise((r) => setTimeout(r, 50));
        return window.__sent.find((m) => m.type === 'flushDone' && m.id === ${id}).text;
      `),
    /** The caret or selection the host was last told of. */
    reported: () =>
      page.eval(`
        const last = window.__sent.filter((m) => m.type === 'viewState').at(-1);
        return [last.anchor, last.head];
      `),
    /** A click at the left edge of the first match, as a person selects a block. */
    async click(selector) {
      const [x, y] = await page.eval(`
        const el = [...document.querySelectorAll(${JSON.stringify(selector)})].at(-1);
        el.scrollIntoView({ block: 'center' });
        const r = el.getBoundingClientRect();
        return [r.left + 4, r.top + Math.min(r.height / 2, 8)];
      `);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
      }
      await new Promise((r) => setTimeout(r, 600));
    },
    selected: () => page.eval(`
      const el = document.querySelector('.fwmd-pm .ProseMirror-selectednode');
      return el ? [el.className, getComputedStyle(el).outlineStyle] : null;
    `),
  };
}

const rangeOf = (needle) => [REVEAL_DOC.indexOf(needle), REVEAL_DOC.indexOf(needle) + needle.length];
const without = (needle) => REVEAL_DOC.replace(needle, 'q');

test('typing after revealRange into an example with unmatched lines changes only the word', { skip: skipReason }, async () => {
  const h = await openForTyping(REVEAL_DOC, 'reveal-raw');
  try {
    await h.reveal(...rangeOf('rawtarget'));
    assert.deepEqual(await h.reported(), rangeOf('rawtarget'));
    await h.type('q');
    assert.equal(await h.text(), without('rawtarget'));
    await h.undo();
    assert.equal(await h.text(), REVEAL_DOC);
  } finally {
    await h.close();
  }
});

test('typing after revealRange into the source of a valid example changes only the word', { skip: skipReason }, async () => {
  const h = await openForTyping(REVEAL_DOC, 'reveal-source');
  try {
    await h.page.eval(`[...document.querySelectorAll('.fwmd-gloss-raw-toggle')].find((b) => !b.hidden).click();`);
    await h.reveal(...rangeOf('goodword'));
    await h.type('q');
    assert.equal(await h.text(), without('goodword'));
  } finally {
    await h.close();
  }
});


const HH = '<div>hh</div>';

for (const [what, block, selector] of [
  ['raw HTML', HH, '.fwmd-raw-html'],
  ['an example', GOOD_EXAMPLE, '.fwmd-gloss'],
  ['a rule', '***', '.fwmd-pm > hr'],
]) {
  const doc = `${block}\n\nTail.\n`;
  for (const [route, go] of [
    ['opening', (h) => h.page.eval(`document.querySelector('.fwmd-pm').focus(); await new Promise((r) => setTimeout(r, 50));`)],
    ['a jump', (h) => h.reveal(0, 0)],
  ]) {
    test(`a letter after ${route} keeps ${what}, which is not selected`, { skip: skipReason }, async () => {
      const h = await openForTyping(doc, 'unselected');
      try {
        await go(h);
        assert.equal(await h.selected(), null);
        await h.type('q');
        assert.equal(await h.text(), doc.replace('Tail', 'qTail'));
      } finally {
        await h.close();
      }
    });
  }
  test(`a letter after a click does nothing at ${what}, which is outlined`, { skip: skipReason }, async () => {
    const between = `Pre.\n\n${block}\n\nTail.\n`;
    const h = await openForTyping(between, 'clicked');
    try {
      await h.click(selector);
      assert.equal((await h.selected())?.[1], 'solid');
      await h.type('q');
      assert.equal(await h.text(), between);
    } finally {
      await h.close();
    }
  });
}

const LC_EXAMPLE = ['```{.gloss}', '\\tx-seh  goodword two', '\\mb-seh  goodword two', '\\lc-seh  goodword two', '\\ge-en   one one', '```'].join('\n');

for (const [label, between, selector, index] of [
  ['an example between two raw HTML blocks', `Pre.\n\n${HH}\n\n${GOOD_EXAMPLE}\n\n${HH}\n`, '.fwmd-gloss', 0],
  ['raw HTML between two raw HTML blocks', `Pre.\n\n${HH}\n\n<section>mid</section>\n\n${HH}\n`, '.fwmd-raw-html', 1],
  ['an example between two examples', `Pre.\n\n${GOOD_EXAMPLE}\n\n${GOOD_EXAMPLE}\n\n${GOOD_EXAMPLE}\n`, '.fwmd-gloss', 1],
  ['an example between an example and raw HTML', `Pre.\n\n${GOOD_EXAMPLE}\n\n${GOOD_EXAMPLE}\n\n${HH}\n`, '.fwmd-gloss', 1],
  ['raw HTML between two examples', `Pre.\n\n${GOOD_EXAMPLE}\n\n${HH}\n\n${GOOD_EXAMPLE}\n`, '.fwmd-raw-html', 0],
  ['an example between raw HTML and an example', `Pre.\n\n${HH}\n\n${GOOD_EXAMPLE}\n\n${GOOD_EXAMPLE}\n`, '.fwmd-gloss', 0],
  ['an example after an example with \\lc', `Pre.\n\n${LC_EXAMPLE}\n\n${GOOD_EXAMPLE}\n`, '.fwmd-gloss', 1],
]) {
  test(`typing at ${label} leaves the start of the file alone (#264)`, { skip: skipReason }, async () => {
    const h = await openForTyping(between, 'between-blocks');
    try {
      const [x, y] = await h.page.eval(`
        const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
        el.scrollIntoView({ block: 'center' });
        const r = el.getBoundingClientRect();
        return [r.left + 4, r.top + Math.min(r.height / 2, 8)];
      `);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await h.page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
      }
      await new Promise((r) => setTimeout(r, 600));
      assert.equal((await h.selected())?.[1], 'solid');
      await h.type('q');
      await h.type('w');
      assert.equal(await h.text(), between);
      assert.equal((await h.selected())?.[1], 'solid');
    } finally {
      await h.close();
    }
  });
}

for (const targetIndex of [0, 1]) {
  test(`clicking a gloss cell in gloss[${targetIndex}] while gloss[1] is selected edits that cell (#264)`, { skip: skipReason }, async () => {
    const doc = `Pre.\n\n${GOOD_EXAMPLE}\n\n${GOOD_EXAMPLE}\n`;
    const h = await openForTyping(doc, `cell-after-sel-${targetIndex}`);
    try {
      const clickAt = async (x, y) => {
        for (const type of ['mousePressed', 'mouseReleased']) {
          await h.page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
        }
      };
      const [ex, ey] = await h.page.eval(`
        const el = document.querySelectorAll('.fwmd-gloss')[1];
        el.scrollIntoView({ block: 'center' });
        const r = el.getBoundingClientRect();
        return [r.left + 4, r.top + Math.min(r.height / 2, 8)];
      `);
      await clickAt(ex, ey);
      await new Promise((r) => setTimeout(r, 300));
      assert.equal((await h.selected())?.[1], 'solid');

      const [cx, cy] = await h.page.eval(`
        const el = document.querySelectorAll('.fwmd-gloss')[${targetIndex}].querySelector('.fwmd-flex-cell-input[data-fwmd-cell="tx"]');
        el.scrollIntoView({ block: 'center' });
        const r = el.getBoundingClientRect();
        return [r.left + r.width / 2, r.top + r.height / 2];
      `);
      await clickAt(cx, cy);
      await new Promise((r) => setTimeout(r, 100));
      await h.type('Z');
      await new Promise((r) => setTimeout(r, 100));
      const out = await h.text();
      assert.ok(out.startsWith('Pre.\n'), `start of file untouched, got: ${JSON.stringify(out.slice(0, 20))}`);
      assert.ok(out.includes('Z'), `expected Z inside gloss[${targetIndex}]`);
    } finally {
      await h.close();
    }
  });
}

test('raw-mode gloss neighbor holds selection and accepts a direct click into its textarea (#264)', { skip: skipReason }, async () => {
  const doc = `Pre.\n\n${GOOD_EXAMPLE}\n\n${GOOD_EXAMPLE}\n`;
  const h = await openForTyping(doc, 'raw-gloss-neighbor');
  try {
    const clickAt = async (x, y) => {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await h.page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
      }
    };
    const [sx, sy] = await h.page.eval(`
      const btn = document.querySelectorAll('.fwmd-gloss')[0].querySelector('.fwmd-gloss-raw-toggle');
      btn.scrollIntoView({ block: 'center' });
      const r = btn.getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    `);
    await clickAt(sx, sy);
    await new Promise((r) => setTimeout(r, 100));

    const [ex, ey] = await h.page.eval(`
      const el = document.querySelectorAll('.fwmd-gloss')[1];
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return [r.left + 4, r.top + Math.min(r.height / 2, 8)];
    `);
    await clickAt(ex, ey);
    await new Promise((r) => setTimeout(r, 600));
    assert.equal((await h.selected())?.[1], 'solid');
    await h.type('q');
    await h.type('w');
    assert.equal(await h.text(), doc);
    assert.equal((await h.selected())?.[1], 'solid');

    const [tx, ty] = await h.page.eval(`
      const el = document.querySelectorAll('.fwmd-gloss')[0].querySelector('textarea.fwmd-gloss-raw');
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return [r.left + 12, r.top + 10];
    `);
    await clickAt(tx, ty);
    await new Promise((r) => setTimeout(r, 100));
    await h.type('Z');
    await new Promise((r) => setTimeout(r, 100));
    const out = await h.text();
    assert.ok(out.startsWith('Pre.\n'), `start of file untouched, got: ${JSON.stringify(out.slice(0, 20))}`);
    assert.ok(out.includes('Z'), 'expected Z inside raw textarea');
  } finally {
    await h.close();
  }
});

test('Backspace deletes the selected example in gloss/gloss/gloss (#264)', { skip: skipReason }, async () => {
  const unique = ['```{.gloss}', '\\tx-seh  middleonly two', '\\mb-seh  middleonly two', '\\ge-en   one one', '```'].join('\n');
  const doc = `Pre.\n\n${GOOD_EXAMPLE}\n\n${unique}\n\n${GOOD_EXAMPLE}\n`;
  const h = await openForTyping(doc, 'backspace-ggg');
  try {
    const [x, y] = await h.page.eval(`
      const el = document.querySelectorAll('.fwmd-gloss')[1];
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return [r.left + 4, r.top + Math.min(r.height / 2, 8)];
    `);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await h.page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    }
    await new Promise((r) => setTimeout(r, 600));
    assert.equal((await h.selected())?.[1], 'solid');
    await h.page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
    await h.page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(await h.text(), `Pre.\n\n${GOOD_EXAMPLE}\n\n${GOOD_EXAMPLE}\n`);
  } finally {
    await h.close();
  }
});

test('typing at an example or raw HTML directly after a standalone attr_line leaves the start of the file alone (#264)', { skip: skipReason }, async () => {
  for (const [doc, selector] of [
    [`Pre.\n\n{.a}\n\n<div>hh</div>\n`, '.fwmd-raw-html'],
    [`Pre.\n\n{.a}\n\n{.b}\n\n${GOOD_EXAMPLE}\n`, '.fwmd-gloss'],
  ]) {
    const h = await openForTyping(doc, 'attr-line-neighbor');
    try {
      const hasAttrLine = await h.page.eval(`return document.querySelectorAll('pre.fwmd-attr-line').length;`);
      assert.equal(hasAttrLine, 1, 'expected one standalone attr_line node directly before target');
      const [x, y] = await h.page.eval(`
        const el = document.querySelector(${JSON.stringify(selector)});
        el.scrollIntoView({ block: 'center' });
        const r = el.getBoundingClientRect();
        return [r.left + 4, r.top + Math.min(r.height / 2, 8)];
      `);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await h.page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
      }
      await new Promise((r) => setTimeout(r, 600));
      assert.equal((await h.selected())?.[1], 'solid');
      await h.type('q');
      await h.type('w');
      assert.equal(await h.text(), doc);
      assert.equal((await h.selected())?.[1], 'solid');
    } finally {
      await h.close();
    }
  }
});

test('selectedBlockGuard keeps outline on right-click and aborted drag, and keeps cell editable on focus drop (#264)', { skip: skipReason }, async () => {
  const doc = `Pre.\n\n${GOOD_EXAMPLE}\n\n${GOOD_EXAMPLE}\n`;
  const h = await openForTyping(doc, 'guard-p2');
  try {
    const clickAt = async (x, y, button = 'left') => {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await h.page.send('Input.dispatchMouseEvent', { type, x, y, button, clickCount: 1 });
      }
    };
    const [ex, ey] = await h.page.eval(`
      const el = document.querySelectorAll('.fwmd-gloss')[1];
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return [r.left + 4, r.top + Math.min(r.height / 2, 8)];
    `);
    const [cx, cy] = await h.page.eval(`
      const el = document.querySelectorAll('.fwmd-gloss')[0].querySelector('.fwmd-flex-cell-input[data-fwmd-cell="tx"]');
      const r = el.getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    `);

    // Select gloss[1].
    await clickAt(ex, ey);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal((await h.selected())?.[1], 'solid');

    // P2 #1a: right-click on a gloss cell keeps gloss[1] outlined and cells locked.
    await clickAt(cx, cy, 'right');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal((await h.selected())?.[1], 'solid');
    assert.equal(
      await h.page.eval(`return document.querySelectorAll('.fwmd-gloss')[0].querySelector('.fwmd-flex-cell-input[data-fwmd-cell="tx"]').contentEditable;`),
      'false',
    );

    // P2 #1b: aborted left-press on a cell that releases without focusing a cell re-locks on mouseup.
    await h.page.eval(`
      const el = document.querySelectorAll('.fwmd-gloss')[0].querySelector('.fwmd-flex-cell-input[data-fwmd-cell="tx"]');
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }));
    `);
    assert.equal((await h.selected())?.[1], 'solid');
    assert.equal(
      await h.page.eval(`return document.querySelectorAll('.fwmd-gloss')[0].querySelector('.fwmd-flex-cell-input[data-fwmd-cell="tx"]').contentEditable;`),
      'false',
    );

    // P2 #2: click into gloss[0] cell, simulate focus dropping to document.body (relatedTarget: null);
    // the cell must stay editable so focusDroppedSurface can restore the caret.
    await clickAt(cx, cy);
    await new Promise((r) => setTimeout(r, 100));
    const cellStateAfterDrop = await h.page.eval(`
      const cell = document.querySelectorAll('.fwmd-gloss')[0].querySelector('.fwmd-flex-cell-input[data-fwmd-cell="tx"]');
      cell.blur();
      return {
        ce: cell.contentEditable,
        locked: document.querySelector('.fwmd-pm').classList.contains('fwmd-block-selected'),
      };
    `);
    assert.equal(cellStateAfterDrop.ce, 'true');
    assert.equal(cellStateAfterDrop.locked, false);

    // Re-clicking gloss[1] edge re-locks and restores solid outline; typing still leaves Pre. alone.
    await clickAt(ex, ey);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal((await h.selected())?.[1], 'solid');
    await h.type('q');
    assert.equal(await h.text(), doc);
  } finally {
    await h.close();
  }
});

/** Composes 'ka' as an input method does, on a computer slow enough that no frame comes between the events. */
async function compose({ page }, key, first = () => {}) {
  await page.send('Emulation.setCPUThrottlingRate', { rate: 8 });
  await first();
  if (key) await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Process', windowsVirtualKeyCode: 229 });
  for (const text of ['k', 'ka']) {
    await page.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  }
  await page.send('Input.insertText', { text: 'ka' });
  await page.send('Emulation.setCPUThrottlingRate', { rate: 1 });
}

test('composing right after Enter puts the text in once', { skip: skipReason }, async () => {
  for (let i = 0; i < 4; i++) {
    const h = await openForTyping('Pre.\n\nTail.\n', 'enter');
    try {
      await h.reveal(4, 4);
      await compose(h, true, () =>
        h.page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }),
      );
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(await h.text(), 'Pre.\n\nka\n\nTail.\n');
      // The doubling needs bad luck with frames; its cause does not.
      const shown = await h.page.eval(`return getComputedStyle(document.querySelectorAll('.fwmd-pm > p')[1]).contentVisibility;`);
      assert.equal(shown, 'visible');
    } finally {
      await h.close();
    }
  }
});

test('composing after a jump to a block with no text after it puts the text in once', { skip: skipReason }, async () => {
  for (let i = 0; i < 4; i++) {
    const doc = `Pre.\n\n${HH}\n`;
    const h = await openForTyping(doc, 'gap');
    try {
      await h.reveal(doc.indexOf('hh'), doc.indexOf('hh') + 2);
      await compose(h, true);
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(await h.text(), `${doc}\nka\n`);
      // The doubling needs bad luck with frames; its cause does not.
      const shown = await h.page.eval(`return getComputedStyle(document.querySelector('.fwmd-pm > p:last-of-type')).contentVisibility;`);
      assert.equal(shown, 'visible');
    } finally {
      await h.close();
    }
  }
});
