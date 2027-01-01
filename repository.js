const core = require('@actions/core');
const ignore = require('ignore');
const { isSecretPath, containsSecret } = require('./secrets');

const MAX_FILE_BYTES = 512 * 1024;
const MAX_FILES = 600; // each file is one API request
const DEFAULT_EXCLUDES = ['node_modules', 'dist', 'build', 'vendor', 'coverage', '.github',
  '*.lock', 'package-lock.json', 'pnpm-lock.yaml', '*.min.*', '*.map', '.DS_Store'];

const dirname = p => p.slice(0, p.lastIndexOf('/') + 1);

// Guidance and formatter settings are sent even when only some files are
const CONVENTIONS = /(^|\/)(AGENTS\.md|CLAUDE\.md|\.editorconfig|\.prettierrc[^/]*|prettier\.config\.[cm]?js|\.eslintrc[^/]*|eslint\.config\.[cm]?js|\.stylelintrc[^/]*|ruff\.toml|\.rubocop\.yml)$/;

// Changed and mentioned files, their neighbours, and top-level manifests and docs
function focusFilter(priority, text) {
  const dirs = new Set(priority.map(dirname).filter(Boolean));
  return path => {
    const name = path.slice(path.lastIndexOf('/') + 1);
    return CONVENTIONS.test(path) || priority.includes(path) || dirs.has(dirname(path)) || text.includes(path) || (name.includes('.') && name.length > 4 && text.includes(name)) ||
      (!path.includes('/') && /(^readme|package\.json$|\.toml$|^go\.mod$|^makefile$|^requirements\.txt$)/i.test(path));
  };
}

/** Adds the given paths to `files`, applying every safety filter. */
async function loadFiles({ octokit, owner, repo, repository, paths, files, maxChars, knownSecrets }) {
  const candidates = paths.map(p => repository.entries.get(p)).filter(e => e && !files.has(e.path) && repository.eligible(e));
  let used = [...files.values()].reduce((sum, text) => sum + text.length, 0);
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
  return used;
}

/**
 * Reads the tracked text files of a commit through the API. Reading the commit
 * rather than the workspace means the model sees the PR head, and never sees
 * untracked files or follows symlinks.
 */
async function readRepository({ octokit, owner, repo, sha, priority = [], exclude = [], maxChars, knownSecrets, focus }) {
  const { data: commit } = await octokit.rest.git.getCommit({ owner, repo, commit_sha: sha });
  const { data: tree } = await octokit.rest.git.getTree({ owner, repo, tree_sha: commit.tree.sha, recursive: 'true' });
  if (tree.truncated) throw new Error('The repository is too large to list through the GitHub API.');

  // One matcher per source, so that '!path' in one cannot undo another
  const matchers = [DEFAULT_EXCLUDES, ...exclude.map(e => [].concat(e))].map(list => ignore().add(list));
  const excluded = { ignores: p => matchers.some(m => m.ignores(p)) };
  const entries = new Map(tree.tree.filter(e => e.type !== 'tree').map(e => [e.path, e]));
  const eligible = e => e.type === 'blob' && e.mode !== '120000' && e.size <= MAX_FILE_BYTES &&
    !excluded.ignores(e.path) && !isSecretPath(e.path);
  const repository = { treeSha: commit.tree.sha, entries, eligible, files: new Map() };

  const focused = focus === undefined ? () => true : focusFilter(priority, focus);
  const rank = e => (priority.includes(e.path) ? 0 : CONVENTIONS.test(e.path) ? 1 : 2);
  const paths = [...entries.values()]
    .filter(e => eligible(e) && focused(e.path))
    .sort((a, b) => rank(a) - rank(b) || a.size - b.size)
    .slice(0, MAX_FILES)
    .map(e => e.path);

  const used = await loadFiles({ octokit, owner, repo, repository, paths, files: repository.files, maxChars, knownSecrets });
  core.info(`Read ${repository.files.size} of ${entries.size} files (${used} characters)`);
  return repository;
}

/** Lines containing a literal string, across every file the model may read. */
function searchFiles(files, text, limit = 40) {
  const found = [];
  for (const [path, content] of files) {
    const rows = content.split('\n');
    for (let i = 0; i < rows.length && found.length < limit; i++) {
      if (rows[i].includes(text)) found.push(`${path}:${i + 1}: ${rows[i].trim().slice(0, 160)}`);
    }
  }
  return found.join('\n') || '(no matches)';
}

/** Brings the in-memory repository up to date with a commit just made. */
function applyToRepository(repository, changes, treeSha) {
  for (const { path, content } of changes) {
    if (content === null) {
      repository.entries.delete(path);
      repository.files.delete(path);
    } else {
      const mode = repository.entries.get(path)?.mode || '100644';
      repository.entries.set(path, { path, mode, type: 'blob', size: Buffer.byteLength(content) });
      repository.files.set(path, content);
    }
  }
  repository.treeSha = treeSha;
}

/** Applies all changes as one commit. Fails if the branch moved since headSha. */
async function commitChanges({ octokit, owner, repo, branch, headSha, repository, changes, message, createBranch = false }) {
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
  if (createBranch) {
    await octokit.rest.git.createRef({ owner, repo, ref: `refs/heads/${branch}`, sha: commit.sha });
    return { sha: commit.sha, treeSha: tree.sha };
  }
  try {
    await octokit.rest.git.updateRef({ owner, repo, ref: `heads/${branch}`, sha: commit.sha, force: false });
  } catch (error) {
    throw new Error(`Could not update ${branch}; it may have changed during the run. ${error.message}`);
  }
  return { sha: commit.sha, treeSha: tree.sha };
}

module.exports = { readRepository, loadFiles, commitChanges, searchFiles, applyToRepository };
