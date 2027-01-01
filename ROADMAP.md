# ClaudeCoder Roadmap

Last updated: January 2027

**Goal:** the cheapest change that passes your tests, with your keys and your spending limit.

Sizes are relative: S (one focused change), M (several modules), L (new subsystem, needs design first).

## Shipped in 3.0 (unreleased)

| Area | Features |
|---|---|
| Providers | Claude API, AWS Bedrock, OpenRouter, OpenCode Zen and Go, Synthetic, Claude Code |
| Safety | Write-access gate, fork refusal, secret filtering, protected paths, one atomic commit |
| Verification | `test-command` sandbox, repair, model escalation, race, tests-first |
| Cost | Per-model cost table, `max-cost-usd`, focused context, prompt caching |
| Workflows | `review`, `fix-ci`, `plan`/`approve`, ultra mode, scheduled tasks, repository config file, model record |

## Phase 0: Release readiness (blocks 3.0)

| Item | Size | Done when |
|---|---|---|
| Trial on a real repository with real keys | S | Each command and one scheduled task succeed on GitHub |
| Decide the product name | S | Name chosen; Anthropic does not allow its product names in ours, and "ClaudeCoder" is close to "Claude Code" |
| Confirm the `claude-code` provider with Anthropic | S | Written answer, or the provider is removed |
| Move the `v3` tag on each release | S | `uses: ...@v3` works; the old `v1.x` branch push is removed |
| Publish to GitHub Marketplace | S | Checklist below is complete |

### Marketplace checklist

- [ ] Public repository with one `action.yml` at the root
- [ ] `name` is unique on Marketplace (renaming creates a new listing)
- [ ] Marketplace Developer Agreement accepted by an organization owner, and two-factor authentication on
- [ ] Repository description and topics match the current features
- [ ] Draft the release, tick **Publish this Action to the GitHub Marketplace**, choose categories (the release tool does not tick this)
- [ ] Documentation site and README show the new major version

## Phase 1: Everyday quality

| Item | Size | Done when |
|---|---|---|
| Commit messages that describe the change | S | The model returns a summary line with its changes; no extra request |
| Inline review comments | M | `review` posts line comments with one-click suggestions through the Reviews API |
| `.claudecoderignore` | S | Read from the base branch and applied like `exclude` |
| Style configuration | S | `.editorconfig` and formatter configs are always sent, even in focused mode |
| Format before testing | S | An optional `format-command` runs in the sandbox and its edits are committed |
| Dollar cost across runs | M | Spend per pull request and per month is recorded, with an optional limit |

## Phase 2: Wider triggers

| Item | Size | Done when |
|---|---|---|
| Issue to pull request | M | `/claudecoder` on an issue opens a pull request, with the same access checks |
| Run `fix-ci` automatically | M | Opt-in on `workflow_run` failure, with an attempt limit to prevent loops |
| Memory within a pull request | M | Follow-up comments see what was asked and changed before |
| Security pass | M | `review security` runs a scanner in the sandbox and explains its findings |

## Phase 3: Make it cheaper over time

| Item | Size | Done when |
|---|---|---|
| Benchmark set | M | 20 to 30 real requests with tests, scored per model and strategy |
| Prove race and ultra mode | S | Kept only if they beat one strong model on passes per dollar |
| Difficulty-based routing | M | A cheap first pass picks the model, and beats escalation on the benchmark |
| Better model record | M | Rates are kept per kind of task and folder, not one number per model |

## Phase 4: Large changes

| Item | Size | Done when |
|---|---|---|
| Patch edits instead of whole files | L | Large files can be changed without resending them in full |
| Tool-using agent loop | L | Models search and read files on demand, under the same limits |
| Staged refactoring | L | A plan is carried out as a series of small, tested pull requests |

## Not planned

- A hosted service that holds users' keys or pays for their model usage.
- Signing in with a Claude account inside this action.
- Committing changes that fail the configured tests.
