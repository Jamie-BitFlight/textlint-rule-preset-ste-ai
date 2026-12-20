# Publishing to npm

Publishing uses two workflows. A push to `main` runs `.github/workflows/release-tag.yml`. This workflow runs semantic-release over the Conventional Commit history. The workflow updates `package.json` and `package-lock.json`, then commits those version changes. The workflow then creates the next `v`-prefixed tag on that release commit.

That tag starts `.github/workflows/publish.yml`. This second workflow verifies that the checked-out package version matches the tag. The workflow creates a GitHub release with generated notes and builds the package with Vite+ Pack. The workflow then publishes the contents selected by `package.json`.

The npm publish uses trusted publishing (OIDC). Trusted publishing does not need a long-lived `NPM_TOKEN` secret.

## Order of the one-time setup

Do the one-time steps in this order:

1. Publish the first version by hand.
2. Add the npm trusted publisher.
3. Create the `npm` environment on GitHub.
4. Create the GitHub App.
5. Install the GitHub App on this repository.
6. Add the App ID and the key to the repository.
7. Run **Create semantic release tag** again.

"One-time npm setup" gives steps 1 and 2. "One-time GitHub setup" gives steps 3 to 7.

Keep this order. The tag workflow runs on each push to `main`. With only the GitHub App in place, it creates a release commit and a tag. The tag then starts **Publish package**. That publish fails while the package is not on npm, because a trusted publisher needs an existing package. The tag stays, but no package version exists for it.

## One-time npm setup

Check `npm view textlint-rule-preset-ste-ai` first. An existing package means this section is already done.

If the package has not been published to npm yet, a maintainer must bootstrap it once. This lets npm attach a trusted publisher:

1. Sign in to npm with an account that owns the package name and has two-factor authentication enabled.
2. Start from a clean checkout of the commit to release.
3. Run `vp install --frozen-lockfile`, then `vp check`, then `vp pack`, then `vp test`.
4. Confirm the tarball with `npm pack --dry-run`.
5. Run `npm publish --access public`.
6. This manual step is the only publish that requires you to log in to npm interactively.
7. The local bootstrap does not have GitHub's OIDC identity.
8. Provenance therefore starts with the subsequent Continuous Integration (CI) publishes.
9. On npmjs.com, open **Packages → textlint-rule-preset-ste-ai → Settings → Trusted Publisher** and select **GitHub Actions**.
10. Enter organization or user `Jamie-BitFlight`, repository `textlint-rule-preset-ste-ai`, workflow filename `publish.yml`, and environment `npm`.
11. Allow the **npm publish** action.
12. After verifying trusted publishing, set publishing access to **Require two-factor authentication and disallow tokens**.
13. The workflow uses short-lived OIDC credentials and does not need a token.

## One-time GitHub setup

Do these steps on github.com in a web browser.

### Create the `npm` environment

1. Open the repository **Settings → Environments → New environment**.
2. Name the environment `npm`.
3. Add required reviewers if each release needs approval.
4. Do not add an npm token secret.

### Create the GitHub App

The release workflow signs in as a GitHub App. GitHub does not start a new workflow run for a tag that the built-in `GITHUB_TOKEN` creates. A tag from the App token can start **Publish package**.

1. Click your profile photo, then **Settings → Developer settings → GitHub Apps → New GitHub App**.
2. In **GitHub App name**, type a unique name, for example `ste-ai-release`.
3. In **Homepage URL**, type the repository URL.
4. Under **Webhook**, clear **Active**.
5. Under **Repository permissions**, set **Contents** to **Read and write**.
6. For the install location, select **Only on this account**.
7. Click **Create GitHub App**.
8. Copy the **App ID** from the top of the App page.
9. Under **Private keys**, click **Generate a private key**.

Keep the other permissions as they are. The browser downloads the private key as a `.pem` file.

### Install the App on this repository

1. On the App page, click **Install App**.
2. Click **Install** next to the account that owns this repository.
3. Select **Only select repositories**, then select this repository.
4. Click **Install**.

### Add the App ID and the key

Open the repository **Settings → Secrets and variables → Actions**.

1. On the **Variables** tab, click **New repository variable**.
2. Set the name to `RELEASE_APP_ID` and the value to the App ID.
3. On the **Secrets** tab, click **New repository secret**.
4. Set the name to `RELEASE_APP_PRIVATE_KEY`.
5. Paste the full `.pem` file as the value, with the `BEGIN` and `END` lines.
6. Delete the `.pem` file from your computer.

### Branch rules

semantic-release pushes its version commit directly to `main`. A ruleset that requires a pull request on `main` blocks that push. If you add such a rule, add the App as a bypass actor in that ruleset. A rule that only blocks deletion and force pushes does not need a bypass.

The tag workflow ignores semantic-release's own `chore(release)` commit. This exclusion stops the version commit from starting another release calculation. The tag-triggered publish workflow still runs. That workflow triggers off the tag, not off the commit.

### Start the first automated release

1. Open **Actions → Create semantic release tag**.
2. Open the last run.
3. Click **Re-run all jobs**.
4. Continue with "Publishing a version" from step 6.

The next push to `main` also starts the workflow.

## Publishing a version

1. Merge Conventional Commits to `main`.
2. A `fix:` commit creates a patch release.
3. A `feat:` commit creates a minor release.
4. A breaking change creates a major release.
5. Commits without a release-bearing type do not create a tag.
6. Confirm **Create semantic release tag** created a `chore(release)` commit with the updated versions.
7. Confirm **Create semantic release tag** tagged that exact commit.
8. The tag automatically starts **Publish package**.
9. **Publish package** confirms that `package.json` already matches the tag.
10. **Publish package** runs the checks and tests.
11. **Publish package** creates the GitHub release notes.
12. **Publish package** publishes the package to npm.
13. Approve the `npm` environment deployment if GitHub requests approval.
14. Confirm the workflow completed.
15. Verify the version and provenance badge on npmjs.com.

npm rejects publishing a version that already exists. If npm already accepted the package, retry with a new version. Do not rerun the same release.
