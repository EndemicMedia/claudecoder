---
layout: default
title: ClaudeCoderAction Documentation
description: Technical documentation and setup guide for the ClaudeCoder GitHub Action
---

<div class="header-section">
  <img src="../assets/images/logo-placeholder.svg" alt="ClaudeCoder Logo" class="logo" width="150" height="150">
  <h1>ClaudeCoderAction Documentation</h1>
  <p class="badges">
    <a href="https://github.com/EndemicMedia/claudecoder/actions/workflows/test.yml"><img src="https://github.com/EndemicMedia/claudecoder/actions/workflows/test.yml/badge.svg" alt="Test Status"></a>
    <a href="https://github.com/EndemicMedia/claudecoder/releases"><img src="https://img.shields.io/github/v/release/EndemicMedia/claudecoder" alt="Latest Release"></a>
    <a href="https://github.com/EndemicMedia/claudecoder/blob/main/LICENSE"><img src="https://img.shields.io/github/license/EndemicMedia/claudecoder" alt="License"></a>
    <a href="https://github.com/sponsors/EndemicMedia"><img src="https://img.shields.io/badge/Sponsor-♥-ff69b4" alt="Sponsor"></a>
  </p>
</div>

## Overview

{% raw %}
ClaudeCoder is a GitHub Action that reads your repository, does what a pull request or issue asks, tests the result and commits it. It works with the Claude API, AWS Bedrock, OpenRouter, OpenCode (Zen and Go), Synthetic and Claude Code. There is no server: it runs in your workflow with your keys.

## 🆕 What's new in version 3

| Area | New |
|---|---|
| **Providers** | Claude API, OpenCode Zen and Go, Synthetic, Claude Code; current Claude models |
| **Safety** | Only people with write access; forks refused; secrets withheld; one commit or none |
| **Verification** | Your tests run in a sandbox; repair, model escalation, race, tests-first, formatting |
| **Commands** | `review` with inline comments, `review security`, `plan`, `approve`, `fix-ci`, `stages` |
| **Triggers** | Issue to pull request, automatic CI fixing, scheduled tasks |
| **Cost** | Cost per model on every run; limits per run, per pull request and per month |
| **Context** | Patch edits, focused and agent modes, memory of earlier requests, project conventions |
| **Team settings** | `.github/claudecoder.json`, `.claudecoderignore`, learned model order |

### Upgrading from version 2

- Comments must now **start with** `/claudecoder`.
- Only users with write access can trigger the action.
- The job needs `contents`, `pull-requests` and `issues` write permission. No checkout step is needed.
- AWS Bedrock needs Claude 4.7 or later and `bedrock:InvokeModelWithResponseStream`.
- `enable-thinking`, `thinking-budget` and `extended-output` are ignored; use `effort`.
- Default models changed, and free models are skipped on private repositories.
- Commits get a descriptive subject instead of a fixed message.

## 🛠️ Setup

Add your provider's API key as a repository secret, then create `.github/workflows/claudecoder.yml`:

```yaml
name: ClaudeCoder

on:
  pull_request:
    types: [opened, edited, labeled]
  pull_request_review_comment:
    types: [created]
  issue_comment:
    types: [created]

jobs:
  claudecoder:
    if: contains(github.event.pull_request.labels.*.name, 'claudecoder') || contains(github.event.issue.labels.*.name, 'claudecoder')
    # On the job, so that skipped comments cannot cancel a waiting run
    concurrency:
      group: claudecoder-${{ github.event.pull_request.number || github.event.issue.number }}
    permissions:
      contents: write
      pull-requests: write
      issues: write
      actions: read
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
    - uses: EndemicMedia/claudecoder@v3
      with:
        github-token: ${{ secrets.GITHUB_TOKEN }}
        anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
        setup-command: npm ci
        test-command: npm test
        max-cost-usd: "1.00"
```

Then add the `claudecoder` label to a pull request and comment `/claudecoder <what to change>`.

## 📋 Providers

