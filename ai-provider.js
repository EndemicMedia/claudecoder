const core = require('@actions/core');
const { AnthropicClient } = require('./anthropic-client');
const { OpenAICompatibleClient } = require('./openai-compatible-client');
const { ClaudeCodeClient } = require('./claude-code-client');

const API_KEYS = {
  anthropic: ['anthropicApiKey', 'anthropic-api-key'],
  openrouter: ['openrouterApiKey', 'openrouter-api-key'],
  opencode: ['opencodeApiKey', 'opencode-api-key'],
  'opencode-go': ['opencodeApiKey', 'opencode-api-key'],
  synthetic: ['syntheticApiKey', 'synthetic-api-key']
};

class AIProviderFactory {
  static createProvider(provider, credentials, options = {}) {
    const name = provider === 'bedrock' ? 'aws' : provider;
    core.info(`Using provider ${name} with model ${options.model}`);

    if (name === 'claude-code') {
      // A subscription is for its owner's own use, so nobody else can spend it
      const { claudeCodeUser, sender } = options;
      if (!claudeCodeUser || claudeCodeUser.toLowerCase() !== sender?.toLowerCase()) {
        throw new Error('claude-code runs only for events triggered by the user named in claude-code-user');
      }
      return new ClaudeCodeClient(options);
    }

    if (name === 'aws') {
      if (!credentials.awsAccessKeyId !== !credentials.awsSecretAccessKey) {
        throw new Error('Set both aws-access-key-id and aws-secret-access-key, or neither');
      }
      return new AnthropicClient(name, credentials, options);
    }

    if (!API_KEYS[name]) {
      throw new Error(`Unsupported AI provider: ${provider}. Supported providers: anthropic, aws, openrouter, opencode, opencode-go, synthetic`);
    }
    const [key, input] = API_KEYS[name];
    if (!credentials[key]) {
      throw new Error(`Provider ${name} requires ${input}`);
    }
    return name === 'anthropic'
      ? new AnthropicClient(name, credentials, options)
      : new OpenAICompatibleClient(name, credentials[key], options);
  }
}

module.exports = { AIProviderFactory };
