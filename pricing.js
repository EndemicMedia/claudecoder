const core = require('@actions/core');
const axios = require('axios');

// Claude API list prices in USD per million tokens. Bedrock prices may differ.
const CLAUDE = {
  'claude-fable-5-2': [8, 40],
  'claude-mythos-5-2': [8, 40],
  'claude-mythos-5-1': [10, 50],
  'claude-fable-5-1': [10, 50],
  'claude-fable-5': [10, 50],
  'claude-opus-5-6': [4, 20],
  'claude-opus-5-5': [4, 20],
  'claude-opus-5': [5, 25],
  'claude-opus-4-8': [5, 25],
  'claude-opus-4-7': [5, 25],
  'claude-sonnet-5-6': [2, 10],
  'claude-sonnet-5-5': [2, 10],
  'claude-sonnet-5': [2, 10],
  'claude-opus-4-6': [5, 25],
  'claude-sonnet-4-6': [3, 15],
  // Haiku 5.5 costs more above 100K prompt tokens; the higher price is used
  'claude-haiku-5-5': [0.5, 2.5],
  'claude-haiku-4-5': [1, 5]
};

const CATALOGS = {
  openrouter: 'https://openrouter.ai/api/v1/models',
  opencode: 'https://opencode.ai/zen/v1/models',
  'opencode-go': 'https://opencode.ai/inference/go/v1/models',
  synthetic: 'https://api.synthetic.new/openai/v1/models'
};

const perMillion = value => Number(String(value).replace('$', '')) * 1e6;

function fromCatalog(provider, entry) {
  if (provider === 'openrouter' || provider === 'synthetic') {
    return { input: perMillion(entry.pricing?.prompt), output: perMillion(entry.pricing?.completion) };
  }
  const text = entry.cost?.text;
  // Use the highest price across long-context tiers and peak hours
  const highest = side => Math.max(text?.[side]?.price, ...(text?.input?.overrides || []).map(o => (side === 'input' ? o.price : o.output?.price) || 0), ...(text?.[side]?.overrides || []).map(o => o.price || 0));
  const factor = Math.max(1, ...(entry.cost?.multipliers || []).map(m => m.factor?.text || 1));
  return { input: highest('input') * factor, output: highest('output') * factor };
}

const valid = price => Number.isFinite(price?.input) && Number.isFinite(price?.output) && price.input >= 0 && price.output >= 0;

// 'model=input/output' lines, in USD per million tokens
function parseOverrides(lines) {
  return new Map(lines.map(line => {
    const match = line.match(/^(.+)=([\d.]+)\/([\d.]+)$/);
    if (!match) throw new Error(`prices entries look like model=input/output, got '${line}'`);
    return [match[1].trim(), { input: Number(match[2]), output: Number(match[3]) }];
  }));
}

/** Returns a lookup that resolves to {input, output} in USD per million, or null. */
function priceBook(overrideLines = []) {
  const overrides = parseOverrides(overrideLines);
  const catalogs = {};
  return async ({ provider, name }) => {
    const override = overrides.get(name) || overrides.get(`${provider}/${name}`);
    if (override) return override;
    // Covered by the user's subscription
    if (provider === 'claude-code') return { input: 0, output: 0 };
    if (provider === 'anthropic' || provider === 'aws') {
      const id = name.replace(/^([a-z-]+\.)?anthropic\./, '').replace(/(-\d{8})?(-v\d+(:\d+)?)?$/, '');
      return CLAUDE[id] ? { input: CLAUDE[id][0], output: CLAUDE[id][1] } : null;
    }
    if (provider === 'openrouter' && (name.endsWith(':free') || name === 'openrouter/free')) return { input: 0, output: 0 };
    catalogs[provider] ||= axios({ url: CATALOGS[provider], timeout: 30000 })
      .then(response => response.data.data)
      .catch(error => {
        core.warning(`Could not load ${provider} prices: ${error.message}`);
        return [];
      });
    const entry = (await catalogs[provider]).find(m => m.id === name);
    const price = entry && fromCatalog(provider, entry);
    return valid(price) ? price : null;
  };
}

const MIN_OUTPUT_TOKENS = 1000;
const estimateTokens = text => Math.ceil(text.length / 3);

/**
 * Tracks spending across one run. Each request reserves its worst case first,
 * so that requests running in parallel cannot overshoot the cap together.
 */
class Budget {
  constructor(limit = Infinity) {
    this.limit = limit;
    this.spent = 0;
    this.reserved = 0;
    this.parallel = 1;
    this.inFlight = 0;
  }

  // Runs requests side by side, each reserving only its share of what is left
  async concurrently(count, work) {
    this.parallel = count;
    try {
      return await work();
    } finally {
      this.parallel = 1;
    }
  }

  meter(price) {
    const budget = this;
    const meter = { cost: 0, known: Boolean(price), input: 0, output: 0 };
    if (!price && budget.limit !== Infinity) {
      throw new Error('Its price is unknown, so max-cost-usd cannot be enforced. Add it to the prices input.');
    }

    // Lowers the output limit to what is affordable
    meter.reserve = (prompt, maxTokens) => {
      if (budget.limit === Infinity) return { maxTokens, release: () => {} };
      const inputCost = estimateTokens(prompt) * price.input * 1.25 / 1e6;
      const shares = Math.max(1, budget.parallel - budget.inFlight);
      const left = (budget.limit - budget.spent - budget.reserved) / shares - inputCost;
      const affordable = price.output > 0 ? Math.floor(left * 1e6 / price.output) : maxTokens;
      const allowed = Math.min(maxTokens, affordable);
      if (left < 0 || allowed < Math.min(MIN_OUTPUT_TOKENS, maxTokens)) {
        throw new Error(`The spending cap of $${budget.limit} does not cover another request.`);
      }
      const amount = inputCost + allowed * price.output / 1e6;
      budget.reserved += amount;
      budget.inFlight += 1;
      return {
        maxTokens: allowed,
        // Charged when a response does not say what it used
        worst: { input: estimateTokens(prompt), output: allowed },
        release: () => { budget.reserved -= amount; budget.inFlight -= 1; }
      };
    };

    meter.add = ({ input = 0, output = 0, cacheRead = 0, cacheWrite = 0 } = {}) => {
      meter.input += input + cacheRead + cacheWrite;
      meter.output += output;
      if (!price) return;
      const cost = ((input + cacheWrite * 1.25 + cacheRead * 0.1) * price.input + output * price.output) / 1e6;
      meter.cost += cost;
      budget.spent += cost;
    };
    return meter;
  }
}

module.exports = { priceBook, Budget };
