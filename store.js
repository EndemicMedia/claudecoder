/**
 * Small JSON records kept in their own refs, which touch no branch and start no
 * workflow.
 */
const FILE = 'data.json';

async function load({ octokit, owner, repo }, name) {
  try {
    const { data: ref } = await octokit.rest.git.getRef({ owner, repo, ref: `claudecoder/${name}` });
    const { data: commit } = await octokit.rest.git.getCommit({ owner, repo, commit_sha: ref.object.sha });
    const { data: tree } = await octokit.rest.git.getTree({ owner, repo, tree_sha: commit.tree.sha });
    const entry = tree.tree.find(e => e.path === FILE);
    const sha = ref.object.sha;
    if (!entry) return { exists: true, sha, data: {} };
    const { data: blob } = await octokit.rest.git.getBlob({ owner, repo, file_sha: entry.sha });
    try {
      return { exists: true, sha, data: JSON.parse(Buffer.from(blob.content, 'base64').toString('utf8')) };
    } catch {
      return { exists: true, sha, corrupt: true, data: {} };
    }
  } catch (error) {
    if (error.status === 404) return { exists: false, data: {} };
    throw error;
  }
}

async function save({ octokit, owner, repo }, name, record) {
  const { data: tree } = await octokit.rest.git.createTree({
    owner, repo, tree: [{ path: FILE, mode: '100644', type: 'blob', content: `${JSON.stringify(record.data, null, 2)}\n` }]
  });
  const { data: commit } = await octokit.rest.git.createCommit({ owner, repo, message: `Update ${name} record`, tree: tree.sha, parents: record.sha ? [record.sha] : [] });
  if (record.exists) {
    await octokit.rest.git.updateRef({ owner, repo, ref: `claudecoder/${name}`, sha: commit.sha, force: false });
  } else {
    await octokit.rest.git.createRef({ owner, repo, ref: `refs/claudecoder/${name}`, sha: commit.sha });
  }
}

module.exports = { load, save };
