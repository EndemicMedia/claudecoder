const COMMANDS = ['review', 'fix-ci', 'plan', 'approve'];
const PLAN = '<!-- claudecoder-plan';
const LOG_TAIL = 8000;

/** Splits '/claudecoder fix-ci and also X' into the command and the rest. */
function parseCommand(body, triggerPhrase) {
  const at = triggerPhrase ? body.toLowerCase().indexOf(triggerPhrase.toLowerCase()) : 0;
  const after = body.slice(at < 0 ? 0 : at + triggerPhrase.length).trim();
  const [first = ''] = after.split(/\s+/);
  const name = first.toLowerCase();
  return COMMANDS.includes(name) ? { name, rest: after.slice(first.length).trim() } : { name: 'change', rest: after };
}

const INSTRUCTIONS = {
  review: 'Review the pull request. Change nothing and write no file blocks. Reply with concrete problems ordered by severity, each with file and line and a failure scenario. Say so if you find none.',
  plan: 'Do not change anything yet and write no file blocks. Reply with a short numbered plan: the files to change, what changes in each, and open questions.'
};

/** The end of the logs of jobs that failed for this commit. */
async function failedLogs({ octokit, owner, repo, sha, ownRunId }) {
  const { data } = await octokit.rest.actions.listWorkflowRunsForRepo({ owner, repo, head_sha: sha, per_page: 50 });
  const logs = [];
  for (const run of data.workflow_runs.filter(r => r.conclusion === 'failure' && r.id !== ownRunId)) {
    const { data: jobs } = await octokit.rest.actions.listJobsForWorkflowRun({ owner, repo, run_id: run.id });
    for (const job of jobs.jobs.filter(j => j.conclusion === 'failure')) {
      if (logs.length === 3) return logs;
      const log = await octokit.rest.actions.downloadJobLogsForWorkflowRun({ owner, repo, job_id: job.id });
      logs.push(`=== ${run.name} / ${job.name} ===\n${String(log.data).slice(-LOG_TAIL)}`);
    }
  }
  return logs;
}

const planMarker = sha => `${PLAN} ${sha} -->`;

/**
 * The latest plan this action posted. Only bot comments count, so that nobody
 * can plant a plan for someone else to approve.
 */
async function approvedPlan({ octokit, owner, repo, issue_number, sha }) {
  const comments = await octokit.paginate(octokit.rest.issues.listComments, { owner, repo, issue_number, per_page: 100 });
  const plan = comments.filter(c => c.user?.type === 'Bot' && c.body?.startsWith(PLAN)).at(-1);
  if (!plan) throw new Error('There is no plan to approve. Comment with the plan command first.');
  if (!plan.body.startsWith(planMarker(sha))) {
    throw new Error('The branch changed after the plan was made. Ask for a new plan.');
  }
  return plan.body.slice(planMarker(sha).length).trim();
}

module.exports = { parseCommand, INSTRUCTIONS, failedLogs, planMarker, approvedPlan };
