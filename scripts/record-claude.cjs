// Records the Claude Code replay fixtures (electron/services/chat/claude-replay.test.ts) from the real CLI: it must be
// installed and signed in. A few short haiku replies.
const { spawnSync } = require('node:child_process');
const result = spawnSync('npx', ['vitest', 'run', 'electron/services/chat/claude-replay.test.ts', '-t', 'recording'], { stdio: 'inherit', shell: process.platform === 'win32', env: { ...process.env, CLAUDE_RECORD: '1' } });
process.exit(result.status ?? 1);
