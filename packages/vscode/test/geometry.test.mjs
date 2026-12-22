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

function buildHarnessHtml({ editable = true, nativeSource = false, text = SAMPLE_DOC, style = '' } = {}) {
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
            nativeSource: ${nativeSource},
            writingSystems: { ar: { fontSizeScale: 1.2 } },
            diagnostics: [],
            diagnosticsVersion: 0,
            customBlockLanguages: []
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
let nativeSourceUrl;
let longUrl;
let tallUrl;
let boxedUrl;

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
  const nsFile = join(tmpDir, 'native-source.html');
  writeFileSync(editFile, buildHarnessHtml({ editable: true }));
  writeFileSync(roFile, buildHarnessHtml({ editable: false }));
  writeFileSync(nsFile, buildHarnessHtml({ editable: true, nativeSource: true }));
  editUrl = pathToFileURL(editFile).href;
  readonlyUrl = pathToFileURL(roFile).href;
  nativeSourceUrl = pathToFileURL(nsFile).href;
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

test('desktop (1120px): single toolbar row, modes, Aa drawer, Alt+/ menu search, no overlap', { skip: skipReason }, async () => {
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
      return {
        scrollWidth: document.documentElement.scrollWidth,
        mainHeight: rect(main).height,
        fmVisible: isVisible(fm),
        btnCount: btns.length,
        outOfBounds: btns.filter((b) => b.r.left < -0.5 || b.r.right > 1120.5).map((b) => b.text),
        pairOverlaps,
        rtlOverlap: rtlNum && rtlToggle ? overlaps(rect(rtlNum), rect(rtlToggle)) : false,
      };
    `);
    assert.ok(initial.scrollWidth <= 1121, `horizontal overflow: ${initial.scrollWidth}`);
    assert.ok(initial.mainHeight <= 52, `toolbar wrapped to ${initial.mainHeight}px`);
    assert.equal(initial.fmVisible, false, 'inline frontmatter strip should be hidden when toolbar is shown');
    assert.ok(initial.btnCount >= 10, `expected >=10 visible toolbar buttons, got ${initial.btnCount}`);
    assert.deepEqual(initial.outOfBounds, [], 'toolbar buttons overflow viewport');
    assert.deepEqual(initial.pairOverlaps, [], 'toolbar buttons overlap each other');
    assert.equal(initial.rtlOverlap, false, 'RTL gloss Source toggle overlaps example number');

    // Click Aa to expand Gmail-style formatting row
    const aa = await page.eval(`
      ${HELPERS}
      const btn = [...document.querySelectorAll('.fwmd-toolbar button')].find((b) => b.textContent?.trim() === 'Aa');
      btn.click();
      await wait(50);
      const row = document.querySelector('.fwmd-toolbar-format-row');
      const visible = isVisible(row);
      const rowBtns = [...row.querySelectorAll('button')].filter(isVisible).length;
      btn.click();
      await wait(30);
      return { visible, rowBtns, hiddenAfter: !isVisible(row) };
    `);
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

    // Toggle Current -> Source -> Rich
    const modes = await page.eval(`
      ${HELPERS}
      const clickMode = async (label) => {
        const b = [...document.querySelectorAll('.fwmd-toolbar button')].find((x) => x.innerText?.trim() === label);
        b.click();
        await wait(80);
      };
      const divEl = document.querySelector('.fwmd-div');
      const divBorderStyle = divEl ? getComputedStyle(divEl).borderStyle : '';
      const divLabel = divEl ? divEl.getAttribute('data-fwmd-label') : '';

      await clickMode('Current');
      const currentInput = document.querySelector('.fwmd-current-source-input');
      const currentVisible = isVisible(currentInput);
      const currentSyntaxSpans = document.querySelectorAll('.fwmd-current-source-card .fwmd-code-highlight span').length;

      await clickMode('Source');
      const fullSrc = document.querySelector('.fwmd-full-source');
      const sourceVisible = isVisible(fullSrc);
      const sourceScrollTop = fullSrc?.scrollTop ?? -1;
      const sourceSyntaxSpans = document.querySelectorAll('.fwmd-full-source-wrap .fwmd-code-highlight span').length;
      const pmHidden = !isVisible(document.querySelector('.fwmd-pm'));

      await clickMode('Rich');
      const pmBack = isVisible(document.querySelector('.fwmd-pm'));
      return {
        divBorderStyle,
        divLabel,
        currentVisible,
        currentSyntaxSpans,
        sourceVisible,
        sourceScrollTop,
        sourceSyntaxSpans,
        pmHidden,
        pmBack,
      };
    `);
    assert.equal(modes.divBorderStyle.includes('dashed'), false, 'fenced_div must not use dashed border');
    assert.ok(modes.divLabel && modes.divLabel.includes('RTL'), `expected RTL language label on fenced_div, got ${modes.divLabel}`);
    assert.equal(modes.currentVisible, true, 'Current mode should render inline Markdown textarea');
    assert.ok(modes.currentSyntaxSpans > 0, 'Current mode should render syntax-highlighted spans');
    assert.equal(modes.sourceVisible, true, 'Source mode should render full source textarea');
    assert.equal(modes.sourceScrollTop, 0, 'Source mode should start scrolled to top');
    assert.ok(modes.sourceSyntaxSpans > 0, 'Source mode should render syntax-highlighted spans');
    assert.equal(modes.pmHidden, true, 'ProseMirror DOM should hide in Source mode');
    assert.equal(modes.pmBack, true, 'Rich mode should restore ProseMirror DOM');
  } finally {
    await close();
  }
});

test('nativeSource mode: clicking Source emits openAsText and keeps Rich view intact', { skip: skipReason }, async () => {
  const { page, close } = await openPage(browserWsUrl, nativeSourceUrl, 1120, 820);
  try {
    const res = await page.eval(`
      ${HELPERS}
      const btn = [...document.querySelectorAll('.fwmd-toolbar button')].find((b) => b.innerText?.trim() === 'Source');
      btn.click();
      await wait(50);
      return {
        sent: window.__sent.map((m) => m.type),
        pmVisible: isVisible(document.querySelector('.fwmd-pm')),
      };
    `);
    assert.equal(res.sent.includes('openAsText'), true, 'clicking Source with nativeSource should post openAsText');
    assert.equal(res.pmVisible, true, 'nativeSource hook should keep ProseMirror visible while host opens native editor');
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

test('regressions: Source flush & merge conflict guard, Current flushRequest/Escape/same-length undo, bubble menu, Link focus/anchor, ResizeObserver', { skip: skipReason }, async () => {
  const { page, close } = await openPage(browserWsUrl, editUrl, 1120, 820);
  try {
    // 1. Source mode: immediate edit -> switch to Rich emits onChange before 150ms debounce; merge conflict stays in Source mode
    const sourceRes = await page.eval(`
      ${HELPERS}
      const clickMode = async (label) => {
        const b = [...document.querySelectorAll('.fwmd-toolbar button')].find((x) => x.innerText?.trim() === label);
        b.click();
        await wait(30);
      };
      const editCountBefore = window.__sent.filter((m) => m.type === 'change').length;
      await clickMode('Source');
      const fullSrc = document.querySelector('.fwmd-full-source');
      fullSrc.value = fullSrc.value.replace('Geometry Test', 'Immediate source edit');
      fullSrc.dispatchEvent(new Event('input', { bubbles: true }));
      // Immediately click Rich before 150ms timer
      await clickMode('Rich');
      const afterImmediateEdits = window.__sent.filter((m) => m.type === 'change');
      const lastEdit = afterImmediateEdits[afterImmediateEdits.length - 1];
      const headingNow = document.querySelector('.fwmd-pm h2')?.textContent || '';

      // Now enter merge conflict in Source mode and try switching to Rich
      await clickMode('Source');
      const fullSrc2 = document.querySelector('.fwmd-full-source');
      const conflictText = fullSrc2.value + '\\n<<<<<<< HEAD\\na\\n=======\\nb\\n>>>>>>> branch\\n';
      fullSrc2.value = conflictText;
      fullSrc2.dispatchEvent(new Event('input', { bubbles: true }));
      await clickMode('Rich');
      const stayedInSource = document.querySelector('.fwmd-editor').getAttribute('data-fwmd-mode') === 'source';
      const sourceStillVisible = isVisible(document.querySelector('.fwmd-full-source'));
      const pmStillHidden = !isVisible(document.querySelector('.fwmd-pm'));

      // Fix conflict and switch back to Rich
      const fullSrc3 = document.querySelector('.fwmd-full-source');
      fullSrc3.value = fullSrc3.value.replace(/<<<<<<< HEAD[\\s\\S]*>>>>>>> branch\\n?/, 'Resolved paragraph.\\n');
      fullSrc3.dispatchEvent(new Event('input', { bubbles: true }));
      await clickMode('Rich');
      const recoveredMode = document.querySelector('.fwmd-editor').getAttribute('data-fwmd-mode');
      return {
        emittedCountDelta: afterImmediateEdits.length - editCountBefore,
        lastEditHasText: Boolean(lastEdit && JSON.stringify(lastEdit).includes('Immediate source edit')),
        headingNow,
        stayedInSource,
        sourceStillVisible,
        pmStillHidden,
        recoveredMode,
      };
    `);
    assert.ok(sourceRes.emittedCountDelta >= 1, 'Source mode must flush onChange immediately on mode switch');
    assert.equal(sourceRes.lastEditHasText, true, 'flushed onChange must include immediate Source edit');
    assert.equal(sourceRes.headingNow, 'Immediate source edit', 'Rich view must update from flushed Source edit');
    assert.equal(sourceRes.stayedInSource, true, 'merge conflict must keep editor in Source mode');
    assert.equal(sourceRes.sourceStillVisible, true, 'merge conflict must keep full-source textarea mounted');
    assert.equal(sourceRes.pmStillHidden, true, 'merge conflict must not unhide stale ProseMirror DOM');
    assert.equal(sourceRes.recoveredMode, 'rich', 'fixing conflict must allow switching back to Rich');

    // 2. Current mode: bubble menu hidden, flushRequest commits uncommitted edit without losing focus, Escape exits to Rich
    const currentRes = await page.eval(`
      ${HELPERS}
      const clickMode = async (label) => {
        const b = [...document.querySelectorAll('.fwmd-toolbar button')].find((x) => x.innerText?.trim() === label);
        b.click();
        await wait(40);
      };
      // Click into Resolved paragraph
      const paras = [...document.querySelectorAll('.fwmd-pm p')];
      const targetP = paras.find((p) => p.textContent.includes('Resolved paragraph')) || paras[0];
      const range = document.createRange();
      range.selectNodeContents(targetP);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      await wait(40);
      const bubbleInRich = isVisible(document.querySelector('.fwmd-bubble-menu'));

      await clickMode('Current');
      await wait(40);
      const bubbleInCurrent = isVisible(document.querySelector('.fwmd-bubble-menu'));

      const inp = document.querySelector('.fwmd-current-source-input');
      inp.focus();
      inp.value = 'Edited live without blur.';
      inp.setSelectionRange(6, 6);
      inp.dispatchEvent(new Event('input', { bubbles: true }));

      // Simulate Ctrl+S flushRequest from VS Code
      window.postMessage({ type: 'flushRequest', id: 99 }, '*');
      await wait(30);
      const flushMsg = window.__sent.find((m) => m.type === 'flushDone' && m.id === 99);
      const activeIsStillTextarea = document.activeElement?.classList?.contains('fwmd-current-source-input');
      const caretAfterFlush = document.activeElement?.selectionStart;

      // Press Escape -> should exit Current back to Rich and focus .fwmd-pm
      const activeInp = document.activeElement;
      activeInp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await wait(40);
      const modeAfterEsc = document.querySelector('.fwmd-editor').getAttribute('data-fwmd-mode');
      const cardGone = !document.querySelector('.fwmd-current-source-card');
      const pmFocused = document.activeElement?.classList?.contains('fwmd-pm') || document.querySelector('.fwmd-pm').contains(document.activeElement);
      return {
        bubbleInRich,
        bubbleInCurrent,
        flushTextHasEdit: Boolean(flushMsg && flushMsg.text.includes('Edited live without blur.')),
        activeIsStillTextarea,
        caretAfterFlush,
        modeAfterEsc,
        cardGone,
        pmFocused,
      };
    `);
    assert.equal(currentRes.bubbleInCurrent, false, 'bubble menu must stay hidden in Current mode');
    assert.equal(currentRes.flushTextHasEdit, true, 'flushRequest in Current mode must commit live textarea text');
    assert.equal(currentRes.activeIsStillTextarea, true, 'flushRequest must preserve focus in Current textarea');
    assert.equal(currentRes.caretAfterFlush, 6, 'flushRequest must preserve caret position in Current textarea');
    assert.equal(currentRes.modeAfterEsc, 'rich', 'Escape in Current mode must switch back to Rich');
    assert.equal(currentRes.cardGone, true, 'Escape in Current mode must remove Current widget');
    assert.equal(currentRes.pmFocused, true, 'Escape in Current mode must focus visible ProseMirror editor');

    // 3. Alt+/ -> Link when Aa row is collapsed: Link input keeps focus and popover is anchored (top > 20)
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

    // 4. Auto-sized highlighted textarea ResizeObserver adjusts height when viewport narrows
    await page.send('Emulation.setDeviceMetricsOverride', {
      width: 1120,
      height: 820,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const wideH = await page.eval(`
      ${HELPERS}
      const clickMode = async (label) => {
        const b = [...document.querySelectorAll('.fwmd-toolbar button')].find((x) => x.innerText?.trim() === label);
        b.click();
        await wait(40);
      };
      await clickMode('Current');
      const inp = document.querySelector('.fwmd-current-source-input');
      inp.value = 'Long line for wrapping test '.repeat(12).trim();
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      await wait(40);
      return inp.clientHeight;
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
      const inp = document.querySelector('.fwmd-current-source-input');
      return { clientHeight: inp.clientHeight, scrollHeight: inp.scrollHeight };
    `);
    assert.ok(narrowDims.clientHeight > wideH, `expected Current textarea height to grow on narrow resize (${wideH} -> ${narrowDims.clientHeight})`);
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

test('Current <-> Rich toggle across .fwmd-v, gloss cell, heading, paragraph, table, fenced_div has zero errors or leftovers', { skip: skipReason }, async () => {
  const { page, close } = await openPage(browserWsUrl, editUrl, 1120, 820);
  try {
    const targets = await page.eval(`
      const pick = (sel) => {
        const el = document.querySelector(sel);
        const r = el.getBoundingClientRect();
        return { sel, x: r.left + Math.min(20, r.width / 2), y: r.top + r.height / 2 };
      };
      return [
        pick('.fwmd-pm h2'),
        pick('.fwmd-pm .fwmd-v'),
        pick('.fwmd-gloss .fwmd-flex-cell'),
        pick('.fwmd-pm table td'),
        pick('.fwmd-div p'),
      ];
    `);

    for (const target of targets) {
      await page.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: target.x,
        y: target.y,
        button: 'left',
        clickCount: 1,
      });
      await page.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: target.x,
        y: target.y,
        button: 'left',
        clickCount: 1,
      });

      const cycle = await page.eval(`
        ${HELPERS}
        await wait(30);
        const clickMode = async (label) => {
          const b = [...document.querySelectorAll('.fwmd-toolbar button')].find((x) => x.innerText?.trim() === label);
          b.click();
          await wait(50);
        };
        await clickMode('Current');
        const cardVisible = isVisible(document.querySelector('.fwmd-current-source-card'));
        const cardVal = document.querySelector('.fwmd-current-source-input')?.value ?? '';
        await clickMode('Rich');
        const leftoverCards = document.querySelectorAll('.fwmd-current-source-card').length;
        const leftoverHidden = document.querySelectorAll('.fwmd-current-source-hidden').length;
        return {
          cardVisible,
          cardVal,
          leftoverCards,
          leftoverHidden,
          errors: window.__errors.slice(),
        };
      `);

      assert.equal(cycle.cardVisible, true, `Current card should appear for ${target.sel}`);
      if (target.sel.includes('fwmd-flex-cell')) {
        assert.ok(cycle.cardVal.includes('\\tx-seh'), `Current card for gloss cell should open gloss Markdown, got: ${cycle.cardVal}`);
      }
      assert.equal(cycle.leftoverCards, 0, `no leftover Current card after returning to Rich from ${target.sel}`);
      assert.equal(cycle.leftoverHidden, 0, `no leftover hidden block after returning to Rich from ${target.sel}`);
      assert.deepEqual(cycle.errors, [], `zero errors cycling Current<->Rich from ${target.sel}`);
    }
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

test('revealRange from source mode with focus: false leaves the focus where it was', { skip: skipReason }, async () => {
  const { page, close } = await openPage(browserWsUrl, longUrl, 900, 600);
  try {
    await page.eval(`
      ${HELPERS}
      [...document.querySelectorAll('.fwmd-toolbar button')].find((b) => b.innerText?.trim() === 'Source').click();
      await wait(80);
      const other = document.body.appendChild(document.createElement('input'));
      other.id = 'elsewhere';
      other.style.position = 'fixed';
      other.focus();
    `);
    const r = await reveal(page, 'needle', false);
    assert.equal(await page.eval('return document.activeElement.id;'), 'elsewhere');
    assert.ok(r.top >= r.toolbar - 1 && r.bottom <= r.height + 1, `not on screen: ${JSON.stringify(r)}`);
    assert.deepEqual([r.last.anchor, r.last.head], [r.from, r.to]);
  } finally {
    await close();
  }
});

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
      [...document.querySelectorAll('.fwmd-toolbar button')].find((b) => b.innerText?.trim() === 'Source').click();
      await wait(80);
      const box = document.querySelector('.fwmd-full-source');
      box.value = '<<<<<<< ours\\na\\n=======\\nb\\n>>>>>>> theirs\\n';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      const other = document.body.appendChild(document.createElement('input'));
      other.id = 'elsewhere';
      other.focus();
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
    async mode(name) {
      await page.eval(`
        [...document.querySelectorAll('.fwmd-mode-btn')].find((b) => b.textContent.startsWith('${name}')).setAttribute('data-pick', '');
      `);
      await tools.click('.fwmd-mode-btn[data-pick]');
      await page.eval(`document.querySelector('[data-pick]').removeAttribute('data-pick');`);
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

test('Current mode takes the keyboard, so typing never replaces a block; a leading joiner stays first', { skip: skipReason }, async () => {
  const file = join(tmpDir, 'units.html');
  writeFileSync(file, buildHarnessHtml({ text: UNIT_DOC }));
  const url = pathToFileURL(file).href;
  const run = (body) => withEditor(url, body);
  const cell = (tier, morph = 0) => `[data-fwmd-cell="${tier}"][data-word="0"][data-morph="${morph}"]`;

  // From each place: Current, type, Rich, type. Nothing that was there goes away.
  for (const start of [cell('ge'), '.fwmd-gloss-num', '.fwmd-raw-html', '.fwmd-caption', '.fwmd-attr-line']) {
    await run(async ({ click, mode, type, focused, text }) => {
      await click(start);
      await mode('Cur');
      assert.match(await focused(), /fwmd-current-source-input/, start);
      await type('Z');
      await mode('Rich');
      await type('Y');
      const now = await text();
      assert.match(now, /Z/, start);
      const kept = now.replace(/[ZY]/g, '').replace(/[ \t]+/g, ' ');
      for (const part of ['\\mb ab -cd', '<div>hi</div>', 'x.png', '{lang=fr}', 'bonjour', 'end']) {
        assert.ok(kept.includes(part), `${start}: ${part} is gone from ${JSON.stringify(now)}`);
      }
    });
  }

  // The source box opens at the cell's place, and Rich goes back into the cell.
  await run(async ({ page, click, mode, type, text }) => {
    // The click lands in the middle of the word; End puts the caret after it.
    await click(cell('ge'));
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
    await mode('Cur');
    await type('Z');
    await mode('Rich');
    await type('Y');
    assert.match((await text()).replace(/ +/g, ' '), /\\ge houseZY -PL/);
  });

  // In Current mode, a click on another block shown as one unit opens its source.
  for (const other of ['.fwmd-gloss-num', '.fwmd-raw-html']) {
    await run(async ({ click, mode, type, focused, text }) => {
      await click('.fwmd-pm p');
      await mode('Cur');
      await click(other);
      assert.match(await focused(), /fwmd-current-source-input/, other);
      await type('Z');
      const now = await text();
      assert.ok(now.includes('<div>hi</div>') && now.includes('\\ge house -PL'), JSON.stringify(now));
    });
  }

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

test('Current mode: a click opens the clicked block, arrows go between boxes, and a drag still selects', { skip: skipReason }, async () => {
  // Each target, and the text of the source line the caret must be on.
  const targets = [
    [`byText('.ProseMirror li p', 'two')`, '- two'],
    [`byText('.ProseMirror pre', 'code')`, 'code'],
    [`byText('.ProseMirror td', 'd')`, '| c | d |'],
    [`byText('.ProseMirror blockquote p', 'quoted text')`, '> quoted text'],
    [`byText('.ProseMirror p', 'second inside')`, 'second inside'],
    [`document.querySelector('[data-fwmd-cell="ge"]')`, '\\ge house dog'],
    [`document.querySelector('.fwmd-caption')`, '![Cap tion](x.png)'],
    [`byText('.ProseMirror p', 'End para.')`, 'End para.'],
    [`byText('.ProseMirror p', 'Intro para.')`, 'Intro para.'],
  ];
  const find = (target) => `
    const byText = (s, t) => [...document.querySelectorAll(s)].find(
      (e) => e.textContent === t && !e.closest('.fwmd-current-source-card'));
    const el = ${target};
  `;
  const pointIn = (page, target) =>
    page.eval(`${find(target)}
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.x + Math.min(r.width, 60) / 2, y: r.y + r.height / 2 };
    `);
  const boxLine = (page) =>
    page.eval(`
      const a = document.activeElement;
      if (!a.classList.contains('fwmd-current-source-input')) return 'not in a box: ' + a.className;
      const from = a.value.lastIndexOf('\\n', a.selectionStart - 1) + 1;
      return a.value.slice(from).split('\\n')[0];
    `);
  const mouse = (page, type, at) =>
    page.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  const press = async (page, key, windowsVirtualKeyCode = { ArrowUp: 38, ArrowDown: 40, Enter: 13, End: 35 }[key]) => {
    // Enter puts a line break in the box only as a key with text.
    const down = key === 'Enter' ? { type: 'keyDown', text: '\r' } : { type: 'rawKeyDown' };
    await page.send('Input.dispatchKeyEvent', { ...down, key, code: key, windowsVirtualKeyCode });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode });
  };

  // On a short page, and on one long enough to scroll.
  const filler = Array.from({ length: 30 }, (_, i) => `Filler ${i}.\n\n`).join('');
  for (const [name, source] of [
    ['short', CLICK_DOC],
    ['scrolled', CLICK_DOC.replace('Intro para.', filler + 'Intro para.') + '\n' + filler],
  ]) {
    const file = join(tmpDir, `clicks-${name}.html`);
    writeFileSync(file, buildHarnessHtml({ text: source }));
    await withEditor(pathToFileURL(file).href, async ({ page, wait, click, mode, type, text }) => {
      const clickOn = async (target) => {
        const at = await pointIn(page, target);
        await mouse(page, 'mousePressed', at);
        await mouse(page, 'mouseReleased', at);
        await wait();
      };
      await click('.fwmd-pm p');
      await mode('Cur');
      // Down the page and back, each click from another block's open box.
      for (const [target, line] of [...targets, ...targets.slice(0, -1).reverse()]) {
        await clickOn(target);
        assert.equal(await boxLine(page), line, `${name}: ${target}`);
      }
      // What is typed lands in the clicked block.
      await clickOn(targets.at(-1)[0]);
      await clickOn(targets[0][0]);
      await type('W');
      await clickOn(targets[1][0]);
      const now = await text();
      assert.match(now, /- one\n- [a-z]*W[a-z]*\n\n```\ncode\n```/, name);
    });
  }

  const file = join(tmpDir, 'arrows.html');
  writeFileSync(file, buildHarnessHtml({ text: CLICK_DOC }));
  await withEditor(pathToFileURL(file).href, async ({ page, wait, click, mode, type, text }) => {
    const box = () =>
      page.eval(`const a = document.activeElement; return [a.value.split('\\n')[0].slice(0, 9), a.selectionStart, a.value.length];`);
    const arrow = async (key) => {
      await press(page, key);
      await wait();
      return box();
    };
    await click('.fwmd-pm p');
    await mode('Cur');
    // The front matter has no box, so the first one stays.
    assert.equal((await arrow('ArrowUp'))[0], 'Intro par');
    const seen = [];
    for (let i = 0; i < 24; i++) {
      const [first, at] = await arrow('ArrowDown');
      seen.push(first === 'start wra' ? `wrapped@${at > 0}` : first);
    }
    assert.deepEqual(
      [...new Set(seen)],
      ['```{.glos', '![Cap tio', '- one', '```', '| a | b |', '> quoted ', '::: note', 'wrapped@false', 'wrapped@true', 'End para.'],
    );
    // Up goes into the last line of the box before, and leaves a wrapped line only from its top.
    const [, at, length] = await arrow('ArrowUp');
    assert.equal(at, length);
    const up = [];
    for (let i = 0; i < 8 && up.at(-1) !== '::: note'; i++) up.push((await arrow('ArrowUp'))[0]);
    assert.ok(up.length > 1 && up.at(-1) === '::: note', JSON.stringify(up));
    assert.ok(up.slice(0, -1).every((first) => first === 'start wra'), JSON.stringify(up));

    // While an input method composes, the arrows are its own.
    const before = await box();
    await press(page, 'ArrowUp', 229);
    await wait();
    assert.deepEqual(await box(), before);

    // A box written as two blocks: Down goes past both.
    await click('.fwmd-pm p');
    await press(page, 'End');
    await press(page, 'Enter');
    await press(page, 'Enter');
    await type('New.');
    assert.equal((await arrow('ArrowDown'))[0], '```{.glos');
    assert.equal((await arrow('ArrowUp'))[0], 'New.');
    assert.match(await text(), /Intro para\.\n\nNew\.\n\n```\{\.gloss\}/);
  });

  // A double click below a tall box: the first press moves the page, and the second must not open what
  // slid under the pointer.
  const rows = Array.from({ length: 14 }, (_, i) => `| r${i} | x |`).join('\n');
  const after = Array.from({ length: 8 }, (_, i) => `Below ${i}.`).join('\n\n');
  const tall = join(tmpDir, 'double.html');
  writeFileSync(tall, buildHarnessHtml({ text: `Intro para.\n\n| a | b |\n|---|---|\n${rows}\n\n${after}\n` }));
  await withEditor(pathToFileURL(tall).href, async ({ page, wait, click, mode }) => {
    await click('.fwmd-pm p');
    await mode('Cur');
    const open = await pointIn(page, `document.querySelector('.ProseMirror td')`);
    await mouse(page, 'mousePressed', open);
    await mouse(page, 'mouseReleased', open);
    await wait();
    const at = await pointIn(page, `byText('.ProseMirror p', 'Below 2.')`);
    for (const clickCount of [1, 2]) {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await page.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount });
      }
      await wait();
    }
    assert.equal(await boxLine(page), 'Below 2.');
  });

  // A drag over several blocks selects them, and typing replaces them.
  await withEditor(pathToFileURL(file).href, async ({ page, wait, click, mode, type, text }) => {
    await click('.fwmd-pm p');
    await mode('Cur');
    const from = await pointIn(page, targets[0][0]);
    const to = await page.eval(`${find(targets[3][0])}
      const r = el.getBoundingClientRect();
      return { x: r.x + 20, y: r.y + r.height / 2 };
    `);
    await mouse(page, 'mousePressed', from);
    await mouse(page, 'mouseMoved', { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 });
    await mouse(page, 'mouseMoved', to);
    await mouse(page, 'mouseReleased', to);
    await wait();
    const selected = await page.eval('return getSelection().toString();');
    assert.ok(selected.includes('code') && selected.includes('qu'), JSON.stringify(selected));
    await type('Z');
    const now = await text();
    assert.ok(now.includes('Z') && !now.includes('| c | d |'), JSON.stringify(now));
  });
});

test('Current mode: a click below a box that was left open shows the file, with the keyboard in its box', { skip: skipReason }, async () => {
  const source = 'Intro.\n\n```{.gloss}\n\\tx ab\n\\mb ab\n\\ge cd\n```\n\nAfter one.\n\nAfter two.\n';
  const file = join(tmpDir, 'unclosed.html');
  writeFileSync(file, buildHarnessHtml({ text: source }));
  await withEditor(pathToFileURL(file).href, async ({ page, click, mode, type, focused, text }) => {
    await click('.fwmd-pm p');
    await mode('Cur');
    await click('[data-fwmd-cell="ge"]');
    await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35, modifiers: 2 });
    await type('Z');
    await click('.ProseMirror > p:last-of-type');
    assert.match(await focused(), /fwmd-current-source-input/);
    assert.match(await page.eval('return document.activeElement.value;'), /```Z\n\nAfter one\.\n\nAfter two\./);
    assert.equal(await text(), source.replace('```\n\nAfter', '```Z\n\nAfter'));
  });
});

test('a new footnote is written with the slash menu, and is not offered from a gloss cell', { skip: skipReason }, async () => {
  const source = 'Word\n\n```{.gloss}\n\\tx ab\n\\mb ab\n\\ge cd\n```\n';
  const file = join(tmpDir, 'footnote.html');
  writeFileSync(file, buildHarnessHtml({ text: source }));
  await withEditor(pathToFileURL(file).href, async ({ page, wait, click, type, text }) => {
    const press = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
      await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode, modifiers });
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode, modifiers });
      await wait();
    };
    const offered = () =>
      page.eval(`return [...document.querySelectorAll('.fwmd-menu-search-title')].map((e) => e.textContent);`);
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
