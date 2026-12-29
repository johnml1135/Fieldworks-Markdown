// Verifies the release assets of one version before they are attached or published.
// Usage (from a checkout of the release tag): node <path>/check-release-assets.mjs <dir> <version> [--release]
// <dir> must hold exactly: markdown-it-fwmd-<v>.tgz and fwmd-editor-<v>.tgz, where <version> is the release
// version (the tag without its v, matching packages/editor/package.json) and <v> is each npm package's version
// in this checkout. Checks names and versions inside each file, the licence in each, and that @fwmd/editor
// pins the workspace version of markdown-it-fwmd. With --release (a real tag or a publish) each package
// CHANGELOG.md must have no entries left under "Unreleased": renaming that heading to the version is part of
// releasing. Fails listing everything wrong.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [dir, version, mode] = process.argv.slice(2);
if (!dir || !version) {
  console.error("usage: node scripts/check-release-assets.mjs <dir> <version> [--release]");
  process.exit(2);
}
const problems = [];
const bad = (m) => problems.push(m);
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const run = (cmd, args) => execFileSync(cmd, args, { maxBuffer: 1 << 28 });

const editor = readJson("packages/editor/package.json");
const lib = readJson("packages/markdown-it-fwmd/package.json");

if (editor.version !== version) bad(`packages/editor/package.json is ${editor.version}, the tag says ${version}`);
if (editor.dependencies["markdown-it-fwmd"] !== lib.version)
  bad(`@fwmd/editor pins markdown-it-fwmd ${editor.dependencies["markdown-it-fwmd"]}, workspace is ${lib.version}`);

if (mode === "--release") {
  for (const pkg of ["editor", "markdown-it-fwmd"]) {
    const file = `packages/${pkg}/CHANGELOG.md`;
    const m = /^## Unreleased[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(readFileSync(file, "utf8"));
    if (m && m[1].trim()) bad(`${file} still has entries under "Unreleased"; rename that heading to the version`);
  }
}

const expected = new Map([
  [`markdown-it-fwmd-${lib.version}.tgz`, "lib"],
  [`fwmd-editor-${editor.version}.tgz`, "editor"],
]);
const found = readdirSync(dir);
for (const f of found) if (!expected.has(f)) bad(`unexpected file ${f}`);
for (const f of expected.keys()) if (!found.includes(f)) bad(`missing ${f}`);

for (const [file, pkg] of [
  [`markdown-it-fwmd-${lib.version}.tgz`, lib],
  [`fwmd-editor-${editor.version}.tgz`, editor],
]) {
  if (!found.includes(file)) continue;
  const path = join(dir, file);
  const names = run("tar", ["-tzf", path]).toString().split("\n");
  if (!names.includes("package/LICENSE")) bad(`${path} lacks LICENSE`);
  if (names.some((n) => n.endsWith(".map") || n.includes("/test/"))) bad(`${path} holds source maps or tests`);
  const m = JSON.parse(run("tar", ["-xOzf", path, "package/package.json"]));
  if (m.name !== pkg.name || m.version !== pkg.version) bad(`${path} manifest says ${m.name}@${m.version}`);
}

if (problems.length) {
  console.error(`::error::release assets for ${version} are wrong:\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
console.log(`ok: ${[...expected.keys()].join(", ")}`);
