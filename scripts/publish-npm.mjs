// Publishes the npm tarballs in <dir> with trusted publishing (OIDC), skipping any version already on the registry.
// Usage: node scripts/publish-npm.mjs <dir> [--dry-run]
// Order matters: markdown-it-fwmd first, because @fwmd/editor depends on it. Needs npm >= 11.5.1 and, when not a
// dry run, a GitHub Actions job with id-token: write whose workflow is registered as the package's trusted publisher.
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

for (const p of pkgs) {
  if (onRegistry(p.name, p.version)) {
    console.log(`skip ${p.name}@${p.version}: already on the registry`);
    continue;
  }
  // An absolute path: npm reads a relative "out/x.tgz" as the GitHub repository "out/x.tgz" (v0.2.0's first run).
  const tarball = resolve(dir, p.file);
  if (dry) {
    // npm's own dry run resolves the tarball the way the real publish does, so a bad spec fails here first.
    console.log(`dry run: would publish ${p.name}@${p.version} from ${p.file}`);
    execFileSync("npm", ["publish", tarball, "--access", "public", "--dry-run"], { stdio: "inherit" });
    continue;
  }
  console.log(`::group::publish ${p.name}@${p.version}`);
  execFileSync("npm", ["publish", tarball, "--access", "public", "--provenance"], { stdio: "inherit" });
  console.log("::endgroup::");
  // A new package can take minutes to show on the registry ("being processed"); npm publish already succeeded, so
  // a slow registry is a warning, not a failure.
  let seen = false;
  for (let i = 0; i < 10 && !seen; i++) {
    seen = onRegistry(p.name, p.version);
    if (!seen) await new Promise((r) => setTimeout(r, 6000));
  }
  if (!seen) console.log(`::warning::${p.name}@${p.version} was published but is not on the registry yet`);
}
