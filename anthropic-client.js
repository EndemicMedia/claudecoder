const Anthropic = require('@anthropic-ai/sdk');
const { AnthropicBedrock } = require('@anthropic-ai/bedrock-sdk');
const { BaseClient } = require('./base-client');

// Models that accept server-side refusal fallbacks (Claude API only)
const SUPPORTS_FALLBACKS = /claude-(fable-5|mythos-5|opus-5|sonnet-5-[56])/;

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

/** Claude through the Claude API or Amazon Bedrock. */
class AnthropicClient extends BaseClient {
  constructor(provider, credentials, options = {}) {
    super();
    this.bedrock = provider === 'aws';
    this.label = this.bedrock ? 'Amazon Bedrock' : 'Claude API';
    this.model = options.model;
    this.maxTokens = options.maxTokens || 64000;
    this.effort = options.effort;
    if (this.effort && !EFFORTS.includes(this.effort)) {
      throw new Error(`Claude models accept effort ${EFFORTS.join(', ')}, not '${this.effort}'`);
    }

    const common = { timeout: options.requestTimeout || 3600000 };
    this.client = this.bedrock
      ? new AnthropicBedrock({
          ...common,
          awsRegion: credentials.awsRegion || 'us-east-1',
          // Without explicit keys the default AWS chain applies (e.g. OIDC)
          ...(credentials.awsAccessKeyId && {
            awsAccessKey: credentials.awsAccessKeyId,
            awsSecretKey: credentials.awsSecretAccessKey,
            awsSessionToken: credentials.awsSessionToken || undefined
          })
        })
      : new Anthropic({ ...common, apiKey: credentials.anthropicApiKey });
  }

  // The repository part is the same on every request of a run, so cache it
  content(prompt) {
    const prefix = this.cachePrefix;
    if (!prefix || !prompt.startsWith(prefix) || prompt.length === prefix.length) return prompt;
    return [
      { type: 'text', text: prefix, cache_control: { type: 'ephemeral' } },
      { type: 'text', text: prompt.slice(prefix.length) }
    ];
  }

  async invoke(prompt) {
    const params = {
      model: this.model,
      max_tokens: this.requestTokens ?? this.maxTokens,
      messages: [{ role: 'user', content: this.content(prompt) }]
    };
    if (this.effort) params.output_config = { effort: this.effort };

    // Streaming keeps long generations from hitting HTTP timeouts
    let stream;
    if (!this.bedrock && SUPPORTS_FALLBACKS.test(this.model)) {
      stream = this.client.beta.messages.stream({
        ...params,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default'
      });
    } else {
      stream = this.client.messages.stream(params);
    }
    const message = await stream.finalMessage();

    if (message.stop_reason === 'refusal') {
      throw new Error(`${this.model} declined the request (${message.stop_details?.category || 'no category'})`);
    }

    return {
      text: message.content.filter(block => block.type === 'text').map(block => block.text).join(''),
      truncated: message.stop_reason === 'max_tokens',
      usage: {
        input: message.usage?.input_tokens,
        output: message.usage?.output_tokens,
        cacheRead: message.usage?.cache_read_input_tokens || 0,
        cacheWrite: message.usage?.cache_creation_input_tokens || 0
      }
    };
  }
}

module.exports = { AnthropicClient };
