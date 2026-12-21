// Polls the Marketplace until the vsix of one version can be downloaded, or fails.
// Usage: node scripts/check-marketplace.mjs <version> [intervalSeconds=60] [timeoutMinutes=15]
// The extension is universal (no platform targets), so there is one download URL. A vsce log saying
// "Published" is not the proof; on vern a publish logged success while the download was missing.
const [version, interval = "60", timeout = "15"] = process.argv.slice(2);
if (!version) {
  console.error("usage: node scripts/check-marketplace.mjs <version> [intervalSeconds] [timeoutMinutes]");
  process.exit(2);
}
const base = process.env.MARKETPLACE_BASE ?? "https://marketplace.visualstudio.com";
const url = `${base}/_apis/public/gallery/publishers/johnml1135/vsextensions/fwmd/${version}/vspackage`;

// The gallery may refuse HEAD; a GET cancelled after the status keeps this cheap.
async function available() {
  const ctl = new AbortController();
  try {
    return (await fetch(url, { signal: ctl.signal })).status === 200;
  } catch {
    return false;
  } finally {
    ctl.abort();
  }
}

const deadline = Date.now() + Number(timeout) * 60_000;
for (;;) {
  if (await available()) {
    console.log(`johnml1135.fwmd ${version} is downloadable from the Marketplace`);
    process.exit(0);
  }
  console.log("not downloadable yet");
  if (Date.now() + Number(interval) * 1000 > deadline) break;
  await new Promise((r) => setTimeout(r, Number(interval) * 1000));
}
console.error(
  `::error::johnml1135.fwmd ${version} is not downloadable from the Marketplace. ` +
    `Run publish again (Actions > publish > Run workflow, tag v${version}, dry_run=false); --skip-duplicate publishes only what is missing.`,
);
process.exit(1);
