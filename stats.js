const { load, save } = require('./store');

// Records before a model counts on its own in a kind of task
const ENOUGH = 3;

const key = model => `${model.provider}/${model.name}`;

// The kind of task: the command and the top folder it touches
function taskKind(command, changedFiles) {
  const folders = new Set(changedFiles.map(f => (f.filename.includes('/') ? f.filename.split('/')[0] : '.')));
  return `${command}:${folders.size === 1 ? [...folders][0] : '*'}`;
}

const loadStats = async github => {
  const record = await load(github, 'stats');
  return { exists: record.exists, sha: record.sha, models: record.data };
};

/**
 * Most often passing first, judged on this kind of task once there are enough
 * results for it. Unknown models count as even odds and keep their order.
 */
function orderByRecord(models, stats, kind) {
  const rate = m => {
    const specific = stats.models[`${key(m)}|${kind}`];
    const entry = specific && specific.passed + specific.failed >= ENOUGH ? specific : stats.models[key(m)];
    const { passed = 0, failed = 0 } = entry || {};
    return (passed + 1) / (passed + failed + 2);
  };
  return [...models].sort((a, b) => rate(b) - rate(a));
}

async function saveStats({ stats, candidates, kind, ...github }) {
  const tested = candidates.filter(c => c.passed !== undefined);
  if (!tested.length) return;
  for (const c of tested) {
    for (const name of [key(c.model), ...(kind ? [`${key(c.model)}|${kind}`] : [])]) {
      const entry = (stats.models[name] ||= { passed: 0, failed: 0 });
      entry[c.passed ? 'passed' : 'failed'] += 1;
    }
  }
  await save(github, 'stats', { exists: stats.exists, sha: stats.sha, data: stats.models });
}

module.exports = { loadStats, orderByRecord, saveStats, taskKind };
