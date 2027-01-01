<p align="center">
  <img src="docs/assets/images/logo-placeholder.svg" alt="ClaudeCoder Logo" width="200" height="200">
</p>

<h1 align="center">ClaudeCoderAction</h1>

<p align="center">
  <b>AI-powered code changes directly in your GitHub workflow</b>
</p>

<p align="center">
  <a href="https://github.com/EndemicMedia/claudecoder/actions/workflows/test.yml"><img src="https://github.com/EndemicMedia/claudecoder/actions/workflows/test.yml/badge.svg" alt="Test Status"></a>
  <a href="https://github.com/EndemicMedia/claudecoder/releases"><img src="https://img.shields.io/github/v/release/EndemicMedia/claudecoder" alt="Latest Release"></a>
  <a href="https://github.com/EndemicMedia/claudecoder/blob/main/LICENSE"><img src="https://img.shields.io/github/license/EndemicMedia/claudecoder" alt="License"></a>
  <a href="https://github.com/EndemicMedia/claudecoder/stargazers"><img src="https://img.shields.io/github/stars/EndemicMedia/claudecoder" alt="GitHub Stars"></a>
  <a href="https://github.com/sponsors/EndemicMedia"><img src="https://img.shields.io/badge/Sponsor-♥-ff69b4" alt="Sponsor"></a>
  <a href="https://github.com/EndemicMedia/claudecoder/actions/workflows/release.yml"><img src="https://github.shields.io/github/actions/workflow/status/EndemicMedia/claudecoder/release.yml" alt="Release Status"></a>
  <a href="https://github.com/EndemicMedia/claudecoder/network/members"><img src="https://img.shields.io/github/forks/EndemicMedia/claudecoder" alt="Forks"></a>
</p>

<p align="center">
  <b>Turn PR feedback into code instantly using multiple AI providers</b>
</p>

---

## Overview

ClaudeCoder is a GitHub Action that reads your repository and a pull request description or comment, then commits the suggested code changes to the PR branch. It works with the Claude API, AWS Bedrock, OpenRouter, OpenCode (Zen and Go) and Synthetic.

<p align="center">
  <a href="https://github.com/EndemicMedia/claudecoder" class="btn primary">Get Started</a>
  &nbsp;&nbsp;
  <a href="https://github.com/sponsors/EndemicMedia" class="btn secondary">❤️ Sponsor</a>
</p>

## ✨ Features

- 🤖 **Multi-Provider** - Claude API, AWS Bedrock, OpenRouter, OpenCode Zen, OpenCode Go and Synthetic
- 📊 **Model fallback** - List models in priority order; the next is tried if one fails
- 🔄 **Seamless GitHub Integration** - Works directly within your existing GitHub workflow with zero disruption to your development process
- 🛠️ **Configurable** - Models, token limits, reasoning effort, timeouts and the trigger label
- 🔍 **Context-Aware** - Analyzes your entire repository to ensure changes align with your existing codebase
- 💰 **Cost Flexibility** - Free OpenRouter models, flat-rate subscriptions or pay-per-token
- **Accelerated Development** - Save time on routine code changes and let your team focus on strategic work
- 🔒 **Know where code goes** - Your repository contents are sent to the provider you choose

## 📋 Providers

| Provider | Credential input | Model format | Default model |
|---|---|---|---|
| OpenRouter | `openrouter-api-key` | `vendor/model` | `z-ai/glm-5.3:free`, then `openrouter/free` |
| Claude API | `anthropic-api-key` | `claude-*` | `claude-opus-5-6` |
| OpenCode Go (subscription) | `opencode-api-key` | `opencode-go/<id>` | `opencode-go/glm-5.3` |
| OpenCode Zen (pay per token) | `opencode-api-key` | `opencode/<id>` | `opencode/glm-5.3` |
| Synthetic | `synthetic-api-key` | `syn:*`, `hf:*` or `synthetic/<id>` | `syn:large:text` |
| AWS Bedrock | `aws-access-key-id`, `aws-secret-access-key` | `global.anthropic.claude-*` | `global.anthropic.claude-opus-5-6` |

The provider is detected from each model name. With no `models` input, the default follows the credential you set (in the order of the table, if several are set).

Notes:
- **OpenCode free models do not work here.** OpenCode only serves them to its own client. Use a Go subscription or Zen credits.
- OpenCode and Synthetic models must support the Chat Completions API.
- AWS Bedrock needs Claude 4.7 or later, with model access enabled in your account.
- Free models can log or train on what you send. Check the provider's terms before using them on private code.

## 🛠️ Setup

Add your provider's API key as a repository secret, then create `.github/workflows/claudecoder.yml`:

