const core = require('@actions/core');
const { AIProviderFactory } = require('./ai-provider');
const { parseChanges, requestedFiles } = require('./changes');
const { loadFiles } = require('./repository');
const { buildPrompt } = require('./prompt');
const { redact } = require('./secrets');

const MAX_FILE_ROUNDS = 2;

/** One model's attempt at the request, which can be repaired after failed tests. */
class Candidate {
  constructor(model, run) {
    this.model = model;
    this.run = run;
    this.files = new Map(run.repository.files);
    this.status = 'not run';
  }

  async ask(suffix = '') {
    const { run, model } = this;
    const { prefix, rest } = run.redactPrompt(buildPrompt({ ...run.context, files: this.files, id: run.id, focused: run.focused }));
    this.client.cachePrefix = prefix;
    return this.client.getCompleteResponse(prefix + rest + suffix, run.maxRequests, run.id);
  }

  async generate(suffix = '') {
    const { run, model } = this;
    if (!this.client) {
      const meter = run.budget.meter(await run.priceOf(model));
      this.client = AIProviderFactory.createProvider(model.provider, run.credentials, { ...run.options, model: model.name });
      this.client.meter = this.meter = meter;
    }

    let response = await this.ask(suffix);
    for (let round = 0; run.focused && round < MAX_FILE_ROUNDS; round++) {
      const wanted = requestedFiles(response, run.id).filter(p => !this.files.has(p));
      if (!wanted.length) break;
      core.info(`${model.name} asked for ${wanted.length} more files`);
      await loadFiles({ ...run.github, repository: run.repository, paths: wanted, files: this.files, maxChars: run.maxChars, knownSecrets: run.knownSecrets });
      response = await this.ask(suffix);
    }
    if (run.focused && requestedFiles(response, run.id).length && !response.includes(`<<<FILE ${run.id} `)) {
      throw new Error('it kept asking for files instead of answering');
    }

    const view = { entries: run.repository.entries, files: this.files };
    Object.assign(this, parseChanges(response, run.id, view, run.knownSecrets));
    this.status = this.changes.length ? 'generated' : 'no changes';
  }

  async verify() {
    const result = await this.run.sandbox.verify(this.changes);
    this.testOutput = redact(result.output, this.run.knownSecrets);
    this.status = result.ok ? 'tests passed' : result.timedOut ? 'tests timed out' : 'tests failed';
    return result.ok;
  }

  // Gives the model the test output and one more try at the whole change
  async repair() {
    const previous = this.changes
      .map(c => (c.content === null
        ? `<<<DELETE ${this.run.id} ${c.path}>>>`
        : `<<<FILE ${this.run.id} ${c.path}>>>\n${c.content}<<<END_FILE ${this.run.id}>>>`))
      .join('\n');
    await this.generate(`\n\nYour previous attempt:\n${previous}\n\nThe test command failed with:\n<test_output>\n${this.testOutput}\n</test_output>\nReply with the complete corrected set of changes against the original files.`);
  }

  fail(error) {
    core.warning(`${this.model.displayName} failed: ${error.message}`);
    this.status = `error: ${error.message}`;
  }
}

// Tries models in order, moving on after errors or, with tests, failed changes
async function cascade(candidates, run) {
  let unchanged = null;
  for (const candidate of candidates) {
    try {
      await candidate.generate();
      if (!run.sandbox || !candidate.changes.length) {
        // With tests, "no changes" from one model is not proof that none are needed
        if (!run.sandbox) return candidate;
        unchanged ||= candidate;
        continue;
      }
      for (let attempt = 0; ; attempt++) {
        if (await candidate.verify()) return candidate;
        if (attempt >= run.repairAttempts) break;
        core.info(`${candidate.model.name} failed the tests; asking it to repair the change`);
        await candidate.repair();
        if (!candidate.changes.length) break;
      }
    } catch (error) {
      candidate.fail(error);
    }
  }
  // Nothing passed; if no model even proposed a change, say that instead
  return candidates.some(c => c.testOutput) ? null : unchanged;
}

// Runs all models at once and takes the cheapest change that passes the tests
async function race(candidates, run) {
  await Promise.all(candidates.map(c => c.generate().catch(error => c.fail(error))));
  const cost = c => (c.meter?.known ? c.meter.cost : Infinity);
  const ranked = candidates.filter(c => c.changes?.length).sort((a, b) => cost(a) - cost(b) || 0);
  for (const candidate of ranked) {
    try {
      if (await candidate.verify()) return candidate;
    } catch (error) {
      candidate.fail(error);
    }
  }
  return ranked.length ? null : candidates.find(c => c.status === 'no changes') || null;
}

module.exports = { Candidate, cascade, race };
