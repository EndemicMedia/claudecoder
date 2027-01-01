const core = require('@actions/core');
const { AIProviderFactory } = require('./ai-provider');
const { parseChanges, requestedFiles, requestedSearches, hasChanges } = require('./changes');
const { loadFiles, searchFiles } = require('./repository');
const { containsSecret } = require('./secrets');
const { buildPrompt } = require('./prompt');
const { redactOutput } = require('./secrets');

const MAX_FILE_ROUNDS = 2;
const MAX_AGENT_ROUNDS = 8;
// Each file not yet read is one API request, and a run has about 1000 an hour
const MAX_SEARCH_FETCH = 300;

// Changes in the same block format the model replies with
const describe = (changes, id) => changes
  .map(c => (c.content === null
    ? `<<<DELETE ${id} ${c.path}>>>`
    : `<<<FILE ${id} ${c.path}>>>\n${c.content}<<<END_FILE ${id}>>>`))
  .join('\n');

// The locked files win over anything proposed for the same path
const withLocked = (changes, locked) =>
  [...changes.filter(c => !locked.some(l => l.path === c.path)), ...locked];

/** One model's attempt at the request, which can be repaired after failed tests. */
class Candidate {
  constructor(model, run, role = '') {
    this.role = role;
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

  async connect() {
    if (this.client) return;
    const { run, model } = this;
    const meter = run.budget.meter(await run.priceOf(model));
    this.client = AIProviderFactory.createProvider(model.provider, run.credentials, { ...run.options, model: model.name });
    this.client.meter = this.meter = meter;
  }

  // Every file the model may read, loaded once for searching
  async searchable() {
    const { run } = this;
    run.everything ||= (async () => {
      const all = new Map(run.repository.files);
      const paths = [...run.repository.entries.values()]
        .filter(e => !all.has(e.path) && run.repository.eligible(e))
        .slice(0, MAX_SEARCH_FETCH)
        .map(e => e.path);
      await loadFiles({ ...run.github, repository: run.repository, paths, files: all, maxChars: run.maxChars * 4, knownSecrets: run.knownSecrets });
      return all;
    })().catch(error => {
      // The next model may try again
      run.everything = undefined;
      throw error;
    });
    return run.everything;
  }

  // One answer from the model, after giving it the files and searches it asks for
  async converse(suffix = '') {
    const { run, model } = this;
    await this.connect();
    let response = await this.ask(suffix);
    const rounds = run.agent ? run.agentSteps || MAX_AGENT_ROUNDS : MAX_FILE_ROUNDS;
    const searched = new Map();
    for (let round = 0; run.focused && round < rounds && !hasChanges(response, run.id); round++) {
      const wanted = requestedFiles(response, run.id).filter(p => !this.files.has(p));
      const queries = run.agent ? requestedSearches(response, run.id).filter(q => !searched.has(q)).slice(0, 5) : [];
      if (!wanted.length && !queries.length) break;
      core.info(`${model.name} asked for ${wanted.length} files and ${queries.length} searches`);
      await loadFiles({ ...run.github, repository: run.repository, paths: wanted, files: this.files, maxChars: run.maxChars, knownSecrets: run.knownSecrets });
      for (const query of queries) searched.set(query, searchFiles(await this.searchable(), query));
      const results = [...searched].map(([q, found]) => `Search for ${JSON.stringify(q)}:\n${found}`).join('\n\n');
      response = await this.ask(results ? `${suffix}\n\n<search_results>\n${results}\n</search_results>` : suffix);
    }
    const stillAsking = requestedFiles(response, run.id).length || requestedSearches(response, run.id).length;
    if (run.focused && stillAsking && !hasChanges(response, run.id)) {
      throw new Error('it kept asking for files instead of answering');
    }
    return response;
  }

  // A prose answer: nothing in it is applied
  async consult(instruction) {
    const response = await this.converse(`\n\nFor this reply only, ignore the instructions about file blocks. ${instruction}`);
    this.status = 'answered';
    return response.replace('END_OF_SUGGESTIONS', '').trim();
  }

  async generate(suffix = '') {
    const { run } = this;
    const locked = run.locked || [];
    if (locked.length) {
      suffix += `\n\nThese new tests will be committed with your change. Make them pass and do not edit them:\n${describe(locked, run.id)}`;
    }
    const response = await this.converse(suffix);
    const view = { entries: run.repository.entries, files: this.files };
    const parsed = parseChanges(response, run.id, view, run.knownSecrets);
    this.explanation = parsed.explanation;
    this.subject = parsed.subject || this.subject;
    this.changes = withLocked(parsed.changes, locked);
    this.status = parsed.changes.length ? 'generated' : 'no changes';
  }

  async verify() {
    const result = await this.run.sandbox.verify(this.changes);
    this.testOutput = redactOutput(result.output, this.run.knownSecrets);
    // A formatter's output is committed, so it gets the same secret check
    if (result.ok && result.changes) {
      if (result.changes.some(c => c.content && containsSecret(c.content, this.run.knownSecrets))) {
        throw new Error('the formatted files look like they contain a secret');
      }
      this.changes = result.changes;
    }
    if (this.run.testCommand === '') {
      this.status = result.ok ? 'formatted' : 'formatting failed';
    } else {
      this.passed = result.ok;
      this.status = result.ok ? 'tests passed' : result.timedOut ? 'tests timed out' : 'tests failed';
    }
    return result.ok;
  }

  // Gives the model the test output and one more try at the whole change
  async repair() {
    await this.generate(`\n\nYour previous attempt:\n${describe(this.changes, this.run.id)}\n\nThe test command failed with:\n<test_output>\n${this.testOutput}\n</test_output>\nReply with the complete corrected set of changes against the original files.`);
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
      if (await verifyWithRepairs(candidate, run)) return candidate;
    } catch (error) {
      candidate.fail(error);
    }
  }
  // Nothing passed; if no model even proposed a change, say that instead
  return candidates.some(c => c.testOutput) ? null : unchanged;
}

