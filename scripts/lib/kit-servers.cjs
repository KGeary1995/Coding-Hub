const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { removeFolder } = require('./cleanup.cjs');

/**
 * Trace's MCP server scripts as a smoke test starts them: the built ones, then a kit's copy of them (kit.ts
 * ensureServers), which is what a launch names on Windows. The copy is in a temporary folder outside this repository,
 * so nothing it loads can come from here: a file the copy lacks fails the test.
 */
async function eachServers(run) {
  const hub = path.resolve(__dirname, '../../dist-electron/electron/services/hub');
  await run({ memory: path.join(hub, 'memory-server.js'), channels: path.join(hub, 'channel-server.js') }, 'the built scripts');
  const kit = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'trace-kit-servers-')));
  try { await run(require('../../dist-electron/electron/services/runner/kit.js').ensureServers(kit, path.resolve(__dirname, '../..')), 'a kit\'s copy'); }
  finally { await removeFolder(kit); }
}

module.exports = { eachServers };
