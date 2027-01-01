/**
 * Decides whether an event may cause commits. Returns null when it may, or the
 * reason it may not. Nothing is posted on refusal, so outsiders cannot make the
 * action write anything.
 */
async function refusalReason({ octokit, context, pullRequest, options }) {
  const { owner, repo } = context.repo;
  const { comment, sender } = context.payload;

  if (!pullRequest.labels.some(l => l.name.toLowerCase() === options.requiredLabel.toLowerCase())) {
    return `the PR does not have the '${options.requiredLabel}' label`;
  }
  if (comment) {
    if (comment.body.includes('<!-- claudecoder')) return 'the comment was written by this action';
    if (options.triggerPhrase && !comment.body.trimStart().toLowerCase().startsWith(options.triggerPhrase.toLowerCase())) {
      return `the comment does not start with '${options.triggerPhrase}'`;
    }
  }

  // Forks: the head branch name would be applied to this repository
  if (pullRequest.head.repo?.full_name?.toLowerCase() !== `${owner}/${repo}`.toLowerCase()) {
    return 'the PR comes from a fork';
  }
  if (pullRequest.head.ref === pullRequest.base.repo?.default_branch) {
    return 'the PR head is the default branch';
  }

  if (!sender?.login) return 'the event has no sender';
  if (sender.type === 'Bot') {
    return options.allowedBots.includes(sender.login) ? null : `${sender.login} is a bot not listed in allowed-bots`;
  }
  const { data } = await octokit.rest.repos.getCollaboratorPermissionLevel({ owner, repo, username: sender.login });
  return ['admin', 'write'].includes(data.permission) ? null : `${sender.login} does not have write access`;
}

module.exports = { refusalReason };
