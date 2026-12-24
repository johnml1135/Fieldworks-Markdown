// Polls a registry until the vsix of one version can be downloaded, or fails.
// Usage: node scripts/check-marketplace.mjs <version> [intervalSeconds=60] [timeoutMinutes=15] [marketplace|open-vsx]
// The extension is universal (no platform targets), so there is one download URL. A publish log saying
// "Published" is not the proof; on vern a publish logged success while the download was missing.
// Open VSX is asked for the version's metadata first, which names the download.
const [version, interval = "60", timeout = "15", target = "marketplace"] = process.argv.slice(2);
if (!version || !["marketplace", "open-vsx"].includes(target)) {
  console.error("usage: node scripts/check-marketplace.mjs <version> [intervalSeconds] [timeoutMinutes] [marketplace|open-vsx]");
  process.exit(2);
}
const openVsx = target === "open-vsx";
const name = openVsx ? "Open VSX" : "the Marketplace";

// The gallery may refuse HEAD; a GET cancelled after the status keeps this cheap.
async function downloads(url) {
  const ctl = new AbortController();
  try {
    return (await fetch(url, { signal: ctl.signal })).status === 200;
  } catch {
    return false;
  } finally {
    ctl.abort();
  }
}

async function available() {
  if (!openVsx) {
    const base = process.env.MARKETPLACE_BASE ?? "https://marketplace.visualstudio.com";
    return downloads(`${base}/_apis/public/gallery/publishers/johnml1135/vsextensions/fwmd/${version}/vspackage`);
  }
  try {
    const base = process.env.OPEN_VSX_BASE ?? "https://open-vsx.org";
    const found = await fetch(`${base}/api/johnml1135/fwmd/${version}`, { signal: AbortSignal.timeout(30_000) });
    if (found.status !== 200) return false;
    const meta = await found.json();
    return meta.version === version && !!meta.files?.download && (await downloads(meta.files.download));
  } catch {
    return false;
  }
}

const deadline = Date.now() + Number(timeout) * 60_000;
for (;;) {
  if (await available()) {
    console.log(`johnml1135.fwmd ${version} is downloadable from ${name}`);
    process.exit(0);
  }
  console.log("not downloadable yet");
  if (Date.now() + Number(interval) * 1000 > deadline) break;
  await new Promise((r) => setTimeout(r, Number(interval) * 1000));
}
console.error(
  `::error::johnml1135.fwmd ${version} is not downloadable from ${name}. ` +
    `Run publish again (Actions > publish > Run workflow, tag v${version}, dry_run=false, target=${target}); ` +
    `--skip-duplicate publishes only what is missing.`,
);
process.exit(1);
