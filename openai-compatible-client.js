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
    this.requestTimeout = options.requestTimeout || 900000;
    this.denyDataCollection = options.denyDataCollection;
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
      max_tokens: this.requestTokens ?? this.maxTokens,
      stream: true,
      stream_options: { include_usage: true }
    };

    if (this.provider === 'openrouter') {
      headers['HTTP-Referer'] = 'https://github.com/EndemicMedia/claudecoder';
      headers['X-Title'] = 'ClaudeCoder GitHub Action';
      if (this.effort) data.reasoning = { effort: this.effort };
      if (this.denyDataCollection) data.provider = { data_collection: 'deny' };
    } else {
      if (this.provider.startsWith('opencode')) headers['x-opencode-session'] = this.sessionId;
      // Accepted values differ per model, so only send what the user asked for
      if (this.effort) data.reasoning_effort = this.effort;
    }

    return {
      method: 'post',
      url: this.url,
      headers,
      data,
      responseType: 'stream',
      timeout: this.requestTimeout,
      // The axios timeout stops at the first byte; this one covers the stream
      signal: AbortSignal.timeout(this.requestTimeout)
    };
  }

  async invoke(prompt) {
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await axios(this.buildRequest(prompt));
        return await readStream(response.data);
      } catch (error) {
        const status = error.response?.status;
        const message = await errorMessage(error);
        const timedOut = ['ECONNABORTED', 'ERR_CANCELED', 'ABORT_ERR'].includes(error.code);
        const retryable = !timedOut && (!status || status === 429 || status >= 500);
        if (!retryable || attempt >= MAX_ATTEMPTS) {
          const hint = this.provider === 'opencode-go' && (status === 401 || status === 403)
            ? ' For Zen credits instead of a Go subscription, use models: opencode/<id>.'
            : '';
          throw new Error(`${this.label} request failed${status ? ` (${status})` : ''}: ${message}${hint}`);
        }
        const retryAfter = Number(error.response?.headers?.['retry-after']);
        const seconds = retryAfter > 0 ? Math.min(retryAfter, 120) : 5;
        core.warning(`${this.label} request failed, retrying in ${seconds} seconds: ${message}`);
        await new Promise(resolve => setTimeout(resolve, seconds * 1000));
      }
    }
  }
}

// Collects a server-sent event stream of chat completion chunks
async function readStream(stream) {
  let buffer = '';
  let text = '';
  let finishReason;
  let usage;
  const decoder = new TextDecoder();

  for await (const chunk of stream) {
    buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      const payload = line.startsWith('data:') ? line.slice(5).trim() : '';
      if (!payload || payload === '[DONE]') continue;
      const event = JSON.parse(payload);
      if (event.error) throw new Error(event.error.message || 'stream error');
      const choice = event.choices?.[0];
      text += choice?.delta?.content || '';
      finishReason = choice?.finish_reason || finishReason;
      if (event.usage) usage = { input: event.usage.prompt_tokens, output: event.usage.completion_tokens };
    }
  }

  const truncated = finishReason === 'length';
  if (!finishReason) throw new Error('the stream ended early');
  if (!text && !truncated) throw new Error('empty response');
  return { text, truncated, usage };
}

// Error bodies of streaming requests arrive as streams too
async function errorMessage(error) {
  const data = error.response?.data;
  if (data?.[Symbol.asyncIterator]) {
    let body = '';
    for await (const chunk of data) body += chunk;
    try {
      return JSON.parse(body).error?.message || body.slice(0, 500);
    } catch {
      return body.slice(0, 500) || error.message;
    }
  }
  return data?.error?.message || error.message;
}

module.exports = { OpenAICompatibleClient, ENDPOINTS };
