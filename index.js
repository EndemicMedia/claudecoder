const crypto = require('crypto');
const core = require('@actions/core');
const github = require('@actions/github');
const { ModelSelector, mayTrainOnData } = require('./model-selector');
const { readRepository, commitChanges } = require('./repository');
const { Candidate, cascade, race } = require('./pipeline');
const { Sandbox } = require('./sandbox');
const { priceBook, Budget } = require('./pricing');
const { refusalReason } = require('./authorize');
const { redact } = require('./secrets');

const MARKER = '<!-- claudecoder -->';

const list = name => (core.getInput(name) || '').split(/[\n,]/).map(v => v.trim()).filter(Boolean);

function positiveInteger(name, fallback) {
  const raw = core.getInput(name);
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive whole number, got '${raw}'`);
  return value;
}

function readCredentials() {
  const credentials = {
    anthropicApiKey: core.getInput('anthropic-api-key'),
    awsAccessKeyId: core.getInput('aws-access-key-id'),
    awsSecretAccessKey: core.getInput('aws-secret-access-key'),
    awsSessionToken: core.getInput('aws-session-token'),
    awsRegion: core.getInput('aws-region') || 'us-east-1',
    openrouterApiKey: core.getInput('openrouter-api-key'),
    opencodeApiKey: core.getInput('opencode-api-key'),
    syntheticApiKey: core.getInput('synthetic-api-key')
  };
  const { awsRegion, ...secret } = credentials;
  return { credentials, knownSecrets: [...Object.values(secret), core.getInput('github-token')].filter(Boolean) };
}

// Model text must not notify people when posted
const quiet = text => text.replace(/@(?=\w)/g, '@\u200b');

async function upsertComment({ octokit, owner, repo, issue_number, body }) {
  const comments = await octokit.paginate(octokit.rest.issues.listComments, { owner, repo, issue_number, per_page: 100 });
  const existing = comments.find(c => c.user?.type === 'Bot' && c.body?.startsWith(MARKER));
  const full = `${MARKER}\n${body}`.slice(0, 60000);
  if (existing) {
    await octokit.rest.issues.updateComment({ owner, repo, comment_id: existing.id, body: full });
  } else {
    await octokit.rest.issues.createComment({ owner, repo, issue_number, body: full });
  }
}

function amount(name) {
  const raw = core.getInput(name);
  if (!raw) return Infinity;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number, got '${raw}'`);
  return value;
}

function choice(name, allowed) {
  const value = core.getInput(name) || allowed[0];
  if (!allowed.includes(value)) throw new Error(`${name} must be ${allowed.join(' or ')}, got '${value}'`);
  return value;
}

// Everything that can be rejected before spending anything
function readSettings() {
  const testCommand = core.getInput('test-command');
  const strategy = choice('strategy', ['cascade', 'race']);
  if (strategy === 'race' && !testCommand) throw new Error('strategy: race needs a test-command to pick a winner');
  return {
    strategy,
    testCommand,
    focused: choice('context', ['full', 'focused']) === 'focused',
    repairAttempts: core.getInput('repair-attempts') === '0' ? 0 : positiveInteger('repair-attempts', 1),
    maxRequests: positiveInteger('max-requests', 10),
    maxChars: positiveInteger('max-context-chars', 1500000),
    testTimeout: positiveInteger('test-timeout-minutes', 10) * 60000,
    budget: new Budget(amount('max-cost-usd')),
    priceOf: priceBook(list('prices'))
  };
}

// One row per model, so that the cost of every attempt is visible
function scorecard(candidates) {
  const money = meter => (!meter ? '-' : meter.known ? `$${meter.cost.toFixed(4)}` : 'unknown');
  const rows = candidates
    .filter(c => c.status !== 'not run')
    .map(c => `| ${c.model.name} | ${c.status.replace(/[|\r\n]+/g, ' ').slice(0, 300)} | ${c.meter?.input || 0} / ${c.meter?.output || 0} | ${money(c.meter)} |`);
  return ['| Model | Result | Tokens in / out | Cost |', '|---|---|---|---|', ...rows].join('\n');
}

function testLog(output) {
  return `<details><summary>Last test output</summary>\n\n~~~~\n${output.replace(/~{4,}/g, '~~~')}\n~~~~\n</details>`;
}

