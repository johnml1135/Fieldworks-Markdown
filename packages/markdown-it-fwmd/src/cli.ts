#!/usr/bin/env node
// fwmd-html [--html] <file.md | ->              ->  HTML on stdout (default html: false; --html passes raw HTML through)
// fwmd-html --check [options] <file.md | ->...  ->  diagnostics as JSON lines on stderr; exit 1 on an error, 2 on usage/I/O error
import { readFileSync } from 'node:fs';
import MarkdownIt from 'markdown-it';
import fwmd, { check, type WsProps } from './index.js';

const USAGE =
  'usage:\n' +
  '  fwmd-html [--html] [--vernacular <tag>] [--analysis <tag>] [--host-ws <json>] [--] <file.md | ->\n' +
  '  fwmd-html --check [--with-filename] [--ignore <code>] [--vernacular <tag>] [--analysis <tag>] [--host-ws <json>] [--] <file.md | ->...\n' +
  'note: --vernacular and --analysis register tags in hostWs only (they do not set front-matter defaults for .v/.a or gloss tiers).\n';

const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const WS_STRING_KEYS = ['name', 'font', 'direction', 'keyboard'] as const;

function fail(message: string): never {
  process.stderr.write(message.endsWith('\n') ? message : message + '\n');
  process.exit(2);
}

function validateHostTag(tag: string, source: string): void {
  if (RESERVED_KEYS.has(tag.toLowerCase())) {
    fail(`fwmd-html: reserved writing-system key "${tag}" in ${source}`);
  }
}

function validateWsProps(tag: string, raw: unknown): WsProps {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    fail(`fwmd-html: --host-ws entry for "${tag}" must be a JSON object`);
  }
  const obj = raw as Record<string, unknown>;
  const out: WsProps = {};
  for (const key of WS_STRING_KEYS) {
    if (obj[key] === undefined) continue;
    if (typeof obj[key] !== 'string') {
      fail(`fwmd-html: --host-ws entry for "${tag}" property "${key}" must be a string`);
    }
    if (key === 'direction' && obj[key] !== 'ltr' && obj[key] !== 'rtl') {
      fail(`fwmd-html: --host-ws entry for "${tag}" property "direction" must be "ltr" or "rtl"`);
    }
    out[key] = obj[key];
  }
  return out;
}

function addHostTag(hostWs: Record<string, WsProps>, tag: string): void {
  const lower = tag.toLowerCase();
  if (!Object.keys(hostWs).some((k) => k.toLowerCase() === lower)) hostWs[tag] = {};
}

function parseArgs(argv: string[]) {
  let checkMode = false;
  let rawHtml = false;
  let withFilename = false;
  const ignore: string[] = [];
  const hostWs: Record<string, WsProps> = Object.create(null);
  const extraTags: string[] = [];
  let hasHostWs = false;
  const files: string[] = [];
  let afterDoubleDash = false;

  const takeValue = (i: number, name: string, eqValue?: string): [string, number] => {
    if (eqValue !== undefined) return [eqValue, i];
    if (i + 1 >= argv.length) fail(`fwmd-html: missing value for ${name}\n${USAGE}`);
    return [argv[i + 1], i + 1];
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (afterDoubleDash || arg === '-' || !arg.startsWith('-')) {
      files.push(arg);
      continue;
    }
    if (arg === '--') {
      afterDoubleDash = true;
      continue;
    }
    const eq = arg.indexOf('=');
    const name = eq >= 0 ? arg.slice(0, eq) : arg;
    const eqValue = eq >= 0 ? arg.slice(eq + 1) : undefined;

    if (name === '--check' && eqValue === undefined) {
      checkMode = true;
    } else if (name === '--html' && eqValue === undefined) {
      rawHtml = true;
    } else if (name === '--with-filename' && eqValue === undefined) {
      withFilename = true;
    } else if (name === '--ignore') {
      let val: string;
      [val, i] = takeValue(i, name, eqValue);
      const codes = val.split(',').map((s) => s.trim()).filter(Boolean);
      if (codes.length === 0) fail(`fwmd-html: empty value for --ignore\n${USAGE}`);
      ignore.push(...codes);
    } else if (name === '--vernacular' || name === '--analysis') {
      let val: string;
      [val, i] = takeValue(i, name, eqValue);
      const tag = val.trim();
      if (!tag) fail(`fwmd-html: empty value for ${name}\n${USAGE}`);
      validateHostTag(tag, name);
      extraTags.push(tag);
    } else if (name === '--host-ws') {
      let val: string;
      [val, i] = takeValue(i, name, eqValue);
      let parsed: unknown;
      try {
        parsed = JSON.parse(val);
      } catch (err) {
        fail(`fwmd-html: invalid JSON for --host-ws: ${(err as Error).message}`);
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        fail('fwmd-html: --host-ws must be a JSON object mapping BCP-47 tags to writing-system properties');
      }
      for (const [k, v] of Object.entries(parsed)) {
        validateHostTag(k, '--host-ws');
        hostWs[k] = validateWsProps(k, v);
      }
      hasHostWs = true;
    } else {
      fail(`fwmd-html: unknown option: ${arg}\n${USAGE}`);
    }
  }

  for (const tag of extraTags) {
    addHostTag(hostWs, tag);
    hasHostWs = true;
  }

  if (checkMode && rawHtml) fail(`fwmd-html: --check and --html cannot be used together\n${USAGE}`);
  if (files.length === 0) fail(USAGE);
  if (!checkMode && files.length !== 1) fail(`fwmd-html: render mode accepts a single input\n${USAGE}`);
  if (!checkMode && (withFilename || ignore.length > 0)) {
    fail(`fwmd-html: --with-filename and --ignore require --check\n${USAGE}`);
  }
  let seenStdin = false;
  for (const f of files) {
    if (f === '-') {
      if (seenStdin) fail('fwmd-html: stdin (-) can only be specified once');
      seenStdin = true;
    }
  }

  return {
    checkMode,
    rawHtml,
    withFilename,
    ignore,
    hostWs: hasHostWs ? hostWs : undefined,
    files,
  };
}

function readInput(file: string): string {
  try {
    return file === '-' ? readFileSync(0, 'utf8') : readFileSync(file, 'utf8');
  } catch (err) {
    fail(`fwmd-html: ${file}: ${(err as Error).message}`);
  }
}

const opts = parseArgs(process.argv.slice(2));
if (opts.checkMode) {
  const showFile = opts.withFilename || opts.files.length > 1;
  let hasError = false;
  for (const file of opts.files) {
    const src = readInput(file);
    const diags = check(src, {
      ignore: opts.ignore.length ? opts.ignore : undefined,
      hostWs: opts.hostWs,
    });
    for (const d of diags) {
      if (d.severity === 'error') hasError = true;
      const out: Record<string, unknown> = {};
      if (showFile) out.file = file;
      out.severity = d.severity;
      out.code = d.code;
      out.line = d.line;
      if (d.endLine !== undefined) out.endLine = d.endLine;
      if (d.column !== undefined) out.column = d.column;
      if (d.endColumn !== undefined) out.endColumn = d.endColumn;
      out.message = d.message;
      process.stderr.write(JSON.stringify(out) + '\n');
    }
  }
  process.exit(hasError ? 1 : 0);
} else {
  const src = readInput(opts.files[0]);
  const md = new MarkdownIt({ html: opts.rawHtml });
  if (opts.hostWs) md.use(fwmd, { hostWs: opts.hostWs });
  else md.use(fwmd);
  process.stdout.write(md.render(src));
}