// Runs all models at once and takes the cheapest change that passes the tests
async function race(candidates, run) {
  await run.budget.concurrently(candidates.length,
    () => Promise.all(candidates.map(c => c.generate().catch(error => c.fail(error)))));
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

// Checks a winner that may need repairs
async function verifyWithRepairs(candidate, run) {
  for (let attempt = 0; ; attempt++) {
    if (await candidate.verify()) return true;
    if (attempt >= run.repairAttempts) return false;
    core.info(`${candidate.model.name} failed the tests; asking it to repair the change`);
    await candidate.repair();
    if (!candidate.changes.length) {
      candidate.status = 'tests failed; no corrected change was offered';
      return false;
    }
  }
}

// Asks for a test that fails today, which the change then has to satisfy
async function writeFailingTest(candidate, run) {
  if (!run.sandbox.baseline?.ok) return 'skipped: the tests already fail';
  try {
    await candidate.generate('\n\nFor now, only write automated tests that fail today and will pass once the request is done. Do not change the code under test. If it cannot be tested, change nothing.');
    if (!candidate.changes.length) return 'no test was written';
    const result = await run.sandbox.verify(candidate.changes);
    if (result.timedOut) return 'the proposed test timed out, so it was discarded';
    if (result.stage === 'format') return 'the proposed test could not be formatted, so it was discarded';
    candidate.status = result.ok ? 'test did not fail, discarded' : 'wrote a failing test';
    if (result.ok) return 'the proposed test did not fail, so it was discarded';
    run.locked = candidate.changes;
    return 'a test that failed before the change was added';
  } catch (error) {
    candidate.fail(error);
    return 'writing a test failed';
  }
}

/**
 * Has the first model rate the request, and starts with the last (strongest)
 * model when it is hard. Cheaper than failing with a weak model first.
 */
async function routeByDifficulty(models, run, agents) {
  if (models.length < 2) return { models, note: '' };
  const rater = new Candidate(models[0], run, 'rating');
  agents.push(rater);
  try {
    const reply = await rater.consult('Rate how hard the request is to implement correctly, from 1 (trivial edit) to 5 (subtle, many files). Reply with only the number.');
    const rating = Number(reply.match(/[1-5]/)?.[0]);
    if (!(rating >= 4)) return { models, note: `Difficulty ${rating || 'unknown'}: started with ${models[0].name}.` };
    return { models: [models.at(-1), ...models.slice(0, -1)], note: `Difficulty ${rating}: started with ${models.at(-1).name}.` };
  } catch (error) {
    rater.fail(error);
    return { models, note: '' };
  }
}

module.exports = { Candidate, cascade, race, verifyWithRepairs, writeFailingTest, routeByDifficulty, describe };