async function main() {
  let sandbox;
  let report;
  let knownSecrets = [];
  try {
    const octokit = github.getOctokit(core.getInput('github-token', { required: true }));
    const context = github.context;
    const { owner, repo } = context.repo;
    const { payload } = context;

    if (payload.issue && !payload.issue.pull_request) {
      core.info('This comment is on an issue, not a pull request. Nothing to do.');
      return;
    }
    const pull_number = payload.pull_request?.number ?? payload.issue?.number;
    if (!pull_number) throw new Error('This action only handles pull request and comment events.');
    const { data: pullRequest } = await octokit.rest.pulls.get({ owner, repo, pull_number });

    const refusal = await refusalReason({
      octokit,
      context,
      pullRequest,
      options: {
        marker: MARKER,
        requiredLabel: core.getInput('required-label') || 'claudecoder',
        triggerPhrase: core.getInput('trigger-phrase'),
        allowedBots: list('allowed-bots')
      }
    });
    if (refusal) {
      core.info(`Not processing PR #${pull_number}: ${refusal}.`);
      return;
    }
    // From here the sender is trusted, so outcomes are reported on the PR
    report = body => upsertComment({ octokit, owner, repo, issue_number: pull_number, body });

    const secrets = readCredentials();
    const { credentials } = secrets;
    knownSecrets = secrets.knownSecrets;

    const settings = readSettings();
    const allowDataCollection = core.getInput('allow-data-collection') === 'true';
    const isPublic = payload.repository?.private === false;
    const selected = new ModelSelector(
      core.getInput('models'),
      (core.getInput('ai-provider') || 'auto').toLowerCase(),
      credentials
    ).getAllModels();
    const models = selected.filter(m => isPublic || allowDataCollection || !mayTrainOnData(m));
    if (models.length === 0) {
      throw new Error('These models may train on your code and this repository is private. Choose other models or set allow-data-collection: true.');
    }

    const options = {
      maxTokens: positiveInteger('max-tokens', 64000),
      effort: core.getInput('effort'),
      requestTimeout: positiveInteger('request-timeout', 900000),
      denyDataCollection: !isPublic && !allowDataCollection
    };

    const changedFiles = await octokit.paginate(octokit.rest.pulls.listFiles, { owner, repo, pull_number, per_page: 100 });
    const priority = [...changedFiles.map(f => f.filename), payload.comment?.path].filter(Boolean);
    const repository = await readRepository({
      octokit, owner, repo,
      sha: pullRequest.head.sha,
      priority,
      exclude: list('exclude'),
      maxChars: settings.maxChars,
      knownSecrets,
      focus: settings.focused ? `${pullRequest.body || ''}\n${payload.comment?.body || ''}` : undefined
    });

    if (settings.testCommand) {
      sandbox = new Sandbox({
        testCommand: settings.testCommand,
        setupCommand: core.getInput('setup-command'),
        image: core.getInput('test-image') || 'node:24',
        timeout: settings.testTimeout,
        fetchArchive: async () =>
          (await octokit.rest.repos.downloadTarballArchive({ owner, repo, ref: pullRequest.head.sha })).data
      });
      await sandbox.prepare();
    }

    const run = {
      ...settings,
      credentials, options, knownSecrets, repository, sandbox,
      id: crypto.randomBytes(4).toString('hex'),
      context: { pullRequest, changedFiles, comment: payload.comment, repository },
      redactPrompt: ({ prefix, rest }) => ({ prefix: redact(prefix, knownSecrets), rest: redact(rest, knownSecrets) }),
      github: { octokit, owner, repo }
    };
    const candidates = models.map(model => new Candidate(model, run));
    const winner = await (settings.strategy === 'race' ? race : cascade)(candidates, run);

    const spent = settings.budget.spent;
    core.setOutput('cost-usd', spent.toFixed(4));
    const summary = [
      sandbox && !sandbox.baseline.ok ? 'Note: the tests already failed before any change.' : '',
      quiet(redact(scorecard(candidates), knownSecrets)),
      spent ? `Total estimated cost: $${spent.toFixed(4)} at list prices.` : ''
    ];

    if (!winner) {
      const tested = candidates.filter(c => c.testOutput).at(-1);
      const reason = redact(tested
        ? 'No change passed the tests, so nothing was committed.'
        : `All models failed. ${candidates.map(c => `${c.model.name}: ${c.status}`).join('; ')}`, knownSecrets);
      core.setFailed(`Action failed with error: ${reason}`);
      await report([quiet(reason), ...summary, tested ? quiet(testLog(tested.testOutput)) : ''].filter(Boolean).join('\n\n'));
      return;
    }

    const { changes, model } = winner;
    const dryRun = core.getInput('dry-run') === 'true';
    let sha;
    if (changes.length && !dryRun) {
      sha = await commitChanges({
        octokit, owner, repo,
        branch: pullRequest.head.ref,
        headSha: pullRequest.head.sha,
        repository,
        changes,
        message: `Apply changes suggested by ${model.name}`
      });
      core.setOutput('commit-sha', sha);
    }
    core.setOutput('model', model.name);

    const verified = sandbox && changes.length ? ' The tests passed.' : '';
    const headline = !changes.length
      ? `${model.name} did not suggest any changes.`
      : dryRun
        ? `Dry run: ${model.name} suggested these changes. Nothing was committed.${verified}`
        : `Changes suggested by ${model.name} were committed in ${sha}.${verified} Please review them. Commits made with the default GITHUB_TOKEN do not start other workflows.`;
    await report([
      headline,
      changes.map(c => `- ${c.content === null ? 'deleted' : 'wrote'} \`${c.path}\``).join('\n'),
      quiet(redact(winner.explanation, knownSecrets)).slice(0, 20000),
      ...summary
    ].filter(Boolean).join('\n\n'));
  } catch (error) {
    const message = redact(error.message, knownSecrets);
    core.setFailed(`Action failed with error: ${message}`);
    if (report) {
      await report(`ClaudeCoder could not complete this request: ${quiet(message)}`)
        .catch(e => core.warning(`Could not post the error: ${e.message}`));
    }
  } finally {
    await sandbox?.cleanup().catch(e => core.warning(`Could not clean up: ${e.message}`));
  }
}

if (require.main === module) {
  main();
}

module.exports = { main };
