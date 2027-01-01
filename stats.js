// Pass rates live in their own ref, which touches no branch and starts no workflow
const REF = 'claudecoder/stats';
const FILE = 'stats.json';

async function loadStats({ octokit, owner, repo }) {
  try {
    const { data: ref } = await octokit.rest.git.getRef({ owner, repo, ref: REF });
    const { data: commit } = await octokit.rest.git.getCommit({ owner, repo, commit_sha: ref.object.sha });
    const { data: tree } = await octokit.rest.git.getTree({ owner, repo, tree_sha: commit.tree.sha });
    const { data: blob } = await octokit.rest.git.getBlob({ owner, repo, file_sha: tree.tree.find(e => e.path === FILE).sha });
    try {
      return { exists: true, models: JSON.parse(Buffer.from(blob.content, 'base64').toString('utf8')) };
    } catch {
      return { exists: true, models: {} };
    }
  } catch (error) {
    if (error.status === 404) return { exists: false, models: {} };
    throw error;
  }
}

const key = model => `${model.provider}/${model.name}`;

/** Most often passing first; unknown models count as even odds and keep their order. */
function orderByRecord(models, stats) {
  const rate = m => {
    const { passed = 0, failed = 0 } = stats.models[key(m)] || {};
    return (passed + 1) / (passed + failed + 2);
  };
  return [...models].sort((a, b) => rate(b) - rate(a));
}

async function saveStats({ octokit, owner, repo, stats, candidates }) {
  const tested = candidates.filter(c => c.passed !== undefined);
  if (!tested.length) return;
  for (const c of tested) {
    const entry = (stats.models[key(c.model)] ||= { passed: 0, failed: 0 });
    entry[c.passed ? 'passed' : 'failed'] += 1;
  }
  const { data: tree } = await octokit.rest.git.createTree({
    owner, repo, tree: [{ path: FILE, mode: '100644', type: 'blob', content: `${JSON.stringify(stats.models, null, 2)}\n` }]
  });
  const { data: commit } = await octokit.rest.git.createCommit({ owner, repo, message: 'Update model record', tree: tree.sha, parents: [] });
  if (stats.exists) {
    await octokit.rest.git.updateRef({ owner, repo, ref: REF, sha: commit.sha, force: true });
  } else {
    await octokit.rest.git.createRef({ owner, repo, ref: `refs/${REF}`, sha: commit.sha });
  }
}

module.exports = { loadStats, orderByRecord, saveStats };
