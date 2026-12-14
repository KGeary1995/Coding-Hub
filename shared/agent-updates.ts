import type { CLIEngine } from './types';

/**
 * Trace keeps the agents' CLIs up to date by itself (electron/services/cli/agent-updates.ts; Settings → Agents). One
 * line per agent: what the last check found. `never`: not checked yet; `checking`: a check runs now; `waiting`: a channel
 * or bot run of it was running, so it was left for the next check; `off`: switched off on this computer.
 */
export type AgentUpdateState = 'never' | 'checking' | 'updated' | 'current' | 'failed' | 'skipped' | 'waiting' | 'missing' | 'off';
export interface AgentUpdateLine { engine: CLIEngine; state: AgentUpdateState; version: string | null; at: string | null; to?: string; reason?: string }
/** `automatic`: the setting (on unless false); `test`: a test's Trace, where nothing is ever updated. */
export interface AgentUpdateStatus { automatic: boolean; checking: boolean; test: boolean; agents: AgentUpdateLine[] }

/** The version in a CLI's `--version` line ("2.1.339 (Claude Code)", "codex-cli 0.177.4"), or null. */
export function shortVersion(line: string | null | undefined): string | null { return /\d+\.\d+\.\d+(?:[-+][\w.-]+)?/.exec(line ?? '')?.[0] ?? null; }

/** What an agent's line says, in plain words; `when` says a time ("at 14:05"). */
export function updateWords(line: AgentUpdateLine, when: (iso: string) => string): string {
  const at = line.at ? when(line.at) : '';
  switch (line.state) {
    case 'checking': return 'Checking for an update…';
    case 'updated': return `Updated to ${line.to ?? line.version ?? 'the latest version'} ${at}`.trim();
    case 'current': return `Up to date, checked ${at}`.trim();
    case 'failed': return `Couldn't update: ${line.reason ?? 'something went wrong'}. Trace tries again at the next check.`;
    case 'skipped': return `Not updated automatically: ${line.reason ?? 'Trace can’t tell how it was installed'}.`;
    case 'waiting': return 'Not updated yet: a channel or bot was using it. Trace tries again soon.';
    case 'missing': return 'Not installed on this computer.';
    case 'off': return 'Not checked: switched off on this computer.';
    default: return 'Not checked yet.';
  }
}
