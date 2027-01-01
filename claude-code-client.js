const fs = require('fs').promises;
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { BaseClient } = require('./base-client');

// Runs the unmodified Claude Code program, which signs in with whatever the
// user configured for it. This action never takes a Claude credential itself.
const ARGS = ['-p', '--output-format', 'json', '--tools', '', '--strict-mcp-config',
  '--setting-sources', '', '--no-session-persistence'];

// The program needs its own sign-in variables, not this action's inputs
const childEnv = () => Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith('INPUT_') && name !== 'GITHUB_TOKEN'));

class ClaudeCodeClient extends BaseClient {
  constructor(options = {}) {
    super();
    this.label = 'Claude Code';
    this.model = options.model;
    this.maxTokens = options.maxTokens || 64000;
    this.requestTimeout = options.requestTimeout || 900000;
  }

  async invoke(prompt) {
    // An empty directory, so nothing in a repository configures the program
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'claudecoder-cli-'));
    try {
      const result = JSON.parse(await this.execute(prompt, cwd));
      if (result.is_error) throw new Error(`Claude Code: ${result.result || result.subtype}`);
      return {
        text: result.result || '',
        truncated: result.stop_reason === 'max_tokens',
        usage: {
          input: result.usage?.input_tokens,
          output: result.usage?.output_tokens,
          cacheRead: result.usage?.cache_read_input_tokens || 0,
          cacheWrite: result.usage?.cache_creation_input_tokens || 0
        }
      };
    } finally {
      await fs.rm(cwd, { recursive: true, force: true });
    }
  }

  execute(prompt, cwd) {
    return new Promise((resolve, reject) => {
      const child = spawn('claude', [...ARGS, '--model', this.model], {
        cwd, env: childEnv(), timeout: this.requestTimeout, killSignal: 'SIGKILL'
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', data => { stdout += data; });
      child.stderr.on('data', data => { stderr += data; });
      child.on('error', error => reject(new Error(error.code === 'ENOENT'
        ? 'Claude Code is not installed. Add a step: npm install -g @anthropic-ai/claude-code'
        : error.message)));
      child.on('close', code => (code === 0 || stdout.trim().startsWith('{')
        ? resolve(stdout)
        : reject(new Error(`Claude Code exited with ${code}: ${(stderr || stdout).slice(-500)}`))));
      child.stdin.on('error', () => {});
      child.stdin.end(prompt);
    });
  }
}

module.exports = { ClaudeCodeClient };
