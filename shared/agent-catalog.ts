import type { AgentDefinition } from './agent-definition';
import { HERMES_MODEL_ARG } from './hermes';

/**
 * Ready-made agents (Settings → Agents → Add an agent → Ready-made; docs/custom-agents.md): definitions Trace ships for agents it was
 * checked against, so one click adds one. Saving still shows the native confirmation that names the exact command, as for
 * any definition, and the host finds the program (`CustomAgents.addReady`).
 */
export interface ReadyAgent {
  definition: AgentDefinition;
  /** One line on the Agents page. */
  about: string;
  /** What to do when the program is not found. */
  install: string;
  /** Where its installer puts the program on Windows when PATH does not have it yet: path parts under an environment variable. */
  windowsDefault?: { variable: string; parts: string[] };
}

/**
 * Hermes Agent (Nous Research), as checked with 0.23.6 on Windows (2026-12-06):
 * - Terminal: `hermes chat --cli`, the classic prompt_toolkit REPL, which draws cleanly in a PTY and reports OSC 7501
 *   program status (working, done, blocked) by default, read for Needs you and Done (`status.osc`). It takes `-q` for a
 *   first request (on a terminal it starts the session with it), `--resume <id>` and `--yolo`. It asks before no file
 *   edit at any level (only its own "smart" approval of risky commands), so only Full access changes it: `--yolo`.
 * - Chat and Round Tables: `hermes acp`. Its modes: default (asks before edits), accept_edits, dont_ask. Its models come
 *   from session/new (provider:model ids such as nous:openai/gpt-5.5); its terminal takes the same id with `-m`
 *   (HERMES_MODEL_ARG), so both list what ACP offers.
 * - Its `sessions list` prints the ID last, which Trace's conversation list does not read, so the ID is typed.
 */
const HERMES: ReadyAgent = {
  definition: {
    schema: 1, id: 'hermes', name: 'Hermes Agent', color: '#d4a64a',
    program: { command: 'hermes', args: ['chat', '--cli'] },
    version: { args: ['--version'] },
    models: { arg: [...HERMES_MODEL_ARG] },
    permissions: { ask: [], edits: [], full: ['--yolo'] },
    resume: { args: ['--resume', '{id}'] },
    firstRequest: { args: ['-q', '{prompt}'] },
    status: { osc: true },
    acp: { args: ['acp'], modes: { ask: 'default', edits: 'accept_edits', full: 'dont_ask' } },
  },
  about: 'Nous Research’s agent: one sign-in for Claude, GPT, Gemini and other models. Terminal and chat channels, and Round Table seats.',
  install: 'Install Hermes Agent, check that hermes runs in a new terminal, then choose Add again.',
  windowsDefault: { variable: 'LOCALAPPDATA', parts: ['hermes', 'bin', 'hermes.exe'] },
};

export const READY_AGENTS: readonly ReadyAgent[] = [HERMES];
export const readyAgent = (id: string) => READY_AGENTS.find((agent) => agent.definition.id === id) ?? null;
