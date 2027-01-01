const DEFAULT_MODELS = {
  openrouter: ['z-ai/glm-5.3:free', 'openrouter/free'],
  anthropic: ['claude-opus-5-6'],
  aws: ['global.anthropic.claude-opus-5-6'],
  'opencode-go': ['opencode-go/glm-5.3'],
  opencode: ['opencode/glm-5.3'],
  synthetic: ['syn:large:text']
};

class ModelSelector {
  /**
   * @param {string} modelString comma-separated models in priority order
   * @param {string} provider 'auto' or a provider name applied to every model
   * @param {object} credentials used to pick defaults when no model is given
   */
  constructor(modelString, provider = 'auto', credentials = {}) {
    const forced = provider === 'bedrock' ? 'aws' : provider;
    let names = (modelString || '').split(',').map(m => m.trim()).filter(Boolean);
    if (names.length === 0) {
      const chosen = forced === 'auto' ? defaultProvider(credentials) : forced;
      names = DEFAULT_MODELS[chosen] || DEFAULT_MODELS.openrouter;
    }
    this.models = names.map(name => parseModel(name, forced));
  }

  getAllModels() {
    return this.models;
  }
}

function defaultProvider(c) {
  if (c.openrouterApiKey) return 'openrouter';
  if (c.anthropicApiKey) return 'anthropic';
  if (c.opencodeApiKey) return 'opencode-go';
  if (c.syntheticApiKey) return 'synthetic';
  if (c.awsAccessKeyId) return 'aws';
  return 'openrouter';
}

function detectProvider(name) {
  if (/^opencode-go\//.test(name)) return 'opencode-go';
  if (/^opencode\//.test(name)) return 'opencode';
  if (/^(synthetic\/|hf:|syn:|infinite:)/.test(name)) return 'synthetic';
  if (name.includes('/') && !name.startsWith('arn:')) return 'openrouter';
  if (name.startsWith('arn:') || name.includes('anthropic.')) return 'aws';
  if (name.startsWith('claude-')) return 'anthropic';
  return 'openrouter';
}

// Strips the routing prefix, which the provider's API does not expect
function parseModel(name, forced) {
  const provider = forced === 'auto' ? detectProvider(name) : forced;
  const prefix = `${provider}/`;
  const id = ['opencode', 'opencode-go', 'synthetic'].includes(provider) && name.startsWith(prefix)
    ? name.slice(prefix.length)
    : name;
  return { name: id, provider, displayName: `${id} (${provider})` };
}

module.exports = { ModelSelector, DEFAULT_MODELS };
