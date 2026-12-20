// Stand-in Claude Code and Codex for bots' chats (scripts/fixtures/bot-chat-cli.cjs) on a PATH of their own, and the bot
// the smokes save: shared by the desktop smoke's bot-chat part (bot-chat-smoke.cjs) and remote-smoke.cjs.
const { mkdir, readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'bot-chat-cli.cjs');
/** Writes `claude` and `codex` into `bin` as the stand-in, each told which it is; on Windows as npm installs them (a .cmd shim beside the package). */
async function botChatClis(bin) {
  await mkdir(bin, { recursive: true });
  for (const engine of ['claude', 'codex']) {
    const wrapper = `process.env.BOT_CHAT_ENGINE = ${JSON.stringify(engine)}; require(${JSON.stringify(FIXTURE)});`;
    if (process.platform === 'win32') {
      const packageRoot = path.join(bin, 'node_modules', ...(engine === 'claude' ? '@anthropic-ai/claude-code' : '@openai/codex').split('/'));
      await mkdir(packageRoot, { recursive: true }); await writeFile(path.join(packageRoot, 'package.json'), JSON.stringify({ bin: { [engine]: 'fixture.cjs' } }));
      await writeFile(path.join(packageRoot, 'fixture.cjs'), wrapper); await writeFile(path.join(bin, engine + '.cmd'), '@echo off\r\n');
    } else await writeFile(path.join(bin, engine), '#!/usr/bin/env node\n' + wrapper, { mode: 0o755 });
  }
}
/** What the stand-in noted: each start (resumed or not), message, interrupt and answer, as JSON lines in BOT_CHAT_LOG. */
const botChatLog = async (file) => (await readFile(file, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
/** A bot that asks before it edits (Ask), with a folder of its own. */
const chatBot = (name, engine = 'claude') => ({ name, title: '', avatar: { kind: 'initial', color: '#4f8cff' }, engine: { engine, model: '' }, folder: { kind: 'own' }, instructions: 'BOT-CHAT-RULE: answer briefly.', facts: [], skills: [], apps: [], permissions: 'ask', routineLevel: 'ask', budgets: { runsPerDay: 24, minutesPerRun: 30 } });
module.exports = { botChatClis, botChatLog, chatBot };