| Provider | Credential input | Model format | Default model |
|---|---|---|---|
| Claude API | `anthropic-api-key` | `claude-*` | `claude-opus-5-6` |
| AWS Bedrock | AWS keys, or credentials from an earlier OIDC step | `global.`, `us.`, `eu.`, `jp.` or `au.anthropic.claude-*` | `global.anthropic.claude-opus-5-6`, then `claude-opus-5-5` |
| OpenRouter | `openrouter-api-key` | `vendor/model` | `z-ai/glm-5.3:free`, then `openrouter/free` |
| OpenCode Go | `opencode-api-key` | `opencode-go/<id>` | `opencode-go/glm-5.3` |
| OpenCode Zen | `opencode-api-key` | `opencode/<id>` | `opencode/glm-5.3` |
| Synthetic | `synthetic-api-key` | `syn:*`, `hf:*` or `synthetic/<id>` | `syn:large:text` |
| Claude Code | none (see below) | `claude-code/<model>` | none |

The provider is detected from each model name. With no `models` input, the default follows the credential you set. List several models to fall back or escalate: `models: "claude-haiku-5-5,claude-opus-5-6"`.

- **OpenCode's free models do not work here.** OpenCode serves them only to its own client.
- Use Bedrock inference profile IDs, with their prefix. Claude Opus 5.6 needs 30-day data retention; without it the default falls back to Opus 5.5.
- Claude `effort` values are `low`, `medium`, `high`, `xhigh` and `max`.
- Free and contributor models may train on what you send. On private repositories they are skipped unless you set `allow-data-collection: true`.
- With AWS OIDC and no key inputs, set `ai-provider: aws`.

## 💬 Commands

Comment on a pull request. On a line of the diff, the request applies to that line.

| Comment | Result |
|---|---|
| `/claudecoder <request>` | Make the change and commit it |
| `/claudecoder review` | Review with comments on the changed lines; nothing is committed |
| `/claudecoder review security` | The same, looking only for security problems |
| `/claudecoder plan <request>` | Post a plan first |
| `/claudecoder approve` | Build the latest plan, if the branch has not changed since |
| `/claudecoder fix-ci` | Read the failed job logs for the latest commit and fix the cause |
| `/claudecoder stages <request>` | Split into steps; each is tested and committed before the next (needs `test-command`) |

On an **issue** with the label, `/claudecoder <request>` opens a pull request that closes it.

## ✅ Verify before committing

```yaml
        models: "claude-haiku-5-5,claude-opus-5-6"   # cheap first, strong if tests fail
        setup-command: npm ci
        format-command: npm run format
        test-command: npm test
```

- `setup-command` runs once on the unchanged code, with network access.
- `format-command` and `test-command` run in a fresh copy with each change, in a Docker container with **no network and none of your secrets**. They need a Linux runner with Docker.
- A change that needs a new dependency will fail, because candidate code never gets network access.
- A failed change goes back to the model with the test output (`repair-attempts`), then to the next model. If nothing passes, nothing is committed.
- `strategy: race` runs all models at once and commits the cheapest change that passes.
- `tests-first: true` asks for a failing test before the change.
- `routing: difficulty` has the first model rate the request and starts with the last model when it is hard.
- `learn: true` records which models pass, per kind of task, and tries the best first.
- `security-command` is a scanner that `review security` runs and explains.

## 🚀 Ultra mode

`mode: ultra` has one model plan the work, others do the parts in parallel, and another review the result before tests run.

