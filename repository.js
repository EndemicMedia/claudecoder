const core = require('@actions/core');
const ignore = require('ignore');
const { isSecretPath, containsSecret } = require('./secrets');

const MAX_FILE_BYTES = 200 * 1024;
const MAX_FILES = 600; // each file is one API request
const DEFAULT_EXCLUDES = ['node_modules', 'dist', 'build', 'vendor', 'coverage', '.github',
  '*.lock', 'package-lock.json', 'pnpm-lock.yaml', '*.min.*', '*.map', '.DS_Store'];

/**
 * Reads the tracked text files of a commit through the API. Reading the commit
 * rather than the workspace means the model sees the PR head, and never sees
 * untracked files or follows symlinks.
 */
async function readRepository({ octokit, owner, repo, sha, priority = [], exclude = [], maxChars, knownSecrets }) {
  const { data: commit } = await octokit.rest.git.getCommit({ owner, repo, commit_sha: sha });
  const { data: tree } = await octokit.rest.git.getTree({ owner, repo, tree_sha: commit.tree.sha, recursive: 'true' });
  if (tree.truncated) throw new Error('The repository is too large to list through the GitHub API.');

  const excluded = ignore().add([...DEFAULT_EXCLUDES, ...exclude]);
  const entries = new Map(tree.tree.filter(e => e.type !== 'tree').map(e => [e.path, e]));
  const rank = e => (priority.includes(e.path) ? 0 : 1);
  const candidates = [...entries.values()]
    .filter(e => e.type === 'blob' && e.mode !== '120000' && e.size <= MAX_FILE_BYTES)
    .filter(e => !excluded.ignores(e.path) && !isSecretPath(e.path))
    .sort((a, b) => rank(a) - rank(b) || a.size - b.size)
    .slice(0, MAX_FILES);

  const files = new Map();
  let used = 0;
  for (let i = 0; i < candidates.length && used < maxChars; i += 8) {
    const batch = candidates.slice(i, i + 8);
    const blobs = await Promise.all(batch.map(e => octokit.rest.git.getBlob({ owner, repo, file_sha: e.sha })));
    batch.forEach((entry, j) => {
      const buffer = Buffer.from(blobs[j].data.content, 'base64');
      if (buffer.includes(0)) return; // binary
      const text = buffer.toString('utf8');
      if (containsSecret(text, knownSecrets)) {
        core.warning(`Not sending ${entry.path}: it looks like it contains a secret`);
        return;
      }
      if (used + text.length > maxChars) return;
      used += text.length;
      files.set(entry.path, text);
    });
  }
  core.info(`Read ${files.size} of ${entries.size} files (${used} characters)`);
  return { treeSha: commit.tree.sha, entries, files };
}

/** Applies all changes as one commit. Fails if the branch moved since headSha. */
async function commitChanges({ octokit, owner, repo, branch, headSha, repository, changes, message }) {
  const { data: tree } = await octokit.rest.git.createTree({
    owner,
    repo,
    base_tree: repository.treeSha,
    tree: changes.map(({ path, content }) => {
      const mode = repository.entries.get(path)?.mode || '100644';
      return content === null ? { path, mode, type: 'blob', sha: null } : { path, mode, type: 'blob', content };
    })
  });
  const { data: commit } = await octokit.rest.git.createCommit({ owner, repo, message, tree: tree.sha, parents: [headSha] });
  try {
    await octokit.rest.git.updateRef({ owner, repo, ref: `heads/${branch}`, sha: commit.sha, force: false });
  } catch (error) {
    throw new Error(`Could not update ${branch}; it may have changed during the run. ${error.message}`);
  }
  return commit.sha;
}

module.exports = { readRepository, commitChanges };
