/** Real local Docker and PTY. The fixture never signs in or sends a model request. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const pty = require('node-pty');
const { agentSandbox, sandboxBusy } = require('../dist-electron/electron/services/cli/agent-sandbox.js');
const { docker, dockerEndpoint, dockerEnvironment } = require('../dist-electron/electron/services/bots/objective-checks.js');

function terminal(sandbox) {
  return new Promise((resolve, reject) => {
    const child = pty.spawn(sandbox.file, [...sandbox.args, '--version'], { env: sandbox.env, cwd: sandbox.cwd, cols: 100, rows: 30 });
    let output = '';
    const timeout = setTimeout(() => { child.kill(); reject(new Error('CLI startup timed out')); }, 30000);
    child.onData(chunk => { output += chunk; });
    child.onExit(({ exitCode }) => { clearTimeout(timeout); if (exitCode || !/\d+\.\d+/.test(output)) reject(new Error(output)); else resolve(); });
  });
}

async function run() {
  const host = ['--host', await dockerEndpoint(false)];
  const cli = (...args) => execFileSync(docker, [...host, ...args], { env: dockerEnvironment(), encoding: 'utf8', windowsHide: true, timeout: 30000 }).trim();
  const cwd = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'trace-sandbox-')));
  const identity = createHash('sha256').update(cwd).digest('hex').slice(0, 24);
  const git = (...args) => execFileSync('git', args, { cwd, windowsHide: true });
  const file = path.join(cwd, 'answer');
  const volumes = new Set();
  const launch = async (engine, action, check, routine) => {
    const volume = 'trace-home-' + engine + '-' + identity;
    if (!volumes.has(volume)) {
      assert.equal(cli('volume', 'ls', '--filter', 'name=' + volume, '-q'), '');
      volumes.add(volume);
    }
    const sandbox = await agentSandbox({ engine, cwd, action, routine }, async detail => detail.includes(volume));
    const index = sandbox.args.indexOf('--workdir');
    const name = sandbox.args[index + 2];
    try {
      assert(sandboxBusy());
      assert.equal(cli('inspect', '--format', '{{.HostConfig.ReadonlyRootfs}}', name), 'true');
      await check(sandbox, (...args) => cli('exec', '--workdir', sandbox.args[index + 1], name, ...args));
    } finally { await sandbox.dispose(); await sandbox.dispose(); }
    assert(!sandboxBusy());
    assert.equal(cli('ps', '-aq', '--filter', 'name=' + name), '');
  };
  try {
    process.env.TRACE_HOST_ONLY = 'fixture';
    git('init', '-q');
    for (const content of ['old', 'committed']) {
      fs.writeFileSync(file, content); git('add', 'answer');
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Test');
    }
    fs.writeFileSync(file, 'staged'); git('add', 'answer'); fs.writeFileSync(file, 'unstaged');
    fs.writeFileSync(path.join(cwd, 'private'), 'untracked');
    await assert.rejects(agentSandbox({ engine: 'codex', cwd, action: 'offline' }, async () => false), { code: 'START_CANCELLED' });
    assert(!sandboxBusy());
    await launch('codex', 'login', async (_, exec) => exec('sh', '-ec', 'test ! -e /tmp/project && touch "$HOME/signed-in-fixture"'));
    for (const engine of ['codex', 'claude', 'gemini']) {
      await launch(engine, 'offline', async (sandbox, exec) => {
        exec('node', '-e', `
          const assert = require('node:assert/strict'), fs = require('node:fs');
          assert.equal(process.getuid(), 1000);
          assert.equal(process.env.TRACE_HOST_ONLY, undefined);
          assert.deepEqual(Object.keys(require('node:os').networkInterfaces()), ['lo']);
          assert.equal(fs.existsSync('private'), false);
          assert.equal(fs.existsSync(process.env.HOME + '/signed-in-fixture'), ${engine === 'codex'});
          assert.equal(fs.readFileSync('answer','utf8'), 'committed');
          fs.writeFileSync('answer', 'sandbox');
        `);
        assert.equal(exec('git', 'rev-list', '--count', 'HEAD'), '1');
        await terminal(sandbox);
      });
      assert.equal(fs.readFileSync(file, 'utf8'), 'unstaged');
      if (engine !== 'gemini') await launch(engine, 'offline', async sandbox => {
        execFileSync(sandbox.file, [...sandbox.args, '--help'], { env: sandbox.env, cwd: sandbox.cwd, timeout: 20000, windowsHide: true, input: '' });
      }, { name: 'Fixture', minutes: 1, level: 'ask', model: '' });
    }
    console.log('PASS: Docker PTYs, bot arguments, isolated homes, committed snapshot, offline network, cancellation and cleanup.');
  } finally {
    for (const volume of volumes) if (cli('volume', 'ls', '--filter', 'label=trace.agent-home=' + identity, '-q').split(/\r?\n/).includes(volume)) cli('volume', 'rm', volume);
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}
// Windows PTY handles can keep Node alive after all three onExit callbacks and Docker cleanup.
run().then(() => { if (process.platform === 'win32') process.exit(0); }, error => { console.error(error.message); process.exit(1); });
