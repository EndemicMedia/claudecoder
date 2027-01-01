const ignore = require('ignore');

const CONFIG_PATH = '.github/claudecoder.json';

// Security settings are left to the workflow file on purpose
const KEYS = ['models', 'strategy', 'mode', 'context', 'exclude', 'max-cost-usd', 'repair-attempts',
  'tests-first', 'learn', 'review-model', 'effort', 'routing'];

function pick(source, where) {
  const result = {};
  for (const [key, value] of Object.entries(source)) {
    if (key === 'paths' && where === CONFIG_PATH) continue;
    if (key === 'match' && where !== CONFIG_PATH) continue;
    if (!KEYS.includes(key)) throw new Error(`${where}: '${key}' cannot be set here. Allowed: ${KEYS.join(', ')}.`);
    result[key] = Array.isArray(value) ? value.join(',') : String(value);
  }
  return result;
}

/**
 * Reads the repository's settings from the base branch, so that a pull request
 * cannot change the rules it is processed by. A `paths` rule applies when every
 * changed file matches it; the first such rule wins.
 */
async function readConfig({ octokit, owner, repo, ref, changedFiles }) {
  let file;
  try {
    ({ data: file } = await octokit.rest.repos.getContent({ owner, repo, path: CONFIG_PATH, ref }));
  } catch (error) {
    if (error.status === 404) return {};
    throw error;
  }
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'));
  } catch (error) {
    throw new Error(`${CONFIG_PATH} is not valid JSON: ${error.message}`);
  }
  const rule = changedFiles.length && (parsed.paths || []).find(r => {
    const matcher = ignore().add(r.match);
    return changedFiles.every(name => matcher.ignores(name));
  });
  const top = pick(parsed, CONFIG_PATH);
  const matched = rule ? pick(rule, 'a paths rule') : {};
  // Exclusions add up: a narrower setting must never send more
  const exclude = [top.exclude, matched.exclude].filter(Boolean).join(',');
  return { ...top, ...matched, ...(exclude && { exclude }) };
}

/** Extra paths never sent to the model, from .claudecoderignore on the base branch. */
async function readIgnore({ octokit, owner, repo, ref }) {
  try {
    const { data } = await octokit.rest.repos.getContent({ owner, repo, path: '.claudecoderignore', ref });
    return Buffer.from(data.content, 'base64').toString('utf8')
      .split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  } catch (error) {
    if (error.status === 404) return [];
    throw error;
  }
}

module.exports = { readConfig, readIgnore };
