import type { PermissionLevel, SeatEngine } from './types';

/** What each level means for each agent, in the person's words (tooltips and the settings note). */
/** `chat`: a chat channel's (a Gemini chat differs from its terminal: see GEMINI_MODE in gemini-stream.ts). */
/** `name`: a custom agent's (its chat, phase 2: Trace answers what it asks, and asks for the mode its definition names). */
export function permissionHelp(engine: SeatEngine, level: PermissionLevel, chat = false, name = 'The agent') {
  if (engine === 'custom') return (level === 'ask' ? `${name} only reads: Trace says no to any file change it asks for, and asks you before its commands.` : level === 'edits' ? `Trace lets ${name} change files without asking you; it asks you before its commands.` : `${name} never asks: Trace allows whatever it would ask about. Use it only for work you trust.`) + ' What it does without asking at all is its own mode’s to say. A running chat changes from its next message.';
  // Ask is read-only for Gemini (plan mode, the owner's decision of 2026-11-24), in a chat and in a terminal.
  if (engine === 'gemini' && chat) return (level === 'ask' ? 'Gemini only reads: it answers and plans, but does not change your files.' : level === 'edits' ? 'Gemini edits files in the project without asking, and Trace lets it run safe commands (looking at the project, its tests and build) unless Settings → Agents turns that off; it asks before other commands.' : 'Gemini never asks: Trace allows whatever it would ask about. Use it only for work you trust.') + ' A running Gemini chat changes from its next message.';
  if (engine === 'gemini') return level === 'ask' ? 'Gemini only reads: it answers and plans, but does not change your files.' : level === 'edits' ? 'Gemini edits files in the project without asking; it asks before commands.' : 'Gemini never asks: any command, any file (its own blocked-command list still applies). Use it only for work you trust.';
  const when = engine === 'codex' ? ' A running Codex chat changes from its next message.' : '';
  // Accurate for both cases: started at Ask, the CLI's own settings apply; switched to Ask later, its plain default does.
  if (level === 'ask') return (engine === 'claude' ? 'Claude asks before edits and commands. A channel started at Ask follows Claude’s own permission settings; one switched to Ask while running uses Claude’s plain default.' : 'Codex asks when it needs to and writes only in the project. A channel started at Ask follows Codex’s own settings; one switched to Ask while running uses that default.') + when;
  // Claude Code's auto mode (checked with 2.1.335: a command and a new file ran without asking). Other agents never reach here at Auto (levelFor).
  if (level === 'auto') return 'Claude decides: it does routine work without asking and asks you about anything risky (Claude Code’s own Auto mode). If Claude’s settings turn Auto off, it asks as usual.';
  if (level === 'edits') return (engine === 'claude' ? 'Claude edits files and runs safe commands (looking at the project, its tests and build) without asking; it asks before anything else.' : 'Codex edits and runs commands in the project without asking; it asks before anything outside it.') + when;
  return engine === 'claude' ? 'Claude never asks: any command, any file. Use it only for work you trust.' : 'Codex never asks and runs without a sandbox: any command, any file. Use it only for work you trust. In a running chat Trace allows what Codex asks at once; its own sandbox goes from its next reply.';
}
