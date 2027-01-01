const fs = require('fs').promises;
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { Sandbox, applyChange } = require('../sandbox');

const IMAGE = 'node:24-slim';

function dockerAvailable() {
  try {
    execFileSync('docker', ['image', 'inspect', IMAGE], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const temp = () => fs.mkdtemp(path.join(os.tmpdir(), 'cc-test-'));

describe('applyChange', () => {
  it('refuses to write through a symlink', async () => {
    const dir = await temp();
    const outside = await temp();
    await fs.symlink(outside, path.join(dir, 'link'));
    await expect(applyChange(dir, { path: 'link/x', content: '1' })).rejects.toThrow('symlink');
    await expect(fs.readdir(outside)).resolves.toEqual([]);
  });
});

// These run real containers and are skipped where the image is not present
(dockerAvailable() ? describe : describe.skip)('Sandbox', () => {
  let sandbox;

  const archive = async files => {
    const source = await temp();
    await fs.mkdir(path.join(source, 'repo-abc'));
    for (const [name, content] of Object.entries(files)) {
      await fs.writeFile(path.join(source, 'repo-abc', name), content);
    }
    execFileSync('tar', ['-czf', path.join(source, 'a.tar.gz'), '-C', source, 'repo-abc']);
    return fs.readFile(path.join(source, 'a.tar.gz'));
  };

  const create = async (files, testCommand, extra = {}) => {
    const data = await archive(files);
    sandbox = new Sandbox({ testCommand, image: IMAGE, timeout: 60000, fetchArchive: async () => data, ...extra });
    // The image is already present, so no registry is needed
    await sandbox.prepare();
    return sandbox;
  };

  afterEach(async () => sandbox?.cleanup());

  it('judges a change by the test command and leaves the base untouched', async () => {
    await create({ 'value.txt': 'old\n' }, 'grep -q new value.txt', { setupCommand: 'echo ok > installed.txt' });
    expect(sandbox.baseline.ok).toBe(false);
    await expect(sandbox.verify([{ path: 'value.txt', content: 'new\n' }])).resolves.toMatchObject({ ok: true });
    await expect(sandbox.verify([])).resolves.toMatchObject({ ok: false });
  }, 120000);

  it('gives candidate code no network and none of the secrets', async () => {
    process.env['INPUT_ANTHROPIC-API-KEY'] = 'super-secret-value';
    await create({ 'a.js': '' }, 'env; node -e "fetch(\'https://example.com\').then(()=>console.log(\'ONLINE\'),()=>console.log(\'OFFLINE\'))"');
    expect(sandbox.baseline.output).toContain('OFFLINE');
    expect(sandbox.baseline.output).not.toContain('super-secret-value');
    delete process.env['INPUT_ANTHROPIC-API-KEY'];
  }, 120000);

  it('keeps what setup put in HOME, and restores files the archive lacks', async () => {
    await create({ 'a.js': '' }, 'test -f "$HOME/dep" && grep -q hidden tests.txt', {
      setupCommand: 'touch "$HOME/dep"',
      files: ['a.js', 'tests.txt'],
      fetchFile: async () => Buffer.from('hidden\n')
    });
    expect(sandbox.baseline.ok).toBe(true);
  }, 120000);

  it('survives huge output and read-only directories', async () => {
    await create({ 'a.js': '' }, 'mkdir ro && touch ro/x && chmod 500 ro && head -c 40000000 /dev/zero | tr "\\0" a');
    expect(sandbox.baseline.ok).toBe(true);
    expect(sandbox.baseline.output.length).toBeLessThanOrEqual(6000);
    expect(execFileSync('docker', ['ps', '-q']).toString().trim()).toBe('');
  }, 120000);

  it('formats changed files before testing, and returns what the formatter wrote', async () => {
    await create({ 'a.txt': 'x\n' }, 'grep -q UPPER a.txt', { formatCommand: 'tr a-z A-Z < a.txt > t && mv t a.txt' });
    const result = await sandbox.verify([{ path: 'a.txt', content: 'upper\n' }]);
    expect(result).toMatchObject({ ok: true, changes: [{ path: 'a.txt', content: 'UPPER\n' }] });
  }, 120000);

  it('does not count files the formatter wrote but that are not committed', async () => {
    await create({ 'a.txt': 'x\n' }, 'test -f generated', { formatCommand: 'touch generated' });
    await expect(sandbox.verify([{ path: 'a.txt', content: 'y\n' }])).resolves.toMatchObject({ ok: false });
  }, 120000);

  it('refuses a file the formatter replaced with a pipe', async () => {
    await create({ 'a.txt': 'x\n' }, 'true', { formatCommand: 'rm a.txt && mkfifo a.txt' });
    await expect(sandbox.verify([{ path: 'a.txt', content: 'y\n' }])).rejects.toThrow('not a normal file');
  }, 120000);

  it('builds later steps on accepted changes', async () => {
    await create({ 'a.txt': 'x\n' }, 'grep -q one a.txt && grep -q two b.txt');
    await sandbox.accept([{ path: 'a.txt', content: 'one\n' }]);
    await expect(sandbox.verify([{ path: 'b.txt', content: 'two\n' }])).resolves.toMatchObject({ ok: true });
    await expect(sandbox.scan('cat a.txt')).resolves.toMatchObject({ output: 'one\n' });
  }, 120000);

  it('stops a test that runs too long', async () => {
    await create({ 'a.js': '' }, 'true');
    sandbox.testCommand = 'sleep 300';
    sandbox.timeout = 5000;
    await expect(sandbox.verify([])).resolves.toMatchObject({ ok: false, timedOut: true });
    expect(execFileSync('docker', ['ps', '-q']).toString().trim()).toBe('');
  }, 120000);
});
