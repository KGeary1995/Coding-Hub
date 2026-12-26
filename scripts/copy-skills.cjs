// Copies the skills Trace gives its agents (skills/, electron/services/hub/skills.ts) into dist-electron, which every
// installer ships: SKILL.md and scripts, without their tests.
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..'); const from = path.join(root, 'skills'); const to = path.join(root, 'dist-electron', 'skills');
fs.rmSync(to, { recursive: true, force: true });
fs.cpSync(from, to, { recursive: true, filter: (file) => !/[\\/](?:tests|__pycache__)(?:[\\/]|$)|\.DS_Store$/.test(path.relative(root, file)) });
