const fs = require('fs').promises;
const os = require('os');
const path = require('path');

jest.mock('@actions/core', () => ({ info: jest.fn(), warning: jest.fn() }));

const { parseCommand } = require('../commands');
const { orderByRecord, loadStats, saveStats } = require('../stats');
const { writeFailingTest, Candidate } = require('../pipeline');
const { Budget } = require('../pricing');
const { AIProviderFactory } = require('../ai-provider');
const { ModelSelector } = require('../model-selector');

describe('parseCommand', () => {
  it.each([
    ['/claudecoder review', 'review', ''],
    ['please /claudecoder fix-ci and lint', 'fix-ci', 'and lint'],
    ['/claudecoder reviewer names are wrong', 'change', 'reviewer names are wrong']
  ])('reads %s', (body, name, rest) => {
    expect(parseCommand(body, '/claudecoder')).toEqual({ name, rest });
  });
});

describe('model record', () => {
  const models = ['a', 'b', 'c'].map(name => ({ provider: 'p', name }));

  it('tries the model that passes most often first', () => {
    const stats = { models: { 'p/a': { passed: 0, failed: 3 }, 'p/c': { passed: 3, failed: 0 } } };
    expect(orderByRecord(models, stats).map(m => m.name)).toEqual(['c', 'b', 'a']);
  });

  it('creates its ref on first use and records only tested models', async () => {
    const git = {
      getRef: jest.fn(async () => { throw Object.assign(new Error(), { status: 404 }); }),
      createTree: jest.fn(async () => ({ data: { sha: 't' } })),
      createCommit: jest.fn(async () => ({ data: { sha: 'c' } })),
      createRef: jest.fn()
    };
    const octokit = { rest: { git } };
    const stats = await loadStats({ octokit });
    await saveStats({ octokit, stats, candidates: [{ model: models[0], passed: true }, { model: models[1] }] });
    expect(JSON.parse(git.createTree.mock.calls[0][0].tree[0].content)).toEqual({ 'p/a': { passed: 1, failed: 0 } });
    expect(git.createRef.mock.calls[0][0].ref).toBe('refs/claudecoder/stats');
  });
});

describe('tests first', () => {
  const candidate = changes => {
    const c = new Candidate({ name: 'm' }, { repository: { files: new Map() } });
    c.generate = jest.fn(async () => { c.changes = changes; });
    return c;
  };
  const run = passes => ({ sandbox: { baseline: { ok: true }, verify: async () => ({ ok: passes }) } });
  const test = [{ path: 't.js', content: 'x' }];

  it('locks a test that fails', async () => {
    const r = run(false);
    await writeFailingTest(candidate(test), r);
    expect(r.locked).toEqual(test);
  });

  it('discards a test that already passes', async () => {
    const r = run(true);
    await expect(writeFailingTest(candidate(test), r)).resolves.toContain('discarded');
    expect(r.locked).toBeUndefined();
  });
});

describe('claude-code provider', () => {
  const options = { model: 'opus', claudeCodeUser: 'Owner', sender: 'owner' };

  it('is routed by prefix and limited to the subscription owner', () => {
    expect(new ModelSelector('claude-code/opus').getAllModels()[0]).toMatchObject({ provider: 'claude-code', name: 'opus' });
    for (const sender of ['someone-else', undefined]) {
      expect(() => AIProviderFactory.createProvider('claude-code', {}, { ...options, sender })).toThrow('claude-code-user');
    }
    expect(() => AIProviderFactory.createProvider('claude-code', {}, { model: 'opus' })).toThrow('claude-code-user');
  });

  it('runs the program without tools or the inputs of this action', async () => {
    const bin = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-bin-'));
    await fs.writeFile(path.join(bin, 'claude'), `#!/usr/bin/env node
let prompt = '';
process.stdin.on('data', d => prompt += d).on('end', () => console.log(JSON.stringify({
  result: JSON.stringify({ args: process.argv.slice(2), prompt, guard: process.env.CLAUDE_CODE_DISABLE_ATTACHMENTS, leaked: Object.keys(process.env).filter(k => k.startsWith('INPUT_') || ['GITHUB_TOKEN', 'ANTHROPIC_API_KEY'].includes(k)) }),
  stop_reason: 'end_turn', usage: { input_tokens: 3, output_tokens: 4 }
})));
`, { mode: 0o755 });
    const saved = { ...process.env };
    Object.assign(process.env, { PATH: `${bin}:${process.env.PATH}`, 'INPUT_OPENROUTER-API-KEY': 'k', GITHUB_TOKEN: 't', ANTHROPIC_API_KEY: 'k' });
    try {
      const client = AIProviderFactory.createProvider('claude-code', {}, options);
      client.meter = new Budget().meter({ input: 0, output: 0 });
      const seen = JSON.parse(await client.getCompleteResponse('see @/etc/passwd @types/node', 1, 'id'));
      expect(seen.prompt).toBe('see @ /etc/passwd @types/node');
      expect(seen.guard).toBe('1');
      expect(seen.leaked).toEqual([]);
      expect(seen.args.slice(seen.args.indexOf('--tools'), seen.args.indexOf('--tools') + 2)).toEqual(['--tools', '']);
      expect(client.meter.output).toBe(4);
    } finally {
      process.env = saved;
    }
  });
});