```yaml
name: ClaudeCoder

on:
  pull_request:
    types: [opened, edited, labeled]
  pull_request_review_comment:
    types: [created, edited]
  issue_comment:
    types: [created, edited]

jobs:
  process-pr:
    if: contains(github.event.pull_request.labels.*.name || github.event.issue.labels.*.name, 'claudecoder')
    permissions:
      contents: write
      pull-requests: write
      issues: write
    runs-on: ubuntu-latest
    steps:
    - uses: actions/checkout@v7
      with:
        ref: ${{ github.event.pull_request.head.sha || format('refs/pull/{0}/head', github.event.issue.number) }}
    - uses: EndemicMedia/claudecoder@v2  # use a release that includes the providers you need
      with:
        github-token: ${{ secrets.GITHUB_TOKEN }}
        openrouter-api-key: ${{ secrets.OPENROUTER_API_KEY }}
```

> ⚠️ Anyone who can comment on a labeled PR can make the action commit to its branch. On public repositories, also restrict the job by `author_association`.

To use other providers, swap the key and optionally set `models`:

```yaml
        opencode-api-key: ${{ secrets.OPENCODE_API_KEY }}
        synthetic-api-key: ${{ secrets.SYNTHETIC_API_KEY }}
        models: "opencode-go/kimi-k3,synthetic/syn:large:text"
```

## ▶️ Usage

ClaudeCoderAction will automatically run on pull requests that have the "claudecoder" label. It will:

1. Verify that the PR has the required label (default: "claudecoder")
2. Analyze the repository content and the pull request description
3. Generate code suggestions using the selected model
4. Apply the suggested changes to the pull request branch
5. Add a comment to the pull request with a summary of the changes

To use ClaudeCoder on a pull request:
1. Create or edit a pull request
2. Add the "claudecoder" label to the PR
3. Wait for ClaudeCoder to process the PR and suggest changes

## ⚙️ Configuration

| Input | Default | Description |
|---|---|---|
| `models` | per provider | Comma-separated, in priority order |
| `ai-provider` | `auto` | Force `anthropic`, `aws`, `openrouter`, `opencode`, `opencode-go` or `synthetic` |
| `effort` | model default | Reasoning effort; accepted values vary by model |
| `max-tokens` | `64000` | Maximum output tokens per request |
| `max-requests` | `10` | Maximum requests per model when output is truncated |
| `request-timeout` | `3600000` | Milliseconds |
| `required-label` | `claudecoder` | PR label that enables processing |
| `aws-region`, `aws-session-token` | `us-east-1`, none | Bedrock settings |

`enable-thinking`, `thinking-budget` and `extended-output` are deprecated and ignored.

## 🏷️ Label Filtering Options

You can implement label filtering in two ways:

1. **Workflow-level filtering (recommended)**: Using the `if` condition in your workflow file as shown in the setup example:
   ```yaml
   if: contains(github.event.pull_request.labels.*.name, 'claudecoder')
   ```
   This prevents the job from running entirely when the label is not present, saving computational resources.

2. **Action-level filtering (built-in)**: The action itself checks for the required label and exits gracefully if missing, adding a comment to inform users. This acts as a safety mechanism even if workflow-level filtering is not set up.

We recommend using both approaches for optimal efficiency and user experience.

## ⚠️ Limitations

- ClaudeCoderAction is designed to suggest changes, but it's important to review all suggestions before merging.
- The action is limited by the capabilities of the selected model and may not understand very complex or domain-specific code patterns.
- There's a limit to the amount of repository content that can be analyzed due to API constraints.

## 👥 Contributing

Contributions to ClaudeCoderAction are welcome! Please see [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines on commit messages, pull requests, and our development workflow.

This project follows [Conventional Commits](https://www.conventionalcommits.org/) and uses semantic-release for automated versioning.

## 📄 License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

## ❤️ Support

If you find ClaudeCoderAction valuable, please consider supporting the project:

<p align="center">
  <a href="https://github.com/sponsors/EndemicMedia"><img src="https://img.shields.io/badge/Sponsor-Support%20Our%20Work-ff69b4?style=for-the-badge&logo=githubsponsors" alt="Sponsor via GitHub Sponsors" width="250" /></a>
</p>

Your support helps us maintain and improve ClaudeCoderAction. Every contribution makes a difference!

## 💬 Community

If you encounter any problems or have any questions about ClaudeCoderAction, please open an issue in this repository. We're here to help!

## 🔗 Related Projects

Check out these other awesome AI-powered developer tools:

- [GitHub Copilot](https://github.com/features/copilot) - AI pair programming
- [AWS Bedrock](https://aws.amazon.com/bedrock/) - Foundation models for AI applications

---

<p align="center">
  <sub>Built with ❤️ by <a href="https://github.com/EndemicMedia">EndemicMedia</a></sub>
</p>
