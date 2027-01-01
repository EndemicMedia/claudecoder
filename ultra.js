const core = require('@actions/core');
const { Candidate, verifyWithRepairs, describe } = require('./pipeline');

const MAX_TASKS = 4;

function parseTasks(reply) {
  try {
    const { tasks } = JSON.parse(reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1));
    return tasks.filter(t => t.instructions).slice(0, MAX_TASKS);
  } catch {
    return [];
  }
}

const vendor = model => (model.name.includes('/') ? model.name.split('/')[0] : model.name.split('-')[0]);

/**
 * Plan, work in parallel, integrate, cross-review, then verify. The first model
 * leads; the others do the tasks; a model from another vendor reviews.
 */
async function ultra(models, run, agents) {
  const agent = (model, role) => {
    const created = new Candidate(model, run, role);
    agents.push(created);
    return created;
  };
  // The first model that answers leads
  let lead;
  let plan;
  for (const model of models) {
    const planner = agent(model, 'plan');
    try {
      plan = await planner.consult(
        `Split the request into at most ${MAX_TASKS} independent tasks that touch different files. Reply with only JSON: {"tasks":[{"title":"","instructions":""}]}. Use one task if it cannot be split.`);
      lead = model;
      break;
    } catch (error) {
      planner.fail(error);
    }
  }
  if (!lead) return null;
  const tasks = parseTasks(plan);
  const others = models.filter(m => m !== lead);
  const workers = others.length ? others : [lead];

  const results = await run.budget.concurrently(tasks.length, () => Promise.all(tasks.map(async (task, i) => {
    const worker = agent(workers[i % workers.length], `task: ${task.title || i + 1}`);
    try {
      await worker.generate(`\n\nDo only this part of the request; others are handling the rest:\n${task.instructions}`);
      return worker;
    } catch (error) {
      worker.fail(error);
      return null;
    }
  })));

  const done = results.filter(Boolean);
  const merged = new Map();
  let conflict = false;
  for (const { changes } of done) {
    for (const change of changes) {
      conflict ||= merged.has(change.path) && merged.get(change.path).content !== change.content;
      merged.set(change.path, change);
    }
  }

  const author = agent(lead, 'integrate');
  if (conflict || done.length < tasks.length || !tasks.length) {
    const proposals = done.map((w, i) => `Proposal ${i + 1}:\n${describe(w.changes, run.id)}`).join('\n\n');
    await author.generate(proposals ? `\n\nCombine these partial proposals into one complete change, doing any part that is missing:\n${proposals}` : '');
  } else {
    await author.connect();
    author.changes = [...merged.values()];
    author.explanation = `Built from these tasks:\n${tasks.map((t, i) => `- ${t.title || `task ${i + 1}`}`).join('\n')}`;
    author.status = author.changes.length ? 'combined' : 'no changes';
  }

  let review = '';
  if (author.changes.length) {
    const reviewModel = run.reviewModel ||
      [...models].reverse().find(m => vendor(m) !== vendor(lead)) || models.at(-1);
    try {
      review = await agent(reviewModel, 'review').consult(
        `Look for bugs and missed requirements in this proposed change:\n${describe(author.changes, run.id)}\nReply with exactly APPROVE if there are none, otherwise list the problems.`);
      if (!/^APPROVE\b/.test(review)) {
        const { changes, explanation } = author;
        await author.generate(`\n\nYour proposed change:\n${describe(author.changes, run.id)}\n\nA reviewer found:\n${review}\nReply with the complete corrected change against the original files.`);
        // A reply with no file blocks means the author stands by the change
        if (!author.changes.length) Object.assign(author, { changes, explanation, status: 'kept after review' });
        review = `The reviewer raised points, which were sent back:\n${review}`;
      } else {
        review = 'The reviewer approved the change.';
      }
    } catch (error) {
      // A missing review is reported; the tests still decide
      core.warning(`Review failed: ${error.message}`);
      review = `The review did not run: ${error.message}`;
    }
  }

  author.explanation = [author.explanation, review].filter(Boolean).join('\n\n');
  if (run.sandbox && author.changes.length && !(await verifyWithRepairs(author, run))) return null;
  return author;
}

module.exports = { ultra, parseTasks };
