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
   and `CHANGELOG.md` updates. The PR is authored by the release GitHub App, so
   its CI runs automatically, and the workflow enables auto-merge.
3. Once the required CI check passes, GitHub auto-merges the Version Packages
   pull request. The next Release run publishes the new versions:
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
registries are configured once for GitHub Actions OIDC. The release App token
is only used to create and merge the Version Packages PR.

## Repository settings

- Repository **Settings → General → Pull Requests**: enable **Allow
  auto-merge**.
- On `master`, require the CI status check **`verify`**. Auto-merge only waits
  for checks that are required in the ruleset / branch protection.
- If `verify` is not yet available in the required-check picker, run the CI
  workflow once (for example from a pull request) so GitHub has seen the check
  name. Configure this before the first Version Packages PR can auto-merge.
- Keep required approvals at `0` if the release PR should merge unattended. If
  human review is required, auto-merge waits for that approval.
- Do not add a bypass actor for required status checks. Bypassing checks defeats
  the release gate.
- The "Allow GitHub Actions to create and approve pull requests" setting is no
  longer required for the Version Packages PR once the release App token is
  configured. Keep it only if other workflows need it.
- Releases run on `master`; a manual `workflow_dispatch` from another branch is
  ignored by the release jobs.
- CI uses Node.js 24. Local development requires Node.js 22.11+.
- No npm or Marketplace secrets are stored; the release App needs the Client ID
  variable and private key secret described below.

## GitHub App for the Version Packages PR

The `version` job uses a GitHub App installation token instead of the default
`GITHUB_TOKEN` to create/update the Version Packages PR and enable auto-merge.
GitHub requires a human approval to run workflows on PRs authored by
`github-actions[bot]`; a GitHub App-authored PR does not have that gate.

One-time setup:

- Create and install a GitHub App with repository permissions:
  - **Contents**: Read and write
  - **Pull requests**: Read and write
  - **Metadata**: Read-only (automatic)
- Install it on this repository, or on all repositories under the account.
- Add `RELEASE_APP_CLIENT_ID` as a repository **variable**.
- Add `RELEASE_APP_PRIVATE_KEY` as a repository **secret**, containing the
  downloaded `.pem` file.

The workflow uses `actions/create-github-app-token@v3` and requests only
`contents: write` and `pull-requests: write`. Without `owner` / `repositories`
inputs, the installation token is scoped to the current repository and is
revoked at the end of the job.

One App can serve multiple repositories, but Actions variables and secrets on a
personal account are per repository, so each repository needs the same Client
ID/private key entries. An organization account can use organization-level
Actions secrets and variables. Each repository still needs the workflow change,
the required CI check, and the auto-merge setting.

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