**Measure before using it.** On our [benchmark](https://github.com/EndemicMedia/claudecoder/blob/main/bench/) of 20 small requests with Claude Haiku 5.5 (one run, so treat it as indicative):

| Strategy | Passed | Cost |
|---|---|---|
| One attempt | 17/20 | $0.055 |
| Race of two | 19/20 | $0.107 |
| Ultra | 17/20 | $0.181 |

Race helped; ultra did not on tasks this small. It may do better on requests that split into independent parts. Run `bench/run.js` with your own models to compare.

## 🔁 Automatic triggers

### Fix failing CI

```yaml
on:
  workflow_run:
    workflows: [CI]          # the name of your CI workflow
    types: [completed]
jobs:
  fix:
    if: github.event.workflow_run.conclusion == 'failure'
    permissions: { contents: write, pull-requests: write, issues: write, actions: read }
    runs-on: ubuntu-latest
    steps:
    - uses: EndemicMedia/claudecoder@v3
      with:
        github-token: ${{ secrets.GITHUB_TOKEN }}
        anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
        auto-fix-ci: true
        test-command: npm test
```

Only labelled pull requests from your own branches are fixed, when the run was started by someone with write access, at most `max-auto-fix` times.

### Scheduled tasks

```yaml
on:
  schedule:
    - cron: '17 3 * * 1'
jobs:
  maintain:
    runs-on: ubuntu-latest
    permissions: { contents: write, pull-requests: write }
    steps:
    - uses: EndemicMedia/claudecoder@v3
      with:
        github-token: ${{ secrets.GITHUB_TOKEN }}
        anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
        task: "Update the README to match the current options"
```

Tasks and issues open a pull request. Enable **Settings → Actions → General → Allow GitHub Actions to create and approve pull requests**.

## 💵 Costs

The status comment lists tokens and estimated cost for each model, at list prices (Claude API prices for Bedrock, and list prices for subscriptions), so it can differ from your bill.

| Limit | Input |
|---|---|
| One run | `max-cost-usd` |
| One pull request or issue | `max-cost-usd-per-pr` |
| Calendar month | `max-cost-usd-monthly` |

The estimate of input tokens is approximate and failed requests are not counted, so also set a limit with your provider. Runs that overlap can each spend what is left, and a cancelled job may not record what it spent. Totals are kept in `refs/claudecoder/spend`. Models with an unknown price are skipped under a limit; add them with `prices`.

## 🧠 Context

| `context` | Sends |
|---|---|
| `full` (default) | Every readable file, up to `max-context-chars` |
| `focused` | Changed and mentioned files and their neighbours; the model can ask for more |
| `agent` | The same, and the model can also search all files |

Large files can be changed by patch edits. `AGENTS.md`, `CLAUDE.md`, `.editorconfig` and formatter settings are included. With `memory: true` (default), earlier requests by collaborators and recent commit subjects are included. Claude requests cache the repository part of the prompt.

## 📁 Team settings

`.github/claudecoder.json` and `.claudecoderignore` are read from the **base branch**, so a pull request cannot change its own rules.

```json
{
  "models": ["claude-haiku-5-5", "claude-opus-5-6"],
  "max-cost-usd": 1,
  "paths": [{ "match": "docs/**", "models": ["claude-haiku-5-5"] }]
}
```

The config file may set `models`, `strategy`, `mode`, `context`, `routing`, `exclude`, `max-cost-usd` (it can only lower the cap), `repair-attempts`, `tests-first`, `learn`, `review-model` and `effort`. `.claudecoderignore` lists paths never sent to a model, one per line.

## 🧰 Claude Code provider

`claude-code/<model>` runs the unmodified Claude Code program, which signs in with the credential you give *it*. This action has no input for a Claude credential.

```yaml
    - run: npm install -g @anthropic-ai/claude-code@2.1.358
    - uses: EndemicMedia/claudecoder@v3
      env:
        CLAUDE_CODE_OAUTH_TOKEN: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
      with:
        github-token: ${{ secrets.GITHUB_TOKEN }}
        models: claude-code/claude-opus-5-6
        claude-code-user: your-github-login
```

It runs only for events triggered by `claude-code-user`, because a subscription is for its owner's own use. Check [Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance) before using it. Claude Code can read files named with `@` in a prompt; the action switches that off with an undocumented setting, tested with the pinned version.

## 🔒 Security and data

- Only people with **write access** can trigger the action. Bots are ignored unless listed in `allowed-bots`.
- Pull requests from **forks** and from the default branch are refused.
- The model sees tracked files. Symlinks, binaries, secret-looking files and very large files are not sent.
- It cannot change `.github/`, secret files or files it was not shown. Each change lands as one commit, or not at all.
- Secret scanning is pattern based and will not catch everything. Review every commit before merging.
- Your code goes to the model providers you configure and nowhere else apart from GitHub. No telemetry.

| Permission | Needed for |
|---|---|
| `contents: write` | Committing, branches, spend and model records |
| `pull-requests: write`, `issues: write` | Comments, reviews and new pull requests |
| `actions: read` | `fix-ci` |

Commits made with `GITHUB_TOKEN` do not start other workflows. To run CI on them, pass a GitHub App or personal access token as `github-token`.

## ⚙️ All inputs

| Input | Default | Description |
|---|---|---|
| `github-token` | required | Token used for GitHub |
| `anthropic-api-key`, `openrouter-api-key`, `opencode-api-key`, `synthetic-api-key` | none | Provider keys |
| `aws-access-key-id`, `aws-secret-access-key`, `aws-session-token`, `aws-region` | region `us-east-1` | Bedrock |
| `claude-code-user` | none | Owner of the Claude Code sign-in |
| `models` | per provider | Comma-separated, in priority order |
| `ai-provider` | `auto` | Force one provider |
| `effort` | model default | Reasoning effort |
| `max-tokens` | `64000` | Output tokens per request |
| `max-requests` | `10` | Requests per model when output is cut off |
| `request-timeout` | `900000` | Milliseconds |
| `required-label` | `claudecoder` | Label that enables processing |
| `trigger-phrase` | `/claudecoder` | Comments must start with it |
| `allowed-bots` | none | Bot logins that may trigger |
| `command` | `change` | `review` makes pull request events comment only |
| `dry-run` | `false` | Report changes without committing |
| `mode` | `standard` | `standard` or `ultra` |
| `strategy` | `cascade` | `cascade` or `race` |
| `routing` | `order` | `order` or `difficulty` |
| `review-model` | another vendor | Reviewer in ultra mode |
| `learn`, `tests-first` | `false` | Need `test-command` |
| `repair-attempts` | `1` | Repairs per model |
| `setup-command`, `format-command`, `test-command`, `security-command` | none | Sandbox commands |
| `test-image` | `node:24` | Container image |
| `test-timeout-minutes` | `10` | Limit per setup or test run |
| `context` | `full` | `full`, `focused` or `agent` |
| `max-agent-steps` | `8` | Reading and searching rounds |
| `max-context-chars` | `1500000` | Cap on repository content |
| `exclude` | none | Extra paths never sent |
| `memory` | `true` | Include earlier requests |
| `allow-data-collection` | `false` | Allow models that may train on private code |
| `max-cost-usd`, `max-cost-usd-per-pr`, `max-cost-usd-monthly` | none | Spending limits |
| `track-spend` | `false` | Record spending without a limit |
| `prices` | none | `model=input/output` per line, USD per million tokens |
| `task` | none | Work for scheduled or manual runs |
| `auto-fix-ci`, `max-auto-fix` | `false`, `2` | Automatic CI fixing |

**Outputs:** `commit-sha`, `model`, `cost-usd`, `pull-request`.

## ⚠️ Limitations

- Review every change before merging. Tests prove only what they check.
- Repositories too large for the GitHub tree API are not supported, and at most 600 files are sent.
- `stages` commits each step to the pull request branch.

## 👥 Contributing

See [CONTRIBUTING.md](https://github.com/EndemicMedia/claudecoder/blob/main/CONTRIBUTING.md) and the [roadmap](https://github.com/EndemicMedia/claudecoder/blob/main/ROADMAP.md). The project follows [Conventional Commits](https://www.conventionalcommits.org/).

## 📄 License

MIT - see [LICENSE](https://github.com/EndemicMedia/claudecoder/blob/main/LICENSE).

## ❤️ Support

<p align="center">
  <a href="https://github.com/sponsors/EndemicMedia"><img src="https://img.shields.io/badge/Sponsor-Support%20Our%20Work-ff69b4?style=for-the-badge&logo=githubsponsors" alt="Sponsor via GitHub Sponsors" width="250" /></a>
</p>
{% endraw %}
