# ClaudeCoder Roadmap

Last updated: January 2027

**Goal:** the cheapest change that passes your tests, with your keys and your spending limit.

Sizes are relative: S (one focused change), M (several modules), L (new subsystem, needs design first).

## Included in version 3

| Area | Features |
|---|---|
| Providers | Claude API, AWS Bedrock, OpenRouter, OpenCode Zen and Go, Synthetic, Claude Code |
| Safety | Write-access gate, fork refusal, secret filtering, protected paths, one atomic commit |
| Verification | `test-command` sandbox, repair, model escalation, race, tests-first |
| Cost | Per-model cost table, `max-cost-usd`, focused context, prompt caching |
| Workflows | `review`, `fix-ci`, `plan`/`approve`, ultra mode, scheduled tasks, repository config file, model record |

## Version 3: built, not yet released

Phases 1 to 4 are implemented: commit subjects, inline review comments, `.claudecoderignore`, formatting, spending limits, issue to pull request, automatic CI fixing, memory, security review, benchmark, difficulty routing, per-task model records, patch edits, search in agent context and staged changes. Staged changes are commits on one pull request rather than separate pull requests.

Benchmark finding: racing two models helped; ultra mode did not pay for itself on small tasks.

## Left before release

| Item | Done when |
|---|---|
| Live test of providers other than AWS Bedrock | Each answers with a real key |
| Confirm the `claude-code` provider with Anthropic | Written answer, or the provider is removed |
| Live test of a scheduled run | One scheduled task opens a pull request |
| Publish to GitHub Marketplace | Checklist below is complete |

### Marketplace checklist

- [ ] Public repository with one `action.yml` at the root
- [ ] Marketplace Developer Agreement accepted by an organization owner, and two-factor authentication on
- [ ] Repository description and topics match the current features
- [ ] Merge to `main`, then run the release workflow by hand
- [ ] Edit the release and tick **Publish this Action to the GitHub Marketplace**

## Later ideas

- Difficulty routing and race measured against one strong model
- Ultra mode measured on larger requests
- A tool-calling interface for providers that support it

## Not planned

- A hosted service that holds users' keys or pays for their model usage.
- Signing in with a Claude account inside this action.
- Committing changes that fail the configured tests.
