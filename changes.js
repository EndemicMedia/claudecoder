const { isSecretPath, containsSecret } = require('./secrets');

// The per-run id means file content cannot close or open a block by accident
const markers = id => ({
  open: new RegExp(`^<<<FILE ${id} (.+?)>>>\\r?$`),
  close: `<<<END_FILE ${id}>>>`,
  edit: new RegExp(`^<<<EDIT ${id} (.+?)>>>\\r?$`),
  middle: `<<<WITH ${id}>>>`,
  endEdit: `<<<END_EDIT ${id}>>>`,
  remove: new RegExp(`^<<<DELETE ${id} (.+?)>>>\\r?$`),
  // A one-line marker; models sometimes drop a bracket
  commit: new RegExp(`^<<<COMMIT ${id}>{1,3}(.*)$`)
});

// A model may copy the example literally; such a path names no file
const isPlaceholder = path => /^(path\/to\/|FILE_PATH$|<.*>$)/.test(path);

const instructions = id => `Replace FILE_PATH below with the real path of the file. To create or replace a file, write the whole new file between these two marker lines:
<<<FILE ${id} FILE_PATH>>>
(complete file content)
<<<END_FILE ${id}>>>
To change part of a large file, quote the exact lines to replace (they must occur only once) and their replacement:
<<<EDIT ${id} FILE_PATH>>>
(existing lines, copied exactly)
<<<WITH ${id}>>>
(new lines)
<<<END_EDIT ${id}>>>
To delete a file, write this line (rename = delete plus create):
<<<DELETE ${id} FILE_PATH>>>
If you change anything, also write one line with a commit subject of at most 72 characters:
<<<COMMIT ${id}>>> Fix the thing that was broken`;

const lines = list => list.map(l => `${l}\n`).join('');

/** Splits a response into file operations and the prose around them. */
function scan(response, id) {
  const m = markers(id);
  const changes = new Map();
  const prose = [];
  let subject;
  let current = null;
  let offset = 0;
  let completeLength = 0;

  for (const line of response.split('\n')) {
    offset += line.length + 1;
    const marker = line.trimEnd();
    if (current?.type === 'file') {
      if (marker === m.close) {
        changes.set(current.path, lines(current.body));
        current = null;
        completeLength = offset;
      } else {
        current.body.push(line);
      }
    } else if (current?.type === 'edit') {
      if (marker === m.middle && !current.replacement) {
        current.replacement = [];
      } else if (marker === m.endEdit && current.replacement) {
        const earlier = changes.get(current.path);
        const edit = { find: lines(current.body), replace: lines(current.replacement) };
        changes.set(current.path, { base: earlier?.edits ? earlier.base : earlier, edits: [...(earlier?.edits || []), edit] });
        current = null;
        completeLength = offset;
      } else {
        (current.replacement || current.body).push(line);
      }
    } else if (m.open.test(line)) {
      current = { type: 'file', path: line.match(m.open)[1].trim(), body: [] };
    } else if (m.edit.test(line)) {
      current = { type: 'edit', path: line.match(m.edit)[1].trim(), body: [] };
    } else if (m.remove.test(line)) {
      changes.set(line.match(m.remove)[1].trim(), null);
      completeLength = offset;
    } else if (m.commit.test(line)) {
      subject = line.match(m.commit)[1].trim();
    } else {
      prose.push(line);
    }
  }
  return { changes, subject, prose: prose.join('\n'), unterminated: current?.path, completeLength };
}

// A subject is shown in history and notifications, so it is kept plain
const cleanSubject = text => {
  let subject = (text || '').replace(/[\u0000-\u001f]/g, ' ').replace(/@+(?=\w)/g, '');
  // Removing one skip marker can join the halves of another
  let before;
  do {
    before = subject;
    subject = subject.replace(/\[(skip ci|ci skip|no ci|skip actions|actions skip)\]/gi, '');
  } while (subject !== before);
  return subject.replace(/skip-checks:/gi, '').trim().slice(0, 72);
};

