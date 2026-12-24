# Releasing

One tag publishes three things: the VS Code extension `johnml1135.fwmd` (Visual Studio Marketplace and Open VSX), `markdown-it-fwmd` and `@fwmd/editor` (npm). Publishing uses trusted publishing (OIDC): no token is stored in the repository.

The flow is two workflows with a person between them:

1. `release.yml` runs on a `v*` tag. It runs `ci.yml`, builds the universal vsix (no native binaries, so no platform targets) and `npm pack`s both packages, checks them with `scripts/check-release-assets.mjs`, and attaches the three files to a **draft** GitHub release.
2. A person reviews the draft and publishes it. That triggers `publish.yaml`, which downloads and re-verifies the assets, **stages** the npm tarballs (`npm stage publish`), publishes the vsix, then polls the Marketplace until the version downloads. A separate job publishes the same vsix to Open VSX and polls open-vsx.org; a failure in either job does not stop or fail the other. A person then approves the staged npm versions with 2FA; until then they are not installable.

## Cut a release

1. Bump versions on a branch (all in one PR, merged to `main`):
   - `packages/vscode/package.json` `version`: this is the release version and the tag. The tag must equal it.
   - `packages/markdown-it-fwmd/package.json` and `packages/editor/package.json` `version`, when they changed. Versions are independent; a package whose version is already on npm is skipped.
   - Keep the exact pins in step: `@fwmd/editor` depends on `markdown-it-fwmd` at an exact version, and the extension pins both. `check-release-assets.mjs` fails if they differ from the workspace versions.
   - A version already on npm is skipped, so a package with unreleased changes must be bumped (its changelog entries would otherwise never ship). Check `npm view <name> version`.
   - Run `npm install` so `package-lock.json` follows.
2. Rename each package's `CHANGELOG.md` "Unreleased" heading to the new version and date (add a fresh empty one if you like). On a tag and in `publish.yaml` the asset check fails while entries remain under "Unreleased". Update the version table in `README.md`.
3. Dry run before tagging: Actions > release > Run workflow on the branch or `main`. It builds, checks and uploads the three files as a workflow artifact and creates no release. Download them and look at them if you want.
4. Tag and push: `git tag vX.Y.Z && git push origin vX.Y.Z` (on the merged `main` commit). `release.yml` creates the draft release.
5. Review the draft: three assets (`fwmd-X.Y.Z.vsix`, `markdown-it-fwmd-<v>.tgz`, `fwmd-editor-<v>.tgz`), generated notes edited to match the changelogs.
6. Optional dry run of publishing: Actions > publish > Run workflow, tag `vX.Y.Z`, leave `dry_run` on. The `verify` job (`contents: write`, no `id-token`) downloads the draft, checks it, and prints which npm versions it would skip and what Open VSX would be sent. It publishes nothing.
7. Publish the draft release. `publish.yaml` runs; each publishing job fails if its registry does not serve the version within 15 minutes.
8. Approve the staged npm versions, `markdown-it-fwmd` first (the editor depends on it): on npmjs.com, or `npm stage list` then `npm stage approve <stage-id> --otp=<code>` as a maintainer. Check with `npm view <name>@<version>`.
9. If a step failed, fix the cause and run Actions > publish > Run workflow on `main` (a dispatch with `dry_run` off from any other branch publishes nothing) with the tag and `dry_run` off. Already published versions are skipped (`npm view`, `vsce --skip-duplicate`), and a version already staged is skipped with a warning. If a rerun stages a second copy of a version that is still waiting, approve one and reject the other (`npm stage reject <stage-id>`). The `target` input limits a manual run: `all` (default), `marketplace` (Marketplace and npm) or `open-vsx`.

To send an already released tag to Open VSX alone: run publish on `main` with that tag, `dry_run` off and `target` `open-vsx`. A version already there is skipped. A version that is there but not yet active ("currently isn't active and therefore not visible") or that was removed fails the job; run it again later for the first, and release a new version for the second.

A run of `publish.yaml` takes the workflow and the scripts from its own ref and the `package.json` files from the tag, so a change to the workflow takes effect for a manual run only after it is on `main`.

## One-time setup (owner steps, not done by the pipeline)

The file name `publish.yaml` must not change: every policy below names it.

**Marketplace** (publisher `johnml1135`, the same publisher as Vern): DONE. The owner registered the trusted publishing policy for repository `johnml1135/Fieldworks-Markdown`, workflow file `publish.yaml`; the extension id is `johnml1135.fwmd`. It is first used by the first release.

