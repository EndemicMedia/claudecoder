const crypto = require('crypto');
const core = require('@actions/core');
const { refusalReason, issueRefusal, autoFixRefusal } = require('./authorize');

const AUTO_FIX_TRAILER = 'ClaudeCoder-Auto-Fix: true';

/** Work on a new branch from the default branch, ending in a pull request. */
async function newBranchTarget({ octokit, context }, { prefix, title, body }) {
  const { owner, repo } = context.repo;
  const { data: repository } = await octokit.rest.repos.get({ owner, repo });
  const { data: ref } = await octokit.rest.git.getRef({ owner, repo, ref: `heads/${repository.default_branch}` });
  return {
    newBranch: true,
    isPublic: repository.private === false,
    changedFiles: [],
    pullRequest: {
      title: title.slice(0, 70),
      body,
      head: { ref: `claudecoder/${prefix}-${crypto.randomBytes(4).toString('hex')}`, sha: ref.object.sha },
      base: { ref: repository.default_branch, sha: ref.object.sha }
    }
  };
}

const skip = (what, reason) => {
  core.info(`Not processing ${what}: ${reason}.`);
  return null;
};

const changedFilesOf = (octokit, owner, repo, pull_number) =>
  octokit.paginate(octokit.rest.pulls.listFiles, { owner, repo, pull_number, per_page: 100 });

async function autoFixTarget({ octokit, context, options }) {
  const { owner, repo } = context.repo;
  const run = context.payload.workflow_run;
  if (!options.autoFix) return skip('the workflow run', 'auto-fix-ci is not enabled');
  if (run.conclusion !== 'failure') return skip('the workflow run', 'it did not fail');
  const pull_number = run.pull_requests?.[0]?.number;
  if (!pull_number) return skip('the workflow run', 'it belongs to no pull request of this repository');
  const { data: pullRequest } = await octokit.rest.pulls.get({ owner, repo, pull_number });
  const refusal = await autoFixRefusal({ octokit, context, pullRequest, options });
  if (refusal) return skip(`PR #${pull_number}`, refusal);

  // A fix that fails CI again must not loop forever
  const commits = await octokit.paginate(octokit.rest.pulls.listCommits, { owner, repo, pull_number, per_page: 100 });
  const attempts = commits.filter(c => c.commit.message.includes(AUTO_FIX_TRAILER)).length;
  if (attempts >= options.maxAutoFix) return skip(`PR #${pull_number}`, `${attempts} automatic fixes were already tried`);

  return { autoFix: true, pullRequest, pull_number, changedFiles: await changedFilesOf(octokit, owner, repo, pull_number) };
}

/** What to work on, or null when this event must be ignored. */
async function findTarget({ octokit, context, options }) {
  const { owner, repo } = context.repo;
  const { payload, eventName } = context;

  if (['schedule', 'workflow_dispatch'].includes(eventName)) {
    const { task } = options;
    if (!task) throw new Error('Scheduled and manual runs need the task input.');
    const target = await newBranchTarget({ octokit, context }, { prefix: 'task', title: task.split('\n')[0], body: task });
    return { ...target, isTask: true };
  }
  if (eventName === 'workflow_run') return autoFixTarget({ octokit, context, options });

  if (payload.issue && !payload.issue.pull_request) {
    const { issue } = payload;
    const refusal = await issueRefusal({ octokit, context, options });
    if (refusal) return skip(`issue #${issue.number}`, refusal);
    const target = await newBranchTarget({ octokit, context }, {
      prefix: `issue-${issue.number}`,
      title: issue.title,
      body: `Issue #${issue.number}: ${issue.title}\n\n${issue.body || ''}`
    });
    return { ...target, issue_number: issue.number };
  }

  const pull_number = payload.pull_request?.number ?? payload.issue?.number;
  if (!pull_number) throw new Error('This action handles pull request, issue comment, workflow_run and, with task, scheduled events.');
  const { data: pullRequest } = await octokit.rest.pulls.get({ owner, repo, pull_number });
  const refusal = await refusalReason({ octokit, context, pullRequest, options });
  if (refusal) return skip(`PR #${pull_number}`, refusal);
  return { pullRequest, pull_number, changedFiles: await changedFilesOf(octokit, owner, repo, pull_number) };
}

module.exports = { findTarget, AUTO_FIX_TRAILER };
