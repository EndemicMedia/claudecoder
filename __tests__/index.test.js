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
        users: { getAuthenticated: jest.fn(async () => { throw new Error('GITHUB_TOKEN'); }) },
        pulls: {
          list: jest.fn(async () => ({ data: [] })),
          get: jest.fn(async () => ({ data: pullRequest })),
          listFiles: jest.fn(async () => ({ data: [] })),
          create: jest.fn(async () => ({ data: { number: 5 } }))
        },
        repos: {
          getCollaboratorPermissionLevel: jest.fn(async () => ({ data: { permission } })),
          getContent: jest.fn(async () => { throw Object.assign(new Error('none'), { status: 404 }); }),
          get: jest.fn(async () => ({ data: { default_branch: 'main' } }))
        },
        git: {
          getCommit: jest.fn(async () => ({ data: { tree: { sha: 'tree' } } })),
          getTree: jest.fn(async () => ({ data: { tree: [{ path: 'a.js', sha: 'b', mode: '100755', type: 'blob', size: 3 }] } })),
          getBlob: jest.fn(async () => ({ data: { content: Buffer.from('if (x) {\n  y();\n}\n').toString('base64') } })),
          createTree: jest.fn(async () => ({ data: { sha: 'newtree' } })),
          createCommit: jest.fn(async () => ({ data: { sha: 'newcommit' } })),
          updateRef: jest.fn(),
          createRef: jest.fn(),
          getRef: jest.fn(async () => ({ data: { object: { sha: 'mainsha' } } }))
        },
        actions: {
          listWorkflowRunsForRepo: jest.fn(async () => ({ data: { workflow_runs: [{ id: 9, name: 'CI', conclusion: 'failure', workflow_id: 2, head_repository: { full_name: 'o/r' } }] } })),
          listJobsForWorkflowRun: jest.fn(async () => ({ data: [{ id: 3, name: 'test', conclusion: 'failure' }] })),
          getWorkflowRun: jest.fn(async () => ({ data: { workflow_id: 1 } })),
          downloadJobLogsForWorkflowRun: jest.fn(async () => ({ data: 'TypeError: boom' }))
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
    AIProviderFactory.createProvider.mockReturnValue({ getCompleteResponse: ask });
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
    expect(comment()).toContain('All models failed');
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
    octokit.rest.issues.listComments.mockResolvedValue({ data: [{ id: 7, user: { type: 'Bot', login: 'github-actions[bot]' }, body: '<!-- claudecoder -->\nold' }] });
    await main();
    expect(octokit.rest.issues.updateComment).toHaveBeenCalledWith(expect.objectContaining({ comment_id: 7 }));
  });

  it('rejects an invalid number', async () => {
    inputs['max-tokens'] = 'lots';
    await main();
    expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining('max-tokens'));
  });

  const say = body => { github.context.payload.comment = { body }; };
  const allComments = () => octokit.rest.issues.createComment.mock.calls.map(c => c[0].body).join('\n');
  const config = value => octokit.rest.repos.getContent.mockResolvedValue({
    data: { content: Buffer.from(JSON.stringify(value)).toString('base64') }
  });

  it('reviews without changing anything', async () => {
    say('/claudecoder review');
    ask.mockResolvedValue('1. Bug in a.js line 2\nEND_OF_SUGGESTIONS');
    await main();
    expect(ask.mock.calls[0][0]).toContain('Review the pull request');
    expect(comment()).toContain('Bug in a.js');
    expect(octokit.rest.git.createTree).not.toHaveBeenCalled();
  });

  it('posts a plan, then builds only an unchanged, bot-written one', async () => {
    say('/claudecoder plan');
    ask.mockResolvedValue('1. change a.js');
    await main();
    const plan = octokit.rest.issues.createComment.mock.calls[0][0].body;
    expect(plan).toMatch(/^<!-- claudecoder-plan head -->\n1\. change a\.js/);

    say('/claudecoder approve');
    const post = (type, body) => octokit.rest.issues.listComments.mockResolvedValue({ data: [{ user: { type, login: type === 'Bot' ? 'github-actions[bot]' : 'someone' }, body }] });
    for (const [type, body] of [['User', plan], ['Bot', plan.replace(' head ', ' older ')]]) {
      post(type, body);
      ask.mockClear();
      await main();
      expect(ask).not.toHaveBeenCalled();
    }
    post('Bot', plan);
    ask.mockImplementation(answer);
    await main();
    expect(ask.mock.calls[0][0]).toContain('Carry out this approved plan:\n1. change a.js');
    expect(octokit.rest.git.updateRef).toHaveBeenCalled();
  });

  it('gives fix-ci the failing logs', async () => {
    say('/claudecoder fix-ci keep it small');
    await main();
    expect(ask.mock.calls[0][0]).toContain('TypeError: boom');
    expect(ask.mock.calls[0][0]).toContain('Also: keep it small');
  });

  it.each([
    ['its own plan', '<!-- claudecoder-plan head -->\nTo build this, comment: /claudecoder approve'],
    ['a trigger that is not at the start', 'please /claudecoder fix']
  ])('does not run on %s', async (_, body) => {
    say(body);
    await main();
    expect(ask).not.toHaveBeenCalled();
  });

  it('recognises its comments when using a personal token', async () => {
    octokit.rest.users.getAuthenticated.mockResolvedValue({ data: { login: 'dev' } });
    octokit.rest.issues.listComments.mockResolvedValue({ data: [{ id: 8, user: { type: 'User', login: 'dev' }, body: '<!-- claudecoder -->\nold' }] });
    await main();
    expect(octokit.rest.issues.updateComment).toHaveBeenCalledWith(expect.objectContaining({ comment_id: 8 }));
  });

  it('removes the task branch when the pull request cannot be opened', async () => {
    inputs.task = 'Update the docs';
    inputs['allow-data-collection'] = 'true';
    github.context.eventName = 'schedule';
    github.context.payload = {};
    octokit.rest.git.deleteRef = jest.fn();
    octokit.rest.pulls.create.mockRejectedValue(new Error('403'));
    await main();
    expect(octokit.rest.git.deleteRef).toHaveBeenCalled();
  });

  it('opens a pull request for a scheduled task', async () => {
    inputs.task = 'Update the docs';
    github.context.eventName = 'schedule';
    github.context.payload = {};
    inputs['allow-data-collection'] = 'true';
    await main();
    expect(octokit.rest.git.createRef.mock.calls[0][0].ref).toMatch(/^refs\/heads\/claudecoder\/task-/);
    expect(octokit.rest.git.updateRef).not.toHaveBeenCalled();
    expect(octokit.rest.pulls.create).toHaveBeenCalledWith(expect.objectContaining({ base: 'main' }));
  });

  it('reads the config file from the base branch and applies matching path rules', async () => {
    pullRequest.base.sha = 'stale';
    octokit.rest.pulls.listFiles.mockResolvedValue({ data: [{ filename: 'docs/x.md' }] });
    config({ models: 'b/general', paths: [{ match: 'docs/**', models: ['b/docs'] }] });
    await main();
    expect(octokit.rest.repos.getContent).toHaveBeenCalledWith(expect.objectContaining({ ref: 'main' }));
    expect(AIProviderFactory.createProvider.mock.calls[0][2].model).toBe('b/docs');
  });

  it('refuses security settings in the config file', async () => {
    config({ 'allow-data-collection': true });
    await main();
    expect(ask).not.toHaveBeenCalled();
    expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining('cannot be set here'));
  });

  it('plans, works, reviews and commits in ultra mode', async () => {
    inputs.mode = 'ultra';
    inputs.models = 'lead/x,other/y';
    ask.mockImplementation(async prompt => {
      if (prompt.includes('Split the request')) {
        return '{"tasks":[{"title":"one","instructions":"TASK-ONE"},{"title":"two","instructions":"TASK-TWO"}]}';
      }
      if (prompt.includes('Look for bugs')) return 'APPROVE';
      const id = prompt.match(/<<<FILE (\w+) /)[1];
      const name = prompt.includes('TASK-ONE') ? 'one.js' : 'two.js';
      return `<<<FILE ${id} ${name}>>>\nx\n<<<END_FILE ${id}>>>\nEND_OF_SUGGESTIONS`;
    });
    await main();
    expect(octokit.rest.git.createTree.mock.calls[0][0].tree.map(e => e.path)).toEqual(['one.js', 'two.js']);
    expect(allComments()).toContain('(review)');
    expect(allComments()).toContain('The reviewer approved');
  });
});
