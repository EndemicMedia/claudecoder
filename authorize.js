/**
 * Decides whether an event may cause commits. Each function returns null when it
 * may, or the reason it may not. Nothing is posted on refusal, so outsiders
 * cannot make the action write anything.
 */
const hasLabel = (labels, name) => labels.some(l => l.name.toLowerCase() === name.toLowerCase());

async function personProblem({ octokit, context, sender, allowedBots }) {
  const { owner, repo } = context.repo;
  if (!sender?.login) return 'the event has no sender';
  if (sender.type === 'Bot') {
    return allowedBots.includes(sender.login) ? null : `${sender.login} is a bot not listed in allowed-bots`;
  }
  const { data } = await octokit.rest.repos.getCollaboratorPermissionLevel({ owner, repo, username: sender.login });
  return ['admin', 'write'].includes(data.permission) ? null : `${sender.login} does not have write access`;
}

function commentProblem(comment, { triggerPhrase }) {
  if (comment.body.includes('<!-- claudecoder')) return 'the comment was written by this action';
  if (triggerPhrase && !comment.body.trimStart().toLowerCase().startsWith(triggerPhrase.toLowerCase())) {
    return `the comment does not start with '${triggerPhrase}'`;
  }
  return null;
}

function branchProblem(context, pullRequest) {
  const { owner, repo } = context.repo;
  // Forks: the head branch name would be applied to this repository
  if (pullRequest.head.repo?.full_name?.toLowerCase() !== `${owner}/${repo}`.toLowerCase()) {
    return 'the PR comes from a fork';
  }
  if (pullRequest.head.ref === pullRequest.base.repo?.default_branch) {
    return 'the PR head is the default branch';
  }
  return null;
}

async function refusalReason({ octokit, context, pullRequest, options }) {
  const { comment, sender } = context.payload;
  if (!hasLabel(pullRequest.labels, options.requiredLabel)) {
    return `the PR does not have the '${options.requiredLabel}' label`;
  }
  return (comment && commentProblem(comment, options)) ||
    branchProblem(context, pullRequest) ||
    personProblem({ octokit, context, sender, allowedBots: options.allowedBots });
}

/** A comment on an issue, which leads to a new pull request. */
async function issueRefusal({ octokit, context, options }) {
  const { issue, comment, sender } = context.payload;
  if (!comment) return 'issues are only handled from comments';
  if (!hasLabel(issue.labels || [], options.requiredLabel)) {
    return `the issue does not have the '${options.requiredLabel}' label`;
  }
  return commentProblem(comment, options) ||
    personProblem({ octokit, context, sender, allowedBots: options.allowedBots });
}

/** A failed workflow run, which may be fixed without anyone asking. */
async function autoFixRefusal({ octokit, context, pullRequest, options }) {
  const run = context.payload.workflow_run;
  if (!hasLabel(pullRequest.labels, options.requiredLabel)) {
    return `the PR does not have the '${options.requiredLabel}' label`;
  }
  if (run.head_sha !== pullRequest.head.sha) return 'the failed run is not for the latest commit';
  return branchProblem(context, pullRequest) ||
    personProblem({ octokit, context, sender: run.triggering_actor || run.actor, allowedBots: options.allowedBots });
}

module.exports = { refusalReason, issueRefusal, autoFixRefusal };
