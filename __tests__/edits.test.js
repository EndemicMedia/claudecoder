const { parseChanges, scan } = require('../changes');
const { diffLines, postReview } = require('../review');
const { parseSteps } = require('../staged');
const { orderByRecord, taskKind } = require('../stats');
const { openLedger } = require('../spend');

const repo = files => ({
  entries: new Map(Object.keys(files).map(p => [p, { path: p }])),
  files: new Map(Object.entries(files))
});
const edit = (path, find, replace) => `<<<EDIT x ${path}>>>\n${find}\n<<<WITH x>>>\n${replace}\n<<<END_EDIT x>>>`;
const parse = (response, files) => parseChanges(response, 'x', repo(files), []).changes;

describe('patch edits', () => {
  const code = 'function a() {\n  return 1;\n}\nfunction b() {\n  return 2;\n}\n';

  it('replaces exact lines, several times in one file', () => {
    const response = `${edit('a.js', '  return 1;', '  return 10;')}\n${edit('a.js', '  return 2;', '  return 20;')}`;
    expect(parse(response, { 'a.js': code })).toEqual([{ path: 'a.js', content: code.replace('1;', '10;').replace('2;', '20;') }]);
  });

  it('keeps line endings and a missing final newline', () => {
    expect(parse(edit('w.txt', 'b', 'B'), { 'w.txt': 'a\r\nb' })).toEqual([{ path: 'w.txt', content: 'a\r\nB' }]);
  });

  it.each([
    ['are missing', 'nowhere', 'not found'],
    ['match only part of a line', 'return', 'not found'],
    ['occur twice', '}', 'more than once']
  ])('refuses when the lines %s', (_, find, message) => {
    expect(() => parse(edit('a.js', find, 'x'), { 'a.js': code })).toThrow(message);
  });

  it('refuses to edit files that were not shown, and unfinished edits', () => {
    expect(() => parse(edit('new.js', 'a', 'b'), {})).toThrow('no file to edit');
    expect(scan('<<<EDIT x a.js>>>\nfoo', 'x').unterminated).toBe('a.js');
  });
});

describe('review and subjects', () => {
  const post = async (comments, createReview = jest.fn()) => {
    await postReview({
      octokit: { rest: { pulls: { createReview } } },
      changedFiles: [{ filename: 'a.js', patch: '@@ -1 +1,2 @@\n+x\n+y\n@@ -90 +90,2 @@\n+p\n+q' }],
      comments, clean: t => t
    });
    return createReview;
  };
  const at = (start, line) => ({ path: 'a.js', start, line, body: '/claudecoder delete it' });

  it('marks inline comments so that they cannot trigger a run', async () => {
    const createReview = await post([at(1, 2), at(2, 91)]);
    expect(createReview.mock.calls[0][0].comments).toHaveLength(1);
    expect(createReview.mock.calls[0][0].comments[0].body.startsWith('<!-- claudecoder')).toBe(true);
  });

  it('cannot be tricked into a skip marker or a mention', () => {
    const { subject } = parseChanges('<<<COMMIT x>>> a [skip [skip ci]ci] @@bob', 'x', repo({}), []);
    expect(subject).not.toMatch(/skip ci|@/);
  });

  it('drops a file named after the example in the instructions', () => {
    const block = path => `<<<FILE x ${path}>>>\nplaceholder\n<<<END_FILE x>>>`;
    expect(parse(`${block('path/to/file')}\n${block('FILE_PATH')}\n${block('real.js')}`, {}).map(c => c.path)).toEqual(['real.js']);
  });

  it('reads the commit subject when the model drops a bracket', () => {
    const { subject, explanation } = parseChanges('<<<COMMIT x>> test: add a case', 'x', repo({}), []);
    expect([subject, explanation]).toEqual(['test: add a case', '']);
  });

  it('protects the ignore file', () => {
    expect(() => parse('<<<DELETE x .claudecoderignore>>>', { '.claudecoderignore': 'a' })).toThrow('protected');
  });
});

describe('helpers', () => {
  it('places a comment whose path the model got slightly wrong', async () => {
    const createReview = jest.fn();
    await postReview({
      octokit: { rest: { pulls: { createReview } } },
      changedFiles: [{ filename: 'src/a.js', patch: '@@ -0,0 +1,2 @@\n+x\n+y' }],
      comments: [{ path: 'path/to/a.js', start: 2, line: 2, body: 'b' }],
      clean: t => t
    });
    expect(createReview.mock.calls[0][0].comments[0].path).toBe('src/a.js');
  });

  it('knows which new lines a diff shows', () => {
    expect([...diffLines('@@ -1,3 +5,3 @@\n a\n-b\n+c\n d').keys()]).toEqual([5, 6, 7]);
  });

  it('limits and reads the list of steps', () => {
    const steps = Array.from({ length: 8 }, (_, i) => ({ title: `${i}`, instructions: 'do' }));
    expect(parseSteps(`Sure: ${JSON.stringify({ steps })}`)).toHaveLength(5);
    expect(parseSteps('no json')).toEqual([]);
  });

  it('judges a model on the kind of task once there are enough results', () => {
    const models = ['a', 'b'].map(name => ({ provider: 'p', name }));
    const stats = { models: {
      'p/a': { passed: 9, failed: 1 }, 'p/b': { passed: 1, failed: 9 },
      'p/a|change:api': { passed: 0, failed: 5 }, 'p/b|change:api': { passed: 5, failed: 0 }
    } };
    expect(taskKind('change', [{ filename: 'api/x.js' }, { filename: 'api/y/z.js' }])).toBe('change:api');
    expect(orderByRecord(models, stats, 'change:api')[0].name).toBe('b');
    expect(orderByRecord(models, stats, 'change:web')[0].name).toBe('a');
  });

  it('tracks a monthly limit', async () => {
    const missing = async () => { throw Object.assign(new Error(), { status: 404 }); };
    const git = {
      getRef: jest.fn(missing),
      createTree: jest.fn(async () => ({ data: { sha: 't' } })),
      createCommit: jest.fn(async () => ({ data: { sha: 'c' } })),
      createRef: jest.fn()
    };
    const ledger = await openLedger({ octokit: { rest: { git } } }, { number: 3, monthly: 5, now: new Date('2027-01-15') });
    expect(ledger.remaining).toBe(5);
    await expect(ledger.record(0.25)).resolves.toEqual({ month: 0.25, pr: 0.25 });
    expect(JSON.parse(git.createTree.mock.calls.at(-1)[0].tree[0].content)).toEqual({ months: { '2027-01': 0.25 }, prs: { 3: 0.25 } });
  });
});
