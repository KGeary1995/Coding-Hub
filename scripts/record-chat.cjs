// Records the replay fixtures (electron/services/chat/{claude,codex,gemini}-replay.test.ts) from the real CLI: it must be
// installed and signed in. A few short replies each. `record-chat.cjs <agent> [name]`: all of them, or one.
const { spawnSync } = require('node:child_process');
const [agent, name = '1'] = process.argv.slice(2);
if (!['claude', 'codex', 'gemini'].includes(agent)) { console.error('Say which agent: claude, codex or gemini.'); process.exit(1); }
const result = spawnSync('npx', ['vitest', 'run', `electron/services/chat/${agent}-replay.test.ts`, '-t', 'recording (Claude|Codex|Gemini)'], { stdio: 'inherit', shell: process.platform === 'win32', env: { ...process.env, [`${agent.toUpperCase()}_RECORD`]: name } });
process.exit(result.status ?? 1);
