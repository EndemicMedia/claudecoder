jest.mock('@actions/core');
jest.mock('axios');
jest.mock('@anthropic-ai/sdk');
jest.mock('@anthropic-ai/bedrock-sdk');

const axios = require('axios');
const Anthropic = require('@anthropic-ai/sdk');
const { AnthropicBedrock } = require('@anthropic-ai/bedrock-sdk');
const { AIProviderFactory } = require('../ai-provider');
const { ModelSelector } = require('../model-selector');
const { BaseClient } = require('../base-client');

describe('ModelSelector', () => {
  const route = name => new ModelSelector(name).getAllModels()[0];

  it.each([
    ['claude-opus-5-6', 'anthropic', 'claude-opus-5-6'],
    ['global.anthropic.claude-opus-5-6', 'aws', 'global.anthropic.claude-opus-5-6'],
    ['z-ai/glm-5.3:free', 'openrouter', 'z-ai/glm-5.3:free'],
    ['anthropic/claude-sonnet-5.6', 'openrouter', 'anthropic/claude-sonnet-5.6'],
    ['opencode/glm-5.3', 'opencode', 'glm-5.3'],
    ['opencode-go/kimi-k3', 'opencode-go', 'kimi-k3'],
    ['synthetic/hf:zai-org/GLM-5.3', 'synthetic', 'hf:zai-org/GLM-5.3'],
    ['syn:large:text', 'synthetic', 'syn:large:text']
  ])('routes %s to %s', (input, provider, name) => {
    expect(route(input)).toMatchObject({ provider, name });
  });

  it.each([
    [{ openrouterApiKey: 'k' }, 'openrouter'],
    [{ anthropicApiKey: 'k' }, 'anthropic'],
    [{ opencodeApiKey: 'k' }, 'opencode-go'],
    [{ syntheticApiKey: 'k' }, 'synthetic'],
    [{ awsAccessKeyId: 'k' }, 'aws']
  ])('picks a default model from the credentials %p', (credentials, provider) => {
    expect(new ModelSelector('', 'auto', credentials).getAllModels()[0].provider).toBe(provider);
  });
});

describe('OpenAI-compatible providers', () => {
  const credentials = { opencodeApiKey: 'oc', syntheticApiKey: 'sy', openrouterApiKey: 'or' };
  const reply = (content, finish_reason = 'stop') => ({ data: { choices: [{ finish_reason, message: { content } }] } });

  beforeEach(() => axios.mockReset());

  it.each([
    ['openrouter', 'https://openrouter.ai/api/v1/chat/completions'],
    ['opencode', 'https://opencode.ai/inference/openai/v1/chat/completions'],
    ['opencode-go', 'https://opencode.ai/inference/go/openai/v1/chat/completions'],
    ['synthetic', 'https://api.synthetic.new/openai/v1/chat/completions']
  ])('calls %s with an honest user agent', async (provider, url) => {
    axios.mockResolvedValue(reply('ok'));
    const client = AIProviderFactory.createProvider(provider, credentials, { model: 'm' });
    await client.getCompleteResponse('p', 1);

    const request = axios.mock.calls[0][0];
    expect(request.url).toBe(url);
    expect(request.headers['User-Agent']).toMatch(/^claudecoder\//);
    expect('x-opencode-session' in request.headers).toBe(provider.startsWith('opencode'));
  });

  it('does not retry an authentication error', async () => {
    axios.mockRejectedValue({ response: { status: 401, data: { error: { message: 'bad key' } } } });
    const client = AIProviderFactory.createProvider('synthetic', credentials, { model: 'm' });
    await expect(client.getCompleteResponse('p', 3)).rejects.toThrow('bad key');
    expect(axios).toHaveBeenCalledTimes(1);
  });

  it('requires the matching key', () => {
    expect(() => AIProviderFactory.createProvider('opencode-go', {}, {})).toThrow('opencode-api-key');
  });
});

describe('continuation', () => {
  const client = (...replies) => {
    const c = new BaseClient();
    c.label = 'test';
    c.invoke = jest.fn();
    replies.forEach(r => c.invoke.mockResolvedValueOnce(r));
    return c;
  };

  it('accepts a complete answer without the end marker', async () => {
    const c = client({ text: 'No changes are necessary.', truncated: false });
    await expect(c.getCompleteResponse('p', 5)).resolves.toBe('No changes are necessary.');
    expect(c.invoke).toHaveBeenCalledTimes(1);
  });

  it('regenerates the file that was cut off', async () => {
    const first = 'git add a.js\n<<<EOF\na\nEOF>>>\ngit add b.js\n<<<EOF\nhal';
    const c = client(
      { text: first, truncated: true },
      { text: 'git add b.js\n<<<EOF\nb\nEOF>>>\nEND_OF_SUGGESTIONS', truncated: false }
    );
    const result = await c.getCompleteResponse('p', 5);
    expect(result).not.toContain('hal');
    expect(result.match(/git add/g)).toHaveLength(2);
  });

  it('fails when one file cannot fit', async () => {
    const c = client({ text: 'git add a.js\n<<<EOF\nhal', truncated: true });
    await expect(c.getCompleteResponse('p', 5)).rejects.toThrow('max-tokens');
  });
});

describe('Claude providers', () => {
  const message = (stop_reason = 'end_turn') => ({
    stop_reason,
    content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'done' }]
  });
  const streamOf = value => jest.fn(() => ({ finalMessage: async () => value }));

  it('uses refusal fallbacks and no removed thinking settings on the Claude API', async () => {
    const stream = streamOf(message());
    Anthropic.mockImplementation(() => ({ beta: { messages: { stream } } }));
    const client = AIProviderFactory.createProvider('anthropic', { anthropicApiKey: 'k' }, { model: 'claude-opus-5-6' });

    await expect(client.getCompleteResponse('p', 1)).resolves.toBe('done');
    const params = stream.mock.calls[0][0];
    expect(params.fallbacks).toBe('default');
    expect(params).not.toHaveProperty('thinking');
    expect(params).not.toHaveProperty('temperature');
  });

  it('sends effort to Bedrock and reports a refusal', async () => {
    const stream = streamOf(message('refusal'));
    AnthropicBedrock.mockImplementation(() => ({ messages: { stream } }));
    const client = AIProviderFactory.createProvider(
      'aws',
      { awsAccessKeyId: 'a', awsSecretAccessKey: 's' },
      { model: 'global.anthropic.claude-opus-5-6', effort: 'high' }
    );

    await expect(client.getCompleteResponse('p', 1)).rejects.toThrow('declined');
    expect(stream.mock.calls[0][0].output_config).toEqual({ effort: 'high' });
  });
});
