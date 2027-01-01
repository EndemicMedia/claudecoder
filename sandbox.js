const crypto = require('crypto');
const fs = require('fs').promises;
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const OUTPUT_TAIL = 6000;

// The child gets none of the action's environment, which holds the API keys.
// Only the end of the output is kept, however much there is.
function run(command, args, timeout) {
  return new Promise(resolve => {
    const child = spawn(command, args, { env: { PATH: process.env.PATH, HOME: os.tmpdir() } });
    let output = '';
    let timedOut = false;
    const keep = data => { output = (output + data).slice(-OUTPUT_TAIL); };
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeout);
    const finish = (ok, message) => {
      clearTimeout(timer);
      resolve({ ok: ok && !timedOut, timedOut, output: output || message || '' });
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', error => finish(false, error.message));
    child.on('close', code => finish(code === 0));
  });
}

async function runInContainer({ dir, home, command, image, network, timeout }) {
  const name = `claudecoder-${crypto.randomBytes(6).toString('hex')}`;
  const user = process.getuid ? ['--user', `${process.getuid()}:${process.getgid()}`] : [];
  const result = await run('docker', [
    'run', '--rm', '--init', '--name', name, ...user,
    '--network', network ? 'bridge' : 'none',
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--pids-limit', '1024', '--memory', '4g',
    '-e', 'HOME=/sandbox-home', '-e', 'CI=true',
    '-v', `${dir}:/work`, '-v', `${home}:/sandbox-home`, '-w', '/work',
    image, 'sh', '-c', command
  ], timeout);
  // Killing the docker client does not stop the container
  if (!result.ok) await run('docker', ['rm', '-f', name], 60000);
  return result;
}

// Tests may leave read-only directories behind
async function remove(dir) {
  await run('chmod', ['-R', 'u+w', dir], 60000);
  await fs.rm(dir, { recursive: true, force: true });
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

// Reads a formatted file without following a link the formatter may have made
async function readBack(dir, change) {
  if (change.content === null) return change;
  const file = path.join(dir, change.path);
  // A pipe would block the read forever
  const stat = await fs.lstat(file).catch(() => null);
  if (!stat?.isFile() || stat.size > 2 * 1024 * 1024) throw new Error(`${change.path} is not a normal file after formatting`);
  const real = await fs.realpath(file).catch(() => null);
  if (real !== path.join(await fs.realpath(dir), change.path)) throw new Error(`${change.path} became a link during formatting`);
  return { path: change.path, content: await fs.readFile(file, 'utf8') };
}

/**
 * Runs the user's test command against candidate changes in a container with no
 * secrets. Dependencies are installed once from the untouched PR head, with
 * network access; candidate code only ever runs without network.
 */
class Sandbox {
  constructor({ testCommand, formatCommand, setupCommand, image, timeout, fetchArchive, files = [], fetchFile }) {
    Object.assign(this, { testCommand, formatCommand, setupCommand, image, timeout, fetchArchive, files, fetchFile });
  }

  async prepare() {
    this.root = await fs.mkdtemp(path.join(os.tmpdir(), 'claudecoder-'));
    this.base = path.join(this.root, 'base');
    await fs.mkdir(this.base);
    this.home = path.join(this.root, 'home');
    await fs.mkdir(this.home);
    const archive = path.join(this.root, 'head.tar.gz');
    await fs.writeFile(archive, Buffer.from(await this.fetchArchive()));
    const unpacked = await run('tar', ['-xzf', archive, '-C', this.base, '--strip-components=1'], this.timeout);
    if (!unpacked.ok) throw new Error(`Could not unpack the repository: ${unpacked.output}`);

    await this.addMissingFiles();

    const pulled = await run('docker', ['pull', '-q', this.image], this.timeout);
    if (!pulled.ok) throw new Error(`Could not pull ${this.image}. The test, format and security commands need Docker: ${pulled.output}`);
    if (this.setupCommand) {
      const setup = await this.container(this.base, this.home, this.setupCommand, true);
      if (!setup.ok) throw new Error(`setup-command failed:\n${setup.output}`);
    }
    if (this.testCommand) this.baseline = await this.verify([]);
  }

  // Archives leave out files marked export-ignore, which are often the tests
  async addMissingFiles() {
    const missing = [];
    for (const file of this.files) {
      if (!await fs.lstat(path.join(this.base, file)).catch(() => null)) missing.push(file);
    }
    if (missing.length > 1000) throw new Error(`The repository archive lacks ${missing.length} files, so tests cannot be trusted.`);
    for (const file of missing) {
      await applyChange(this.base, { path: file, content: await this.fetchFile(file) });
    }
  }

  container(dir, home, command, network) {
    return runInContainer({ dir, home, command, network, image: this.image, timeout: this.timeout });
  }

  // Runs work in a throwaway copy of the repository and the setup caches
  async inCopy(work) {
    const root = await fs.mkdtemp(path.join(this.root, 'candidate-'));
    const dir = path.join(root, 'work');
    const home = path.join(root, 'home');
    try {
      await fs.cp(this.base, dir, { recursive: true, verbatimSymlinks: true });
      await fs.cp(this.home, home, { recursive: true, verbatimSymlinks: true });
      return await work(dir, home);
    } finally {
      await remove(root);
    }
  }

  /** Formats the changed files, then tests exactly what would be committed. */
  async verify(changes) {
    let formatted = changes;
    if (this.formatCommand && changes.length) {
      const result = await this.inCopy(async (dir, home) => {
        for (const change of changes) await applyChange(dir, change);
        const run = await this.container(dir, home, this.formatCommand, false);
        if (run.ok) formatted = await Promise.all(changes.map(change => readBack(dir, change)));
        return run;
      });
      if (!result.ok) return { ...result, stage: 'format', output: `format-command failed:\n${result.output}` };
    }
    // A fresh copy: other files the formatter touched are not committed
    const result = !this.testCommand ? { ok: true, timedOut: false, output: '' } : await this.inCopy(async (dir, home) => {
      for (const change of formatted) await applyChange(dir, change);
      return this.container(dir, home, this.testCommand, false);
    });
    return { ...result, changes: formatted };
  }

  /** The output of a command run on the unchanged code, without network. */
  scan(command) {
    return this.inCopy((dir, home) => this.container(dir, home, command, false));
  }

  /** Keeps committed changes, so that the next step is tested on top of them. */
  async accept(changes) {
    for (const change of changes) await applyChange(this.base, change);
  }

  async cleanup() {
    if (this.root) await remove(this.root);
  }
}

module.exports = { Sandbox, applyChange };
