(function () {
  'use strict';

  var STORAGE_KEY = 'fwmd.dismissedFonts';
  var DEFAULT_SAMPLE = 'mmmmmmmmmmlli1234567890';
  var BASE_FONTS = ['monospace', 'sans-serif', 'serif'];
  var WIDTH_EPSILON = 0.1;
  var MAX_SAMPLE_CHARS = 24;
  var GENERIC_FAMILIES = {
    serif: true,
    'sans-serif': true,
    monospace: true,
    cursive: true,
    fantasy: true,
    'system-ui': true,
    'ui-serif': true,
    'ui-sans-serif': true,
    'ui-monospace': true,
    emoji: true,
    math: true,
    fangsong: true,
  };

  var dismissed = loadDismissed();
  var cachedCtx = undefined;
  var runId = 0;

  function loadDismissed() {
    var map = Object.create(null);
    try {
      var raw = window.sessionStorage && window.sessionStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (var i = 0; i < parsed.length; i++) {
            if (typeof parsed[i] === 'string' && parsed[i]) {
              map[parsed[i].toLowerCase()] = true;
            }
          }
        }
      }
    } catch (_) {
      // sessionStorage may be unavailable in restricted webviews.
    }
    return map;
  }

  function saveDismissed() {
    try {
      if (window.sessionStorage) {
        window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(Object.keys(dismissed)));
      }
    } catch (_) {
      // Ignore storage errors; in-memory map still deduplicates.
    }
  }

  function stripQuotes(value) {
    var s = String(value || '').trim();
    if (
      s.length >= 2 &&
      ((s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') ||
        (s.charAt(0) === "'" && s.charAt(s.length - 1) === "'"))
    ) {
      return s.slice(1, -1).trim();
    }
    return s;
  }

  function sanitizeFont(name) {
    return stripQuotes(name).replace(/[\u0000-\u001f\u007f'"\\;<>&{}]/g, '').trim();
  }

  function getCanvasContext() {
    if (cachedCtx !== undefined) return cachedCtx;
    try {
      var canvas = document.createElement('canvas');
      cachedCtx = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
    } catch (_) {
      cachedCtx = null;
    }
    return cachedCtx;
  }

  function isLoadedFontFace(lowerFont) {
    var fonts = document.fonts;
    if (!fonts) return false;
    var found = false;
    var check = function (face) {
      if (found || !face || face.status !== 'loaded' || typeof face.family !== 'string') return;
      if (stripQuotes(face.family).toLowerCase() === lowerFont) found = true;
    };
    try {
      if (typeof fonts[Symbol.iterator] === 'function') {
        var it = fonts[Symbol.iterator]();
        for (var step = it.next(); !step.done; step = it.next()) {
          check(step.value);
        }
      } else if (typeof fonts.forEach === 'function') {
        fonts.forEach(check);
      }
    } catch (_) {
      return false;
    }
    return found;
  }

  function isFontAvailable(fontName, sampleText) {
    var safeFont = sanitizeFont(fontName);
    if (!safeFont || GENERIC_FAMILIES[safeFont.toLowerCase()]) return true;
    if (isLoadedFontFace(safeFont.toLowerCase())) return true;

    var ctx = getCanvasContext();
    if (!ctx) return true;

    var extra = sampleText ? Array.from(sampleText.replace(/\s+/g, '')).slice(0, MAX_SAMPLE_CHARS).join('') : '';
    var sample = extra ? DEFAULT_SAMPLE + extra : DEFAULT_SAMPLE;

    try {
      for (var i = 0; i < BASE_FONTS.length; i++) {
        var base = BASE_FONTS[i];
        ctx.font = '72px ' + base;
        var baseWidth = ctx.measureText(sample).width;
        if (typeof baseWidth !== 'number' || !isFinite(baseWidth) || baseWidth <= 0) return true;

        ctx.font = '72px "' + safeFont + '", ' + base;
        var testWidth = ctx.measureText(sample).width;
        if (typeof testWidth !== 'number' || !isFinite(testWidth) || testWidth <= 0) return true;

        if (Math.abs(testWidth - baseWidth) > WIDTH_EPSILON) return true;
      }
      return false;
    } catch (_) {
      return true;
    }
  }

  function sampleForTag(tag) {
    if (!tag) return '';
    var lower = tag.toLowerCase();
    var els = document.querySelectorAll('[lang]');
    var acc = '';
    for (var i = 0; i < els.length && acc.length < MAX_SAMPLE_CHARS; i++) {
      var el = els[i];
      var elLang = (el.getAttribute('lang') || '').toLowerCase();
      if (elLang === lower || elLang.indexOf(lower + '-') === 0) {
        var text = (el.textContent || '').replace(/\s+/g, '');
        if (text) {
          acc = Array.from(acc + text).slice(0, MAX_SAMPLE_CHARS).join('');
        }
      }
    }
    return acc;
  }

  function removeNotice() {
    var existing = document.querySelector('.fwmd-font-notice');
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
  }

  function renderNotice(missing) {
    removeNotice();
    if (!missing.length || !document.body) return;

    var aside = document.createElement('aside');
    aside.className = 'fwmd-font-notice';
    aside.setAttribute('role', 'status');
    aside.setAttribute('aria-live', 'polite');

    var list = document.createElement('div');
    list.className = 'fwmd-font-notice-list';
    for (var i = 0; i < missing.length; i++) {
      var entry = missing[i];
      var item = document.createElement('div');
      item.className = 'fwmd-font-notice-item';
      item.textContent =
        'Missing font: "' + entry.font + '" (' + (entry.name || entry.tag) + ') is not installed on this machine.';
      list.appendChild(item);
    }

    var dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'fwmd-font-notice-dismiss';
    dismissBtn.setAttribute('aria-label', 'Dismiss missing font notice');
    dismissBtn.title = 'Dismiss';
    dismissBtn.textContent = '×';
    dismissBtn.addEventListener('click', function () {
      for (var j = 0; j < missing.length; j++) {
        dismissed[missing[j].font.toLowerCase()] = true;
      }
      saveDismissed();
      removeNotice();
    });

    aside.appendChild(list);
    aside.appendChild(dismissBtn);
    document.body.insertBefore(aside, document.body.firstChild);
  }

  function probeAndRender(declared) {
    var missing = [];
    var seen = Object.create(null);
    for (var i = 0; i < declared.length; i++) {
      var entry = declared[i];
      if (!entry || typeof entry.font !== 'string') continue;
      var safeFont = sanitizeFont(entry.font);
      if (!safeFont || GENERIC_FAMILIES[safeFont.toLowerCase()]) continue;
      var key = safeFont.toLowerCase();
      if (seen[key] || dismissed[key]) continue;
      seen[key] = true;
      var sample = sampleForTag(typeof entry.tag === 'string' ? entry.tag : '');
      if (!isFontAvailable(safeFont, sample)) {
        missing.push({
          font: safeFont,
          tag: typeof entry.tag === 'string' ? entry.tag : '',
          name: typeof entry.name === 'string' && entry.name ? entry.name : (entry.tag || safeFont),
        });
      }
    }
    renderNotice(missing);
  }

  function checkFonts() {
    var myRun = ++runId;
    var marker = document.querySelector('.fwmd-declared-fonts[data-fonts]');
    if (!marker) {
      removeNotice();
      return;
    }

    var raw = marker.getAttribute('data-fonts');
    var declared;
    try {
      declared = JSON.parse(raw || '[]');
    } catch (_) {
      removeNotice();
      return;
    }
    if (!Array.isArray(declared) || declared.length === 0) {
      removeNotice();
      return;
    }

    var fonts = document.fonts;
    if (fonts && fonts.ready && typeof fonts.ready.then === 'function') {
      fonts.ready.then(
        function () {
          if (myRun === runId) probeAndRender(declared);
        },
        function () {
          if (myRun === runId) probeAndRender(declared);
        },
      );
      return;
    }
    probeAndRender(declared);
  }

  window.addEventListener('vscode.markdown.updateContent', checkFonts);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', checkFonts);
  } else {
    checkFonts();
  }
})();
