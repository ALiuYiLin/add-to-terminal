# Changesets

This repository uses [Changesets](https://github.com/changesets/changesets) to
version and release two products:

| Package | Registry | Changesets role |
| --- | --- | --- |
| `dsh-add-to-terminal` | npm | Public package; published through npm Trusted Publishing (OIDC) |
| `add-to-terminal` | VS Code Marketplace | `private: true` so Changesets versions it but does not publish it to npm; the Release workflow publishes the VSIX to the Marketplace |
| `@add-to-terminal/protocol` | none (bundled) | Private build-time contract; versioned only when a changeset explicitly includes it |

## Release flow

1. After a user-visible change, run `pnpm changeset` and commit the generated
   file under `.changeset/`.
2. Push to `master` (directly or through a merged PR). The Release workflow
   opens or updates a **Version Packages** pull request containing version bumps
   and `CHANGELOG.md` updates.
3. Merge the Version Packages pull request. The next Release run publishes the
   new versions:
   - `dsh-add-to-terminal` is packed, published to npm with OIDC, and tagged /
     released by the Changesets action.
   - `add-to-terminal` is published to the VS Code Marketplace with
     `vsce publish --oidc` only when its `package.json` version is not already
     present on the Marketplace. The VSIX is also uploaded as a workflow
     artifact.

The VS Code publish job waits while a Version Packages PR is pending, then
publishes on the following `master` run. A push without a pending changeset
still checks npm and the Marketplace for unpublished current versions.

For a wire-contract change that affects both products, include both
`add-to-terminal` and `dsh-add-to-terminal` in the same changeset. Bump
`PROTOCOL_VERSION` when the change is incompatible. Changesets does not
automatically propagate protocol changes to its consumers because the protocol
is a private, bundled package.

## Local commands

```bash
pnpm changeset          # describe the release
pnpm version-packages   # apply changesets locally
pnpm verify             # build, test, and lint
pnpm vsix               # local VSIX only; publishing is handled by CI
```

There is deliberately no NPM_TOKEN or VSCE_PAT path in this repository. Both
registries are configured once for GitHub Actions OIDC.

## Repository settings

- Repository **Settings → Actions → General → Workflow permissions**: allow
  GitHub Actions to create and approve pull requests (the Version Packages PR).
- Releases run on `master`; a manual `workflow_dispatch` from another branch is
  ignored by the release jobs.
- CI uses Node.js 24. Local development requires Node.js 22.11+.
- No repository secrets are required for publishing.

## npm Trusted Publishing

The npm package `dsh-add-to-terminal` already exists on npm, so configure its
trusted publisher once:

<https://www.npmjs.com> → `dsh-add-to-terminal` → **Settings → Trusted
Publisher → GitHub Actions**

| Field | Value |
| --- | --- |
| Organization or user | `ALiuYiLin` |
| Repository | `add-to-terminal` |
| Workflow filename | `release.yml` |
| Environment | leave empty unless you add `environment:` to the publish jobs |

The workflow requests `id-token: write` only on the publish jobs and sets
`NPM_CONFIG_PROVENANCE=true` on the npm publish step. npm Trusted Publishing
requires npm CLI 11.5.1+ (bundled with Node.js 22.14+/24), the `@changesets/cli`
3.x tokenless flow, and a GitHub-hosted runner.

If a brand-new npm package is added later, publish its first version once with
a one-time credential, then configure the trusted publisher; npm only lets you
create a trusted publisher for an existing package.

## VS Code Marketplace Trusted Publishing

The extension publisher is `EeLynn`. Create one trusted-publishing policy in
<https://marketplace.visualstudio.com/manage> → **EeLynn → Trusted
Publishing**:

| Field | Value |
| --- | --- |
| Policy name | e.g. `GitHub release` |
| Repository owner | `ALiuYiLin` |
| Repository | `add-to-terminal` |
| Workflow filename | `release.yml` |
| Environment | leave empty unless you add the same `environment:` to the job |

The publish job uses `@vscode/vsce` 4.x, which requires Node.js 22+ and supports
`vsce publish --oidc`. It requests a GitHub OIDC token for the
`marketplace.visualstudio.com` audience and exchanges it for a short-lived
Marketplace session token. There is no PAT fallback. Azure DevOps global PATs
are retired on 2026-12-01; this OIDC path replaces them.

The Marketplace policy must be activated by a successful workflow run within
48 hours when the repository is private. This repository is public.

## Optional GitHub Environment

If you want an approval gate, add `environment: release` to both publish jobs
in `release.yml` and set the **Environment** field to `release` in both trusted
publisher configurations. Never set the Environment in only one place: npm and
the Marketplace validate the OIDC claims against their stored policy.