function applyEdits(original, edits, path) {
  let content = original.replace(/\r\n/g, '\n');
  const addedNewline = !content.endsWith('\n');
  if (addedNewline) content += '\n';
  for (const { find, replace } of edits) {
    // Only whole lines match
    const haystack = `\n${content}`;
    const needle = `\n${find}`;
    const at = haystack.indexOf(needle);
    if (!find.trim() || at < 0) throw new Error(`Refusing to change ${path}: the lines to replace were not found.`);
    if (haystack.indexOf(needle, at + 1) >= 0) throw new Error(`Refusing to change ${path}: the lines to replace occur more than once.`);
    content = content.slice(0, at) + replace + content.slice(at + find.length);
  }
  return addedNewline ? content.replace(/\n$/, '') : content;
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
  if (path.toLowerCase() === '.claudecoderignore') return 'the ignore file is protected';
  return null;
}

/**
 * Validates a response against the repository. Throws on anything unsafe, so
 * that either every change is committed or none is.
 */
function parseChanges(response, id, repository, knownSecrets) {
  const { changes, subject, prose, unterminated } = scan(response, id);
  if (unterminated) throw new Error(`The response stopped inside ${unterminated}; nothing was changed.`);

  const result = [];
  for (const [path, raw] of changes) {
    if (isPlaceholder(path) && !repository.entries.has(path)) continue;
    const exists = repository.entries.has(path);
    const original = repository.files.get(path);
    let problem = pathProblem(path);
    if (!problem && exists && original === undefined) problem = 'the file exists but was not shown to the model';
    if (!problem && !exists && [...repository.entries.keys()].some(p => p.startsWith(`${path}/`))) problem = 'it is a directory';

    const parents = path.split('/').slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join('/'));
    if (!problem && parents.some(p => repository.entries.has(p))) problem = 'a parent of the path is a file';
    if (problem) throw new Error(`Refusing to change ${path}: ${problem}.`);

    let content = raw;
    if (raw?.edits) {
      const base = raw.base ?? original;
      if (base === undefined) throw new Error(`Refusing to change ${path}: there is no file to edit.`);
      content = applyEdits(base, raw.edits, path);
    }
    if (content !== null && original !== undefined) {
      // Keep the file's line endings and final newline
      if (original.includes('\r\n')) content = content.replace(/\r?\n/g, '\r\n');
      if (!original.endsWith('\n')) content = content.replace(/\r?\n$/, '');
    }
    if (content !== null && containsSecret(content, knownSecrets)) {
      throw new Error(`Refusing to change ${path}: the content looks like it contains a secret.`);
    }

    if (content === null ? exists : content !== original) result.push({ path, content });
  }
  return { changes: result, subject: cleanSubject(subject), explanation: prose.replace('END_OF_SUGGESTIONS', '').trim() };
}

// Lines by which the model asks for more: files to read, or text to search for
const requests = (kind, response, id) =>
  [...response.matchAll(new RegExp(`^<<<${kind} ${id} (.+?)>>>\\r?$`, 'gm'))].map(m => m[1].trim());
const requestedFiles = (response, id) => requests('NEED', response, id);
const requestedSearches = (response, id) => requests('GREP', response, id);
const hasChanges = (response, id) => new RegExp(`^<<<(FILE|EDIT|DELETE) ${id} `, 'm').test(response);

const needInstructions = (id, canSearch) => `If you need to read files that are listed but not shown, reply with only these lines, one per file, and nothing else:
<<<NEED ${id} FILE_PATH>>>${canSearch ? `
To find where something is used, search all files for a literal string in the same way:
<<<GREP ${id} text to find>>>` : ''}`;

module.exports = { scan, parseChanges, instructions, needInstructions, requestedFiles, requestedSearches, hasChanges, cleanSubject };
