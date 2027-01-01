jest.mock('@actions/core');
jest.mock('@actions/github');
jest.mock('../ai-provider');

const core = require('@actions/core');
const github = require('@actions/github');
const { AIProviderFactory } = require('../ai-provider');
const { main } = require('../index');

describe('main', () => {
  let octokit;
  let inputs;
  let pullRequest;
  let permission;
  let ask;

  // Answers with a file block using the run's random id
  const answer = async prompt => {
    const id = prompt.match(/<<<FILE (\w+) /)[1];
    return `Updated it, @someone.\n<<<FILE ${id} a.js>>>\nnew\n<<<END_FILE ${id}>>>\nEND_OF_SUGGESTIONS`;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    inputs = { 'github-token': 'token', 'openrouter-api-key': 'k', models: 'a/one,a/two', 'trigger-phrase': '/claudecoder' };
    core.getInput.mockImplementation(name => inputs[name] || '');
    github.context = {
      repo: { owner: 'o', repo: 'r' },
      payload: { pull_request: { number: 1 }, sender: { login: 'dev', type: 'User' }, repository: { private: true } }
    };
    pullRequest = {
      title: 'T',
      body: 'do it',
      labels: [{ name: 'claudecoder' }],
      head: { ref: 'f', sha: 'head', repo: { full_name: 'o/r' } },
      base: { ref: 'main', repo: { default_branch: 'main' } }
    };
    permission = 'write';
    octokit = {
      paginate: jest.fn(async fn => (await fn()).data),
      rest: {
        pulls: {
          get: jest.fn(async () => ({ data: pullRequest })),
          listFiles: jest.fn(async () => ({ data: [] }))
        },
        repos: { getCollaboratorPermissionLevel: jest.fn(async () => ({ data: { permission } })) },
        git: {
          getCommit: jest.fn(async () => ({ data: { tree: { sha: 'tree' } } })),
          getTree: jest.fn(async () => ({ data: { tree: [{ path: 'a.js', sha: 'b', mode: '100755', type: 'blob', size: 3 }] } })),
          getBlob: jest.fn(async () => ({ data: { content: Buffer.from('if (x) {\n  y();\n}\n').toString('base64') } })),
          createTree: jest.fn(async () => ({ data: { sha: 'newtree' } })),
          createCommit: jest.fn(async () => ({ data: { sha: 'newcommit' } })),
          updateRef: jest.fn()
        },
        issues: {
          listComments: jest.fn(async () => ({ data: [] })),
          createComment: jest.fn(),
          updateComment: jest.fn()
        }
      }
    };
    github.getOctokit.mockReturnValue(octokit);
    ask = jest.fn(answer);
    AIProviderFactory.createProvider.mockReturnValue({ getCompleteResponse: ask, usage: { input: 5, output: 2 } });
  });

  const comment = () => octokit.rest.issues.createComment.mock.calls[0][0].body;

  it('makes one non-forced commit from the PR head and reports it', async () => {
    await main();
    expect(ask.mock.calls[0][0]).toContain('if (x) {\n  y();\n}');
    expect(octokit.rest.git.getCommit).toHaveBeenCalledWith(expect.objectContaining({ commit_sha: 'head' }));
    expect(octokit.rest.git.createTree.mock.calls[0][0].tree).toEqual([
      { path: 'a.js', mode: '100755', type: 'blob', content: 'new\n' }
    ]);
    expect(octokit.rest.git.updateRef).toHaveBeenCalledWith(expect.objectContaining({ ref: 'heads/f', force: false }));
    expect(comment()).toContain('newcommit');
    expect(comment()).not.toContain('@someone');
  });

  it.each([
    ['a sender without write access', () => { permission = 'read'; }],
    ['a bot', () => { github.context.payload.sender = { login: 'x[bot]', type: 'Bot' }; }],
    ['a fork', () => { pullRequest.head.repo.full_name = 'stranger/r'; }],
    ['a deleted fork', () => { pullRequest.head.repo = null; }],
    ['a PR from the default branch', () => { pullRequest.head.ref = 'main'; }],
    ['a missing label', () => { pullRequest.labels = []; }],
    ['a comment without the trigger phrase', () => { github.context.payload.comment = { body: 'nice' }; }]
  ])('does nothing for %s', async (_, arrange) => {
    arrange();
    await main();
    expect(ask).not.toHaveBeenCalled();
    expect(octokit.rest.issues.createComment).not.toHaveBeenCalled();
    expect(octokit.rest.git.updateRef).not.toHaveBeenCalled();
  });

  it('gives a review comment its location', async () => {
    github.context.payload.comment = { body: '/claudecoder fix this', path: 'a.js', line: 2, diff_hunk: '@@ hunk' };
    await main();
    expect(ask.mock.calls[0][0]).toContain('The comment is on a.js, line 2:\n@@ hunk');
  });

  it('commits nothing in a dry run', async () => {
    inputs['dry-run'] = 'true';
    await main();
    expect(octokit.rest.git.createCommit).not.toHaveBeenCalled();
    expect(comment()).toContain('Nothing was committed');
  });

  it('falls back to the next model', async () => {
    ask.mockRejectedValueOnce(new Error('rate limited'));
    await main();
    expect(comment()).toContain('a/two');
    expect(comment()).toContain('rate limited');
  });

  it('reports failure on the PR when every model fails', async () => {
    ask.mockRejectedValue(new Error('down'));
    await main();
    expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining('All models failed'));
    expect(comment()).toContain('could not complete');
  });

  it('skips free models on private repositories unless allowed', async () => {
    inputs.models = 'z-ai/glm-5.3:free';
    await main();
    expect(ask).not.toHaveBeenCalled();
    inputs['allow-data-collection'] = 'true';
    await main();
    expect(ask).toHaveBeenCalled();
  });

  it('updates its earlier comment', async () => {
    octokit.rest.issues.listComments.mockResolvedValue({ data: [{ id: 7, user: { type: 'Bot' }, body: '<!-- claudecoder -->\nold' }] });
    await main();
    expect(octokit.rest.issues.updateComment).toHaveBeenCalledWith(expect.objectContaining({ comment_id: 7 }));
  });

  it('rejects an invalid number', async () => {
    inputs['max-tokens'] = 'lots';
    await main();
    expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining('max-tokens'));
  });
});
