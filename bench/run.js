/**
 * Measures passes and cost per strategy on the cases in cases.js. Needs Docker
 * and provider credentials in the usual environment variables. It spends money:
 *
 *   BENCH_MODELS=<model,...> BENCH_STRATEGIES=single,race,ultra BENCH_CAP=2 node bench/run.js
 */
const crypto = require('crypto');
const fs = require('fs').promises;
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { ModelSelector } = require('../model-selector');
const { Candidate, cascade, race } = require('../pipeline');
const { ultra } = require('../ultra');
const { Sandbox } = require('../sandbox');
const { priceBook, Budget } = require('../pricing');
const cases = require('./cases');

const env = process.env;
const credentials = {
  anthropicApiKey: env.ANTHROPIC_API_KEY,
  awsAccessKeyId: env.AWS_ACCESS_KEY_ID,
  awsSecretAccessKey: env.AWS_SECRET_ACCESS_KEY,
  awsRegion: env.AWS_REGION || 'us-east-1',
  openrouterApiKey: env.OPENROUTER_API_KEY,
  opencodeApiKey: env.OPENCODE_API_KEY,
  syntheticApiKey: env.SYNTHETIC_API_KEY
};

async function archive(files) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bench-'));
  await fs.mkdir(path.join(root, 'repo'));
  for (const [name, text] of Object.entries(files)) await fs.writeFile(path.join(root, 'repo', name), text);
  execFileSync('tar', ['-czf', path.join(root, 'a.tgz'), '-C', root, 'repo']);
  const data = await fs.readFile(path.join(root, 'a.tgz'));
  await fs.rm(root, { recursive: true, force: true });
  return data;
}

async function attempt(testCase, strategy, models, budget, priceOf) {
  const data = await archive({ ...testCase.files, 'hidden.test.js': testCase.test });
  const sandbox = new Sandbox({ testCommand: 'node hidden.test.js', image: 'node:24-slim', timeout: 60000, fetchArchive: async () => data });
  try {
    await sandbox.prepare();
    const entries = new Map(Object.keys(testCase.files).map(p => [p, { path: p, type: 'blob', mode: '100644', size: 1 }]));
    const repository = { entries, files: new Map(Object.entries(testCase.files)), eligible: () => true };
    const pullRequest = { title: testCase.name, body: testCase.request, base: { ref: 'main' } };
    const run = {
      budget, priceOf, credentials, repository, sandbox,
      id: crypto.randomBytes(4).toString('hex'),
      options: { maxTokens: 8000, requestTimeout: 300000 },
      context: { pullRequest, changedFiles: [], repository },
      redactPrompt: p => p,
      knownSecrets: [],
      maxRequests: 3,
      testCommand: 'node hidden.test.js',
      // The hidden test must stay hidden, so no repair sees its output
      repairAttempts: 0
    };
    const agents = [];
    let winner;
    if (strategy === 'ultra') {
      winner = await ultra(models, run, agents);
    } else {
      const chosen = strategy === 'single' ? models.slice(0, 1) : models;
      agents.push(...chosen.map(m => new Candidate(m, run)));
      winner = await (strategy === 'race' ? race : cascade)(agents, run);
    }
    return { passed: Boolean(winner?.passed), why: winner?.passed ? '' : agents.map(a => a.status).join('; ').slice(0, 160) };
  } catch (error) {
    return { passed: false, why: error.message.slice(0, 160) };
  } finally {
    await sandbox.cleanup();
  }
}

async function main() {
  const models = new ModelSelector(env.BENCH_MODELS, 'auto', credentials).getAllModels();
  const strategies = (env.BENCH_STRATEGIES || 'single,race,ultra').split(',');
  const selected = cases.slice(0, Number(env.BENCH_LIMIT) || cases.length);
  const priceOf = priceBook();
  const results = [];
  for (const strategy of strategies) {
    const budget = new Budget(Number(env.BENCH_CAP) || 2);
    const failed = [];
    let passed = 0;
    for (const testCase of selected) {
      const result = await attempt(testCase, strategy, models, budget, priceOf);
      if (result.passed) passed++;
      else failed.push(`${testCase.name} (${result.why})`);
      console.error(`${strategy} | ${testCase.name} | ${result.passed ? 'pass' : 'FAIL'}`);
    }
    results.push({ strategy, passed, total: selected.length, cost: budget.spent, failed });
  }

  console.log(`Models: ${models.map(m => m.name).join(', ')}`);
  console.log('| Strategy | Passed | Cost | Cost per pass |\n|---|---|---|---|');
  for (const r of results) {
    console.log(`| ${r.strategy} | ${r.passed}/${r.total} | $${r.cost.toFixed(4)} | ${r.passed ? `$${(r.cost / r.passed).toFixed(5)}` : '-'} |`);
  }
  for (const r of results) if (r.failed.length) console.log(`${r.strategy} failed: ${r.failed.join(' | ')}`);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
