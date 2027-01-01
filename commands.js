const COMMANDS = ['review', 'fix-ci', 'plan', 'approve', 'stages'];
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
  stages: 'Split the request into at most 5 steps that can each be committed and tested on their own, in order. Change nothing now. Reply with only JSON: {"steps":[{"title":"","instructions":""}]}.',
  plan: 'Do not change anything yet and write no file blocks. Reply with a short numbered plan: the files to change, what changes in each, and open questions.'
};

/** The end of the logs of jobs that failed for this commit. */
async function failedLogs({ octokit, owner, repo, sha, ownRunId }) {
  const { data } = await octokit.rest.actions.listWorkflowRunsForRepo({ owner, repo, head_sha: sha, per_page: 100 });
  const own = ownRunId &&
    (await octokit.rest.actions.getWorkflowRun({ owner, repo, run_id: ownRunId })).data.workflow_id;
  const repository = `${owner}/${repo}`.toLowerCase();
  // A fork's run of the same commit can print text chosen by a stranger
  const failed = data.workflow_runs.filter(r => r.conclusion === 'failure' && r.workflow_id !== own &&
    r.head_repository?.full_name?.toLowerCase() === repository);
  const logs = [];
  for (const run of failed) {
    const jobs = await octokit.paginate(octokit.rest.actions.listJobsForWorkflowRun, { owner, repo, run_id: run.id, per_page: 100 });
    for (const job of jobs.filter(j => j.conclusion === 'failure')) {
      if (logs.length === 3) return logs;
      const log = await octokit.rest.actions.downloadJobLogsForWorkflowRun({ owner, repo, job_id: job.id });
      logs.push(`=== ${run.name} / ${job.name} ===\n${String(log.data).slice(-LOG_TAIL)}`);
    }
  }
  return logs;
}

const TRUSTED = ['OWNER', 'MEMBER', 'COLLABORATOR'];

/**
 * What was asked and done on this pull request before. Only requests from people
 * with a role in the repository are included, as others could plant text.
 */
async function history({ octokit, owner, repo, pull_number, issue_number, current, triggerPhrase }) {
  const comments = await octokit.paginate(octokit.rest.issues.listComments, { owner, repo, issue_number, per_page: 100 });
  const asked = comments
    .filter(c => !(current && c.id === current) && TRUSTED.includes(c.author_association) &&
      triggerPhrase && c.body?.trimStart().toLowerCase().startsWith(triggerPhrase.toLowerCase()))
    .slice(-5)
    .map(c => `- asked: ${visible(c.body).split('\n')[0].slice(0, 300)}`);
  const commits = pull_number
    ? await octokit.paginate(octokit.rest.pulls.listCommits, { owner, repo, pull_number, per_page: 100 })
    : [];
  const done = commits.slice(-10).map(c => `- commit: ${c.commit.message.split('\n')[0].slice(0, 120)}`);
  return [...asked, ...done].join('\n');
}

const planMarker = sha => `${PLAN} ${sha} -->`;

// Text hidden from the person approving must not reach the model
const visible = text => text.replace(/<!--[\s\S]*?(-->|$)/g, '').trim();

/**
 * Tells this action's comments from other people's. A personal token has an
 * identity to compare with; GITHUB_TOKEN does not, and posts as the Actions bot.
 */
async function ownCommentFilter(octokit, allowedBots = []) {
  const login = await octokit.rest.users.getAuthenticated().then(r => r.data.login).catch(() => null);
  return c => (login
    ? c.user?.login === login
    : c.user?.type === 'Bot' && ['github-actions[bot]', ...allowedBots].includes(c.user.login));
}

/**
 * The latest plan this action posted. Only its own comments count, so that nobody
 * can plant a plan for someone else to approve.
 */
async function approvedPlan({ octokit, owner, repo, issue_number, sha, isOwn }) {
  const comments = await octokit.paginate(octokit.rest.issues.listComments, { owner, repo, issue_number, per_page: 100 });
  const plan = comments.filter(c => isOwn(c) && c.body?.startsWith(PLAN)).at(-1);
  if (!plan) throw new Error('There is no plan to approve. Comment with the plan command first.');
  if (!plan.body.startsWith(planMarker(sha))) {
    throw new Error('The branch changed after the plan was made. Ask for a new plan.');
  }
  return visible(plan.body.slice(planMarker(sha).length));
}

module.exports = { parseCommand, INSTRUCTIONS, failedLogs, planMarker, approvedPlan, ownCommentFilter, visible, history };
