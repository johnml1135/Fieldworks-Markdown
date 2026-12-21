# Releasing

One tag publishes three things: the VS Code extension `johnml1135.fwmd` (Visual Studio Marketplace), `markdown-it-fwmd` and `@fwmd/editor` (npm). Publishing uses trusted publishing (OIDC): no token is stored in the repository. Open VSX is not published.

The flow is two workflows with a person between them:

1. `release.yml` runs on a `v*` tag. It runs `ci.yml`, builds the universal vsix (no native binaries, so no platform targets) and `npm pack`s both packages, checks them with `scripts/check-release-assets.mjs`, and attaches the three files to a **draft** GitHub release.
2. A person reviews the draft and publishes it. That triggers `publish.yaml`, which downloads and re-verifies the assets, publishes the npm tarballs, publishes the vsix, then polls the Marketplace until the version downloads.

## Cut a release

1. Bump versions on a branch (all in one PR, merged to `main`):
   - `packages/vscode/package.json` `version`: this is the release version and the tag. The tag must equal it.
   - `packages/markdown-it-fwmd/package.json` and `packages/editor/package.json` `version`, when they changed. Versions are independent; a package whose version is already on npm is skipped.
   - Keep the exact pins in step: `@fwmd/editor` depends on `markdown-it-fwmd` at an exact version, and the extension pins both. `check-release-assets.mjs` fails if they differ from the workspace versions.
   - Run `npm install` so `package-lock.json` follows.
2. Move each package's `CHANGELOG.md` "Unreleased" entries under the new version and date. Update the version table in `README.md`.
3. Dry run before tagging: Actions > release > Run workflow on the branch or `main`. It builds, checks and uploads the three files as a workflow artifact and creates no release. Download them and look at them if you want.
4. Tag and push: `git tag vX.Y.Z && git push origin vX.Y.Z` (on the merged `main` commit). `release.yml` creates the draft release.
5. Review the draft: three assets (`fwmd-X.Y.Z.vsix`, `markdown-it-fwmd-<v>.tgz`, `fwmd-editor-<v>.tgz`), generated notes edited to match the changelogs.
6. Optional dry run of publishing: Actions > publish > Run workflow, tag `vX.Y.Z`, leave `dry_run` on. The `verify` job (`contents: write`, no `id-token`) downloads the draft, checks it, and prints which npm versions it would skip. It publishes nothing.
7. Publish the draft release. `publish.yaml` runs; its last step fails if the Marketplace does not serve the version within 15 minutes.
8. If a step failed, fix the cause and run Actions > publish > Run workflow with the tag and `dry_run` off. Already published versions are skipped (`npm view`, `vsce --skip-duplicate`).

`publish.yaml` reads `publish.yaml` and the scripts from the workflow's own ref and the `package.json` files from the tag, so a change to the workflow takes effect for a manual run only after it is on `main`.

## One-time setup (owner steps, not done by the pipeline)

The file name `publish.yaml` must not change: every policy below names it.

**Marketplace** (publisher `johnml1135`, the same publisher as Vern). Add a trusted publishing policy for the extension: repository owner `johnml1135`, repository `Fieldworks-Markdown`, workflow file `publish.yaml`. The extension id is `johnml1135.fwmd`. Status: a policy for `johnml1135/Fieldworks-Markdown`, workflow `publish.yaml`, is already registered (provider GitHub Actions, never used); which of Marketplace or npm it belongs to still has to be confirmed with the owner.

**npm, `markdown-it-fwmd`** (already on npm at 0.2.0). In the package settings on npmjs.com, add a trusted publisher: GitHub Actions, owner `johnml1135`, repository `Fieldworks-Markdown`, workflow filename `publish.yaml`. The CLI equivalent is `npm trust github`. Allow direct `npm publish`: trusted publisher configs created after 2026-09-03 default to staged publish only, which would leave each release waiting for approval.

**npm, `@fwmd/editor`**:
1. Create the `@fwmd` organisation on npm (the scope must exist and you must own it).
2. Publish the first version by hand, once: `npm publish --access public` from a tarball made by `npm pack --workspace=@fwmd/editor` (a trusted publisher can only be configured on an existing package). Use the version in `packages/editor/package.json` at that time, then let the pipeline skip that version.
3. Add the same trusted publisher as above to `@fwmd/editor`, with direct publish allowed.
4. A new trusted-publisher config must see a successful publish within 2 days, so do step 3 right before the first release that publishes through it.

The publish job needs npm 11.5.1 or newer; it installs `npm@11` itself. The vsce version is pinned in `publish.yaml` (`VSCE_VERSION`, `--oidc` with `--packagePath` is supported in 4.1.1); bump it deliberately.

## What was not verified before the first run

The OIDC publishes themselves (Marketplace and npm) cannot be exercised until the policies exist; the first release is their test. Everything before that point (build, asset checks, dry runs) runs without them.