**npm, `markdown-it-fwmd`**: DONE (owner, 2026-12-21). In the package settings on npmjs.com, add a trusted publisher: GitHub Actions, owner `johnml1135`, repository `Fieldworks-Markdown`, workflow filename `publish.yaml`. The CLI equivalent is `npm trust github`. Staged publishing only, which is the default (owner decision 2026-12-21). Per docs.npmjs.com/trusted-publishers (checked 2026-12-21): `npm stage publish` is always allowed, and configurations created after 2026-09-03 allow it automatically; direct `npm publish` is a separate option, left off, so a direct publish from CI gets E403 "OIDC permission denied" (seen on v0.2.0's first run). The `npm trust github` command is listed in the npm CLI index but not described on that page; per npm docs, check on the npm page or `npm trust --help` before relying on it, or use the package settings on npmjs.com.

**npm, `@fwmd/editor`**: DONE (owner, 2026-12-21: `@fwmd` org created, placeholder 0.0.1 published, trusted publisher added). A trusted publisher can only be configured on a package that exists, so reserve the name first with a placeholder:
1. In an empty temporary folder (not in the repository) create `package.json` with `{"name": "@fwmd/editor", "version": "0.0.1", "description": "Placeholder; the real package follows", "license": "MIT"}` and run `npm publish --access public` there, logged in as an owner of the `@fwmd` org (`npm login`). The real releases are then 0.2.0 or later and publish normally.
2. On npmjs.com open `@fwmd/editor` > Settings > Trusted publishers and add the same GitHub Actions publisher as above (owner `johnml1135`, repository `Fieldworks-Markdown`, workflow `publish.yaml`), staged publishing only (the default).
3. Per docs.npmjs.com (checked 2026-12-21): a new trusted-publisher config must complete a successful publish within 2 days or it expires and must be recreated, so do step 2 right before the first release that publishes through it.

**Open VSX** (namespace `johnml1135`, verified): NOT DONE. Open VSX registers a trusted publisher only for an extension that already exists and is active there ("Extension must exist to register trusted publisher for it.", `TrustedPublishingService.java`, eclipse/openvsx v1.5.0), and both publishing and registering need a signed Publisher Agreement (`TrustedPublishingAPI.java` and `LocalRegistryService.java` in the same tag). So, once:
1. Sign the Publisher Agreement, if not signed yet. You need an eclipse.org account (https://accounts.eclipse.org/user/register) whose "GitHub Username" field is the GitHub account you use on open-vsx.org. Log in to https://open-vsx.org with GitHub, open your avatar > Settings > Profile (https://open-vsx.org/user-settings/profile), click "Log in with Eclipse", then "Show Publisher Agreement", read it to the end and click "Agree". (Source: https://github.com/eclipse-openvsx/openvsx/wiki/Publishing-Extensions)
2. Upload the first version by hand: download `fwmd-0.5.1.vsix` from the GitHub release v0.5.1 and drop it on https://open-vsx.org/publish while logged in. No token is needed. Wait until the extension is listed.
3. Open https://open-vsx.org/user-settings/trusted-publishers, click "Add a trusted publisher" and fill in:
   - Namespace: `johnml1135`
   - Publisher: `GitHub`
   - Extension: `fwmd`
   - Organization or User name: `johnml1135`
   - Repository name: `Fieldworks-Markdown`
   - Workflow filename: `publish.yaml`
   - Environment name (optional): leave empty

   Then click "Register".
4. Test it: Actions > publish > Run workflow on `main`, tag `v0.5.1`, `dry_run` off, `target` `open-vsx`. The token exchange must succeed and the version is skipped as already published. The first real publish by the workflow is the next release.
5. When that run passes, turn it on for releases: `gh variable set OPEN_VSX_REGISTERED --body true`. Until then a release skips the `open-vsx` job; the Marketplace and npm job is not affected.

Trusted publishing needs npm 11.5.1 or newer and Node 22.14 or newer (docs.npmjs.com). npm generates provenance by itself for GitHub Actions; the pipeline also passes `--provenance`. The publish job installs `npm@11`. The vsce version is pinned in `publish.yaml` (`VSCE_VERSION`, `--oidc` with `--packagePath` is supported in 4.1.1); bump it deliberately. The ovsx version is pinned there too (`OVSX_VERSION` 1.5.0).

## What was not verified before the first run

The OIDC publishes themselves (Marketplace and npm) cannot be exercised before the first release, and the npm policies are not yet registered; the first release is their test. Everything before that point (build, asset checks, dry runs) runs without them. The Open VSX exchange and publish are likewise untested until the steps above are done.
