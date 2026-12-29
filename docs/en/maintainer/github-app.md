# Using a GitHub App for Automation

Bump and AI repair workflows use a GitHub App to create and update PRs. To prevent recursive triggers, GitHub does not allow PRs created or pushed by the repository `GITHUB_TOKEN` to trigger new `pull_request` workflows automatically. App Tokens do not have this limitation, so CI starts immediately after a bump PR is created, and full checks restart after AI pushes a repair.

Before using these workflows, enable **Allow GitHub Actions to create and approve pull requests** in **Settings → Actions → General → Workflow permissions**. The workflows request only Contents and Pull requests write permissions. They do not need npm publishing credentials, and the default Workflow permissions do not need to be changed to Read and write.

## 1. Create the App

Open **Settings → Developer settings → GitHub Apps → New GitHub App** for the account or organization:

- Name: `ohos-npm-ports-automation`
- Homepage: `https://github.com/ohos-node/ohos-npm-ports`
- Webhook: disable **Active**
- Repository permissions:
  - **Contents: Read and write**: push bump and repair branches
  - **Pull requests: Read and write**: create and update PRs
  - Metadata read permission is included automatically
- **Workflows permission is not required**: the bot changes only `ports/**`
- Leave all other permissions disabled

If the repository moves to another organization, create or reinstall the App under the target organization.

## 2. Install only on the target repository

Click **Install App**, choose **Only select repositories**, and install only on `ohos-npm-ports`. Do not grant access to every repository.

## 3. Add Actions secrets

Record the **App ID** from the App page, not the OAuth Client ID, and click **Generate a private key** to download the PEM.

In **Settings → Secrets and variables → Actions** for the repository, add:

- `AUTOMATION_APP_ID`: the App ID
- `AUTOMATION_APP_PRIVATE_KEY`: the complete PEM, including BEGIN/END lines and every newline
- `DEEPSEEK_API_KEY`: the DeepSeek API key used by AI repairs and new-port generation

An Installation ID is not needed. Never write the private key or API key to the repository or chat logs.

## 4. How workflows use the App

Each matrix job in `bump.yml` creates a short-lived App Token with `actions/create-github-app-token` and uses it for checkout, push, and PR creation:

```sh
for port in $(jq -r '.[]' <<<"${{ toJson(matrix.batch.ports) }}"); do
  cli/npm-ports bump-pr "$port" || failures=1
done
```

`ai-repair.yml` runs only after a maintainer adds `request-ai-repair`. During preparation, it creates an App Token with Contents read and Pull requests write permissions solely for removing the label. This makes label removal and subsequent commits appear as `ohos-npm-ports-automation[bot]`. The default `GITHUB_TOKEN` continues to validate PRs and read Actions logs, so the App does not need Actions permission.

The workflow reads failed CI logs to provide error context. The image supplies Node.js and Pi Coding Agent independently of Homebrew. AI runs one shot with the DeepSeek provider and `deepseek-flash`, with sessions, extensions, MCP, skills, context files, and project approval disabled. The AI container receives only `DEEPSEEK_API_KEY`, never the App private key, App Token, or repository credentials. Only after independent builds and functional tests pass does the host create the publishing App Token, apply the repair patch in a fresh clone, amend the original commit, and push with force-with-lease.

When a repair fails, the workflow creates a separate `report-token` with Pull requests write permission to post the failure comment, avoiding reuse of a preparation token that may have expired. Label removal, success comments, and failure comments all appear as `ohos-npm-ports-automation[bot]`, while workflow run records and Checks retain the actual GitHub Actions identity.

`ai-port.yml` handles manual new-package porting. AI again receives only the DeepSeek key. After independent verification, the host generates an App Token, commits the new port in a fresh clone, performs a normal branch push, and creates a PR without force-pushing an existing branch.

Never write an App Token to job output or pass it to containers executing NPMBUILD or AI commands.

## 5. Verification

First manually dispatch a port with an upstream update and confirm:

1. Checks start automatically when the PR is created.
2. The PR contains exactly one commit for that port.
3. After a build failure, adding `request-ai-repair` starts the AI repair check.
4. AI pushes only after independent build verification, the PR still contains one commit, and new CI starts automatically.
5. Neither workflow runs `npm publish`.

Use AI repair Checks and comments to determine results; no additional status labels are maintained. To retry, add `request-ai-repair` again.
