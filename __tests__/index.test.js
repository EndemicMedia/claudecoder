jest.mock('@actions/core');
jest.mock('@actions/github');
jest.mock('../ai-provider');
jest.mock('../utils');

const core = require('@actions/core');
const github = require('@actions/github');
const { AIProviderFactory } = require('../ai-provider');
const { getRepositoryContent } = require('../utils');
const { main } = require('../index');

const CHANGE = 'git add a.js\n<<<EOF\nnew\nEOF>>>\nEND_OF_SUGGESTIONS';

describe('main', () => {
  let octokit;
  let inputs;
  let ask;

  beforeEach(() => {
    jest.clearAllMocks();
    inputs = { 'github-token': 't', 'openrouter-api-key': 'k', models: 'a/one,a/two' };
    core.getInput.mockImplementation(name => inputs[name] || '');
    github.context = { repo: { owner: 'o', repo: 'r' }, payload: { pull_request: { number: 1 } } };
    octokit = {
      rest: {
        pulls: {
          get: jest.fn().mockResolvedValue({
            data: { body: 'do it', labels: [{ name: 'claudecoder' }], head: { ref: 'f' }, base: { ref: 'main' } }
          })
        },
        repos: {
          getContent: jest.fn().mockResolvedValue({ data: { sha: 's' } }),
          createOrUpdateFileContents: jest.fn()
        },
        issues: { createComment: jest.fn() }
      }
    };
    github.getOctokit.mockReturnValue(octokit);
    getRepositoryContent.mockResolvedValue({ 'a.js': 'if (x) {\n  y();\n}' });
    ask = jest.fn().mockResolvedValue(CHANGE);
    AIProviderFactory.createProvider.mockReturnValue({ getCompleteResponse: ask });
  });

  const comment = () => octokit.rest.issues.createComment.mock.calls[0][0].body;

  it('commits changes and keeps indentation in the prompt', async () => {
    await main();
    expect(ask.mock.calls[0][0]).toContain('if (x) {\n  y();\n}');
    expect(octokit.rest.repos.createOrUpdateFileContents).toHaveBeenCalledTimes(1);
    expect(comment()).toContain('have been applied');
  });

  it('says so when nothing changed', async () => {
    ask.mockResolvedValue('No changes are necessary.');
    await main();
    expect(comment()).toContain('did not suggest any changes');
  });

  it('falls back to the next model', async () => {
    ask.mockRejectedValueOnce(new Error('rate limited'));
    await main();
    expect(AIProviderFactory.createProvider.mock.calls.map(c => c[2].model)).toEqual(['a/one', 'a/two']);
    expect(comment()).toContain('a/two');
  });

  it('fails the run when every model fails', async () => {
    ask.mockRejectedValue(new Error('down'));
    await main();
    expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining('All models failed'));
    expect(octokit.rest.issues.createComment).not.toHaveBeenCalled();
  });
});
