// Stages the npm tarballs in <dir> with trusted publishing (OIDC), skipping any version already on the registry.
// Usage: node scripts/publish-npm.mjs <dir> [--dry-run]
// `npm stage publish` uploads each version as staged: not installable until a maintainer approves it with 2FA on
// npmjs.com or `npm stage approve <id>`. The trusted publishers allow staging only (the npm default since 2026-09-03;
// a direct `npm publish` got E403 "OIDC permission denied" on v0.2.0). Order: markdown-it-fwmd first, because
// @fwmd/editor depends on it; approve it first too. Needs npm >= 11.5.1 and, when not a dry run, a GitHub Actions
// job with id-token: write whose workflow is registered as the package's trusted publisher.
import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const [dir, flag] = process.argv.slice(2);
if (!dir) {
  console.error("usage: node scripts/publish-npm.mjs <dir> [--dry-run]");
  process.exit(2);
}
const dry = flag === "--dry-run";
const order = ["markdown-it-fwmd", "@fwmd/editor"];
const tarballs = readdirSync(dir).filter((f) => f.endsWith(".tgz"));
const manifest = (file) =>
  JSON.parse(execFileSync("tar", ["-xOzf", join(dir, file), "package/package.json"], { encoding: "utf8" }));
const pkgs = tarballs.map((file) => ({ file, ...manifest(file) }));
for (const p of pkgs) if (!order.includes(p.name)) throw new Error(`unexpected package ${p.name}`);
pkgs.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));

// `npm view` prints the version when it exists, and fails with E404 when it does not; any other failure is real.
function onRegistry(name, version) {
  const r = spawnSync("npm", ["view", `${name}@${version}`, "version"], { encoding: "utf8" });
  if (r.status === 0 && r.stdout.trim() === version) return true;
  if (r.status !== 0 && /E404/.test(r.stderr)) return false;
  throw new Error(`npm view ${name}@${version} failed: ${r.stderr || r.stdout}`);
}

const staged = [];
for (const p of pkgs) {
  if (onRegistry(p.name, p.version)) {
    console.log(`skip ${p.name}@${p.version}: already on the registry`);
    continue;
  }
  // An absolute path: npm reads a relative "out/x.tgz" as the GitHub repository "out/x.tgz" (v0.2.0's first run).
  const tarball = resolve(dir, p.file);
  if (dry) {
    // npm's own dry run resolves the tarball the way the real one does, so a bad spec fails here first.
    console.log(`dry run: would stage ${p.name}@${p.version} from ${p.file}`);
    execFileSync("npm", ["stage", "publish", tarball, "--access", "public", "--dry-run"], { stdio: "inherit" });
    continue;
  }
  console.log(`::group::stage ${p.name}@${p.version}`);
  const r = spawnSync("npm", ["stage", "publish", tarball, "--access", "public", "--provenance"], { encoding: "utf8" });
  process.stdout.write(r.stdout);
  process.stderr.write(r.stderr);
  console.log("::endgroup::");
  if (r.status !== 0) {
    // A rerun, or a release that leaves a package unchanged, meets a version that is staged and not yet approved:
    // `npm view` does not see it, and npm answers "Cannot stage previously published version" (v0.5.2).
    if (/already (been )?staged|cannot publish over|cannot stage previously published/i.test(r.stderr)) {
      console.log(`::warning::${p.name}@${p.version} is already staged or published; skipped`);
      continue;
    }
    throw new Error(`npm stage publish ${p.name}@${p.version} failed (exit ${r.status})`);
  }
  staged.push(`${p.name}@${p.version}`);
}
if (staged.length) {
  console.log(`::notice::Staged ${staged.join(", ")}. Approve each (markdown-it-fwmd first) on npmjs.com or with \`npm stage list\` then \`npm stage approve <id>\`; until then they are not installable.`);
}
