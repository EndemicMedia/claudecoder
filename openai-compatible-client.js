const crypto = require('crypto');
const core = require('@actions/core');
const axios = require('axios');
const { BaseClient } = require('./base-client');
const { version } = require('./package.json');

const ENDPOINTS = {
  openrouter: { label: 'OpenRouter', baseURL: 'https://openrouter.ai/api/v1' },
  opencode: { label: 'OpenCode Zen', baseURL: 'https://opencode.ai/inference/openai/v1' },
  'opencode-go': { label: 'OpenCode Go', baseURL: 'https://opencode.ai/inference/go/openai/v1' },
  synthetic: { label: 'Synthetic', baseURL: 'https://api.synthetic.new/openai/v1' }
};

const MAX_ATTEMPTS = 3;

/** Any provider that serves the OpenAI Chat Completions API. */
class OpenAICompatibleClient extends BaseClient {
  constructor(provider, apiKey, options = {}) {
    super();
    const endpoint = ENDPOINTS[provider];
    this.provider = provider;
    this.label = endpoint.label;
    this.url = `${endpoint.baseURL}/chat/completions`;
    this.apiKey = apiKey;
    this.model = options.model;
    this.maxTokens = options.maxTokens || 64000;
    this.effort = options.effort;
    this.requestTimeout = options.requestTimeout || 3600000;
    // OpenCode asks for one stable ID per conversation
    this.sessionId = crypto.randomUUID();
  }

  buildRequest(prompt) {
    const headers = {
      Authorization: `Bearer ${this.apiKey}`,
      'Content-Type': 'application/json',
      // OpenCode requires clients to identify themselves
      'User-Agent': `claudecoder/${version}`
    };
    const data = {
      model: this.model,
      messages: [{ role: 'user', content: prompt }],
      max_tokens: this.maxTokens
    };

    if (this.provider === 'openrouter') {
      headers['HTTP-Referer'] = 'https://github.com/EndemicMedia/claudecoder';
      headers['X-Title'] = 'ClaudeCoder GitHub Action';
      if (this.effort) data.reasoning = { effort: this.effort };
    } else {
      if (this.provider.startsWith('opencode')) headers['x-opencode-session'] = this.sessionId;
      // Accepted values differ per model, so only send what the user asked for
      if (this.effort) data.reasoning_effort = this.effort;
    }

    return { method: 'post', url: this.url, headers, data, timeout: this.requestTimeout };
  }

  async invoke(prompt) {
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await axios(this.buildRequest(prompt));
        const choice = response.data?.choices?.[0];
        const truncated = choice?.finish_reason === 'length';
        const text = choice?.message?.content || '';
        if (!choice || (!text && !truncated)) {
          throw new Error(response.data?.error?.message || 'empty response');
        }
        return { text, truncated };
      } catch (error) {
        const status = error.response?.status;
        const message = error.response?.data?.error?.message || error.message;
        const retryable = !status || status === 429 || status >= 500;
        if (!retryable || attempt >= MAX_ATTEMPTS) {
          throw new Error(`${this.label} request failed${status ? ` (${status})` : ''}: ${message}`);
        }
        core.warning(`${this.label} request failed, retrying in 5 seconds: ${message}`);
        await new Promise(resolve => setTimeout(resolve, 5000));
      }
    }
  }
}

module.exports = { OpenAICompatibleClient, ENDPOINTS };
