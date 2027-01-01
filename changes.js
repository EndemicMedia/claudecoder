const { isSecretPath, containsSecret } = require('./secrets');

// The per-run id means file content cannot close or open a block by accident
const markers = id => ({
  open: new RegExp(`^<<<FILE ${id} (.+?)>>>\\r?$`),
  close: `<<<END_FILE ${id}>>>`,
  remove: new RegExp(`^<<<DELETE ${id} (.+?)>>>\\r?$`)
});

const instructions = id => `To create or replace a file, write the whole new file between these two marker lines:
<<<FILE ${id} path/to/file>>>
(complete file content)
<<<END_FILE ${id}>>>
To delete a file, write this line (rename = delete plus create):
<<<DELETE ${id} path/to/file>>>`;

/** Splits a response into file changes and the prose around them. */
function scan(response, id) {
  const { open, close, remove } = markers(id);
  const changes = new Map();
  const prose = [];
  let current = null;
  let offset = 0;
  let completeLength = 0;

  for (const line of response.split('\n')) {
    offset += line.length + 1;
    if (current) {
      if (line.trimEnd() === close) {
        changes.set(current.path, current.lines.map(l => `${l}\n`).join(''));
        current = null;
        completeLength = offset;
      } else {
        current.lines.push(line);
      }
    } else if (open.test(line)) {
      current = { path: line.match(open)[1].trim(), lines: [] };
    } else if (remove.test(line)) {
      changes.set(line.match(remove)[1].trim(), null);
      completeLength = offset;
    } else {
      prose.push(line);
    }
  }
  return { changes, prose: prose.join('\n'), unterminated: current?.path, completeLength };
}

function pathProblem(path) {
  const parts = path.split('/');
  if (path.startsWith('/') || path.includes('\\') || parts.some(p => p === '' || p === '.' || p === '..')) {
    return 'not a relative repository path';
  }
  if (parts[0].toLowerCase() === '.github' || parts.some(p => p.toLowerCase() === '.git')) {
    return 'workflow and git files are protected';
  }
  if (isSecretPath(path)) return 'secret files are protected';
  return null;
}

/**
 * Validates a response against the repository. Throws on anything unsafe, so
 * that either every change is committed or none is.
 */
function parseChanges(response, id, repository, knownSecrets) {
  const { changes, prose, unterminated } = scan(response, id);
  if (unterminated) throw new Error(`The response stopped inside ${unterminated}; nothing was changed.`);

  const result = [];
  for (const [path, raw] of changes) {
    const exists = repository.entries.has(path);
    const original = repository.files.get(path);
    let problem = pathProblem(path);
    if (!problem && exists && original === undefined) problem = 'the file exists but was not shown to the model';
    if (!problem && !exists && [...repository.entries.keys()].some(p => p.startsWith(`${path}/`))) problem = 'it is a directory';

    const parents = path.split('/').slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join('/'));
    if (!problem && parents.some(p => repository.entries.has(p))) problem = 'a parent of the path is a file';

    let content = raw;
    if (content !== null && original !== undefined) {
      // Keep the file's line endings and final newline
      if (original.includes('\r\n')) content = content.replace(/\r?\n/g, '\r\n');
      if (!original.endsWith('\n')) content = content.replace(/\r?\n$/, '');
    }
    if (!problem && content !== null && containsSecret(content, knownSecrets)) problem = 'the content looks like it contains a secret';
    if (problem) throw new Error(`Refusing to change ${path}: ${problem}.`);

    if (content === null ? exists : content !== original) result.push({ path, content });
  }
  return { changes: result, explanation: prose.replace('END_OF_SUGGESTIONS', '').trim() };
}

// Files the model asks to see, in focused context mode
const requestedFiles = (response, id) =>
  [...response.matchAll(new RegExp(`^<<<NEED ${id} (.+?)>>>\\r?$`, 'gm'))].map(m => m[1].trim());

const needInstructions = id => `If you need to read files that are listed but not shown, reply with only these lines, one per file, and nothing else:
<<<NEED ${id} path/to/file>>>`;

module.exports = { scan, parseChanges, instructions, requestedFiles, needInstructions };
