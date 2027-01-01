const core = require('@actions/core');
const { Candidate, verifyWithRepairs } = require('./pipeline');
const { applyToRepository } = require('./repository');
const { INSTRUCTIONS } = require('./commands');

const MAX_STEPS = 5;

function parseSteps(reply) {
  try {
    const { steps } = JSON.parse(reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1));
    return steps.filter(s => s.instructions).slice(0, MAX_STEPS);
  } catch {
    return [];
  }
}

/**
 * Carries out a large request as a series of steps, each tested and committed
 * before the next starts. Stops at the first step that does not pass, keeping
 * the branch in a working state.
 */
async function staged(models, run, agents, commit) {
  let planner;
  let steps = [];
  for (const model of models) {
    planner = new Candidate(model, run, 'plan');
    agents.push(planner);
    try {
      steps = parseSteps(await planner.consult(INSTRUCTIONS.stages));
      if (steps.length) break;
    } catch (error) {
      planner.fail(error);
    }
  }
  if (!steps.length) throw new Error('No model returned a usable list of steps.');

  const results = steps.map((step, i) => ({ title: step.title || `step ${i + 1}`, state: 'not started' }));
  for (const [i, step] of steps.entries()) {
    const done = results.slice(0, i).map(r => r.title).join('; ');
    let winner = null;
    for (const model of models) {
      const candidate = new Candidate(model, run, `step ${i + 1}`);
      agents.push(candidate);
      try {
        await candidate.generate(`\n\nThe request is being done in steps.${done ? ` Already done: ${done}.` : ''} Now do only this step, and leave the code working:\n${step.instructions}`);
        if (!candidate.changes.length) {
          winner = candidate;
          break;
        }
        if (await verifyWithRepairs(candidate, run)) {
          winner = candidate;
          break;
        }
      } catch (error) {
        candidate.fail(error);
      }
    }
    if (!winner) {
      results[i].state = 'failed the tests';
      break;
    }
    if (!winner.changes.length) {
      results[i].state = 'needed no change';
      continue;
    }
    try {
      const { sha, treeSha } = await commit(winner);
      await run.sandbox.accept(winner.changes);
      applyToRepository(run.repository, winner.changes, treeSha);
      run.everything = undefined;
      results[i].state = sha ? `committed ${sha.slice(0, 7)}` : 'passed (dry run)';
    } catch (error) {
      core.warning(error.message);
      results[i].state = `could not be committed: ${error.message}`;
      break;
    }
  }
  return results;
}

module.exports = { staged, parseSteps };
