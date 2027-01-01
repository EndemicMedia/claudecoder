const crypto = require('crypto');
const fs = require('fs').promises;
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const OUTPUT_TAIL = 6000;

// The child gets none of the action's environment, which holds the API keys
function run(command, args, timeout) {
  return new Promise(resolve => {
    execFile(command, args, { timeout, killSignal: 'SIGKILL', maxBuffer: 32 * 1024 * 1024, env: { PATH: process.env.PATH, HOME: os.tmpdir() } },
      (error, stdout, stderr) => resolve({
        ok: !error,
        timedOut: Boolean(error?.killed),
        output: `${stdout}${stderr}`.slice(-OUTPUT_TAIL) || error?.message || ''
      }));
  });
}

async function runInContainer({ dir, command, image, network, timeout }) {
  const name = `claudecoder-${crypto.randomBytes(6).toString('hex')}`;
  const user = process.getuid ? ['--user', `${process.getuid()}:${process.getgid()}`] : [];
  const result = await run('docker', [
    'run', '--rm', '--init', '--name', name, ...user,
    '--network', network ? 'bridge' : 'none',
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--pids-limit', '1024', '--memory', '4g',
    '-e', 'HOME=/tmp', '-e', 'CI=true',
    '-v', `${dir}:/work`, '-w', '/work',
    image, 'sh', '-c', command
  ], timeout);
  // Killing the docker client does not stop the container
  if (result.timedOut) await run('docker', ['rm', '-f', name], 60000);
  return result;
}

// Writes one change without following any symlink the setup step may have made
async function applyChange(root, { path: file, content }) {
  const parts = file.split('/');
  let current = root;
  for (const [i, part] of parts.entries()) {
    current = path.join(current, part);
    const stat = await fs.lstat(current).catch(() => null);
    if (stat?.isSymbolicLink()) throw new Error(`${file} goes through a symlink`);
    if (i === parts.length - 1) {
      const mode = stat?.mode;
      if (stat) await fs.rm(current);
      if (content === null) return;
      await fs.mkdir(path.dirname(current), { recursive: true });
      await fs.writeFile(current, content, { flag: 'wx', mode });
    }
  }
}

/**
 * Runs the user's test command against candidate changes in a container with no
 * secrets. Dependencies are installed once from the untouched PR head, with
 * network access; candidate code only ever runs without network.
 */
class Sandbox {
  constructor({ testCommand, setupCommand, image, timeout, fetchArchive }) {
    Object.assign(this, { testCommand, setupCommand, image, timeout, fetchArchive });
  }

  async prepare() {
    this.root = await fs.mkdtemp(path.join(os.tmpdir(), 'claudecoder-'));
    this.base = path.join(this.root, 'base');
    await fs.mkdir(this.base);
    const archive = path.join(this.root, 'head.tar.gz');
    await fs.writeFile(archive, Buffer.from(await this.fetchArchive()));
    const unpacked = await run('tar', ['-xzf', archive, '-C', this.base, '--strip-components=1'], this.timeout);
    if (!unpacked.ok) throw new Error(`Could not unpack the repository: ${unpacked.output}`);

    const pulled = await run('docker', ['pull', '-q', this.image], this.timeout);
    if (!pulled.ok) throw new Error(`Could not pull ${this.image}. test-command needs Docker: ${pulled.output}`);
    if (this.setupCommand) {
      const setup = await this.container(this.base, this.setupCommand, true);
      if (!setup.ok) throw new Error(`setup-command failed:\n${setup.output}`);
    }
    this.baseline = await this.verify([]);
  }

  container(dir, command, network) {
    return runInContainer({ dir, command, network, image: this.image, timeout: this.timeout });
  }

  async verify(changes) {
    const dir = await fs.mkdtemp(path.join(this.root, 'candidate-'));
    try {
      await fs.cp(this.base, dir, { recursive: true, verbatimSymlinks: true });
      for (const change of changes) await applyChange(dir, change);
      return await this.container(dir, this.testCommand, false);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }

  async cleanup() {
    if (this.root) await fs.rm(this.root, { recursive: true, force: true });
  }
}

module.exports = { Sandbox, applyChange };
