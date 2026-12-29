// The Markdown preview's script: says which declared fonts are not on this machine. Built to dist/fwmd-preview.js.
import {
  type DeclaredFont,
  appendSample,
  dismissFonts,
  fontNoticeElement,
  isFontAvailable,
  missingFonts,
  sessionDismissedFonts,
} from '@fwmd/editor/font-check';

const dismissed = sessionDismissedFonts();
let runId = 0;

/** Text the preview shows in a language, to probe the font with. */
function sampleForTag(tag: string): string {
  if (!tag) return '';
  const lower = tag.toLowerCase();
  let sample = '';
  for (const el of document.querySelectorAll('[lang]')) {
    const lang = (el.getAttribute('lang') || '').toLowerCase();
    if (lang === lower || lang.startsWith(`${lower}-`)) sample = appendSample(sample, el.textContent ?? '');
  }
  return sample;
}

function removeNotice(): void {
  document.querySelector('.fwmd-font-notice')?.remove();
}

function probeAndRender(declared: DeclaredFont[]): void {
  const sampled = declared.map((e) => ({ ...e, sample: sampleForTag(e.tag) }));
  const missing = missingFonts(sampled, dismissed, (font, sample) => isFontAvailable(font, sample));
  removeNotice();
  if (!missing.length || !document.body) return;
  const notice = fontNoticeElement(document, missing, () => {
    dismissFonts(dismissed, missing);
    removeNotice();
  });
  document.body.insertBefore(notice, document.body.firstChild);
}

/** The fonts preview.ts wrote into the page, or none. */
function declaredFonts(): DeclaredFont[] {
  try {
    const list: unknown = JSON.parse(document.querySelector('.fwmd-declared-fonts[data-fonts]')?.getAttribute('data-fonts') || '[]');
    // a raw HTML block can carry the same class, so each entry is checked
    return Array.isArray(list) ? list.filter((e) => typeof e?.font === 'string' && typeof e.tag === 'string') : [];
  } catch {
    return [];
  }
}

function checkFonts(): void {
  const myRun = ++runId;
  const declared = declaredFonts();
  if (!declared.length) {
    removeNotice();
    return;
  }
  const run = () => {
    if (myRun === runId) probeAndRender(declared);
  };
  if (document.fonts?.ready) void document.fonts.ready.then(run, run);
  else run();
}

window.addEventListener('vscode.markdown.updateContent', checkFonts);
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', checkFonts);
else checkFonts();
