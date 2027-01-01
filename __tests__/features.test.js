jest.mock('@actions/core', () => ({ info: jest.fn(), warning: jest.fn() }));
jest.mock('axios');
jest.mock('../ai-provider');

const axios = require('axios');
const { AIProviderFactory } = require('../ai-provider');
const { priceBook, Budget } = require('../pricing');
const { Candidate, cascade, race } = require('../pipeline');
const { readRepository } = require('../repository');

describe('prices', () => {
  it('knows Claude models on both routes', async () => {
    const price = priceBook();
    expect(await price({ provider: 'anthropic', name: 'claude-opus-5-6' })).toEqual({ input: 4, output: 20 });
    expect(await price({ provider: 'aws', name: 'global.anthropic.claude-sonnet-5-6' })).toEqual({ input: 2, output: 10 });
  });

  it('reads catalogs, taking the highest tier and peak price', async () => {
    axios.mockResolvedValue({ data: { data: [{
      id: 'm',
      cost: {
        text: { input: { price: 1, overrides: [{ price: 2 }] }, output: { price: 3 } },
        multipliers: [{ factor: { text: 2 } }]
      }
    }] } });
    await expect(priceBook()({ provider: 'opencode-go', name: 'm' })).resolves.toEqual({ input: 4, output: 6 });
  });

  it('converts per-token prices and prefers overrides', async () => {
    axios.mockResolvedValue({ data: { data: [{ id: 'm', pricing: { prompt: '$0.0000006', completion: '$0.0000012' } }] } });
    const result = await priceBook()({ provider: 'synthetic', name: 'm' });
    expect(result.input).toBeCloseTo(0.6);
    await expect(priceBook(['m=1/2'])({ provider: 'synthetic', name: 'm' })).resolves.toEqual({ input: 1, output: 2 });
  });
});

describe('Budget', () => {
  const price = { input: 1, output: 10 };

  it('lowers the output limit to what is affordable, counting parallel requests', () => {
    const budget = new Budget(0.1);
    const first = budget.meter(price).reserve('x'.repeat(300), 5000);
    expect(first.maxTokens).toBe(5000);
    const second = budget.meter(price).reserve('x'.repeat(300), 64000);
    expect(second.maxTokens).toBeLessThan(5000);
    expect(() => budget.meter(price).reserve('x', 64000)).toThrow('spending cap');
  });

  it('shares the cap between parallel requests', async () => {
    const budget = new Budget(1);
    await budget.concurrently(3, async () => {
      const limits = [1, 2, 3].map(() => budget.meter({ input: 4, output: 20 }).reserve('x', 64000).maxTokens);
      expect(Math.min(...limits)).toBeGreaterThan(15000);
    });
  });

  it('records actual cost, and refuses unpriced models under a cap', () => {
    const budget = new Budget(1);
    const meter = budget.meter(price);
    meter.add({ input: 1e5, output: 1e4 });
    expect(budget.spent).toBeCloseTo(0.2);
    expect(() => budget.meter(null)).toThrow('price is unknown');
    expect(() => new Budget().meter(null)).not.toThrow();
  });
});

describe('cascade and race', () => {
  const ID = 'x';
  const change = text => `<<<FILE ${ID} a.js>>>\n${text}\n<<<END_FILE ${ID}>>>\nEND_OF_SUGGESTIONS`;
  let prompts;
  let replies;

  beforeEach(() => {
    prompts = [];
    replies = {};
    AIProviderFactory.createProvider.mockImplementation((provider, credentials, { model }) => ({
      async getCompleteResponse(prompt) {
        prompts.push({ model, prompt });
        const reply = replies[model].shift();
        this.meter.add({ input: 10, output: 10 });
        if (reply instanceof Error) throw reply;
        return reply;
      }
    }));
  });

  // Tests pass when the file says 'good'
  const run = (extra = {}) => ({
    id: ID,
    budget: new Budget(),
    priceOf: async ({ name }) => ({ input: name === 'cheap' ? 1 : 10, output: 1 }),
    repository: { entries: new Map(), files: new Map(), eligible: () => true },
    context: { pullRequest: { base: { ref: 'main' } }, changedFiles: [], repository: { entries: new Map(), eligible: () => true } },
    redactPrompt: p => p,
    knownSecrets: [],
    repairAttempts: 1,
    sandbox: { verify: async changes => ({ ok: changes[0].content === 'good\n', output: `saw ${changes[0].content}` }) },
    ...extra
  });
  const candidates = (r, ...names) => names.map(name => new Candidate({ name, provider: 'p', displayName: name }, r));

  it('repairs with the test output before moving to the next model', async () => {
    replies = { cheap: [change('bad'), change('still bad')], strong: [change('good')] };
    const r = run();
    const list = candidates(r, 'cheap', 'strong');
    const winner = await cascade(list, r);

    expect(winner.model.name).toBe('strong');
    expect(prompts.map(p => p.model)).toEqual(['cheap', 'cheap', 'strong']);
    expect(prompts[1].prompt).toContain('saw bad');
    expect(list[0].status).toBe('tests failed');
  });

  it('keeps saying the tests failed when a repair offers nothing', async () => {
    replies = { cheap: [change('bad'), 'I cannot do that.'] };
    const r = run();
    const list = candidates(r, 'cheap');
    await cascade(list, r);
    expect(list[0].status).toContain('tests failed');
  });

  it('returns nothing when no change passes', async () => {
    replies = { cheap: [change('bad'), change('bad')] };
    const r = run();
    await expect(cascade(candidates(r, 'cheap'), r)).resolves.toBeNull();
  });

  it('picks the cheapest passing change in a race', async () => {
    replies = { pricey: [change('good')], cheap: [change('good')], broken: [new Error('down')] };
    const r = run();
    const list = candidates(r, 'pricey', 'cheap', 'broken');
    const winner = await race(list, r);

    expect(winner.model.name).toBe('cheap');
    expect(list[2].status).toBe('error: down');
    expect(r.budget.spent).toBeGreaterThan(0);
  });

  it('fetches the files a model asks for in focused mode', async () => {
    replies = { cheap: [`<<<NEED ${ID} lib.js>>>\n<<<NEED ${ID} .env>>>`, change('good')] };
    const blobs = { 'src/a.js': 'const a = 1;', 'lib.js': 'export const helper = 1;' };
    const entry = path => ({ path, sha: path, mode: '100644', type: 'blob', size: 5 });
    const getBlob = jest.fn(async ({ file_sha }) => ({ data: { content: Buffer.from(blobs[file_sha]).toString('base64') } }));
    const octokit = { rest: { git: {
      getCommit: async () => ({ data: { tree: { sha: 't' } } }),
      getTree: async () => ({ data: { tree: [entry('src/a.js'), entry('lib.js'), entry('.env')] } }),
      getBlob
    } } };
    const repository = await readRepository({
      octokit, sha: 'h', priority: ['src/a.js'], maxChars: 1000, knownSecrets: [], focus: ''
    });
    expect([...repository.files.keys()]).toEqual(['src/a.js']);

    const r = run({
      focused: true, repository, maxChars: 1000, github: { octokit },
      context: { pullRequest: { base: { ref: 'main' } }, changedFiles: [], repository }
    });
    await cascade(candidates(r, 'cheap'), r);

    expect(prompts[0].prompt).not.toContain('helper');
    expect(prompts[1].prompt).toContain('helper');
    expect(getBlob).toHaveBeenCalledTimes(2); // .env is never fetched
  });
});
