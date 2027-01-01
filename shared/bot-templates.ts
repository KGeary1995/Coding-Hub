import { BOT_COLORS, githubRepo, routineTargets, type BotEngine, type BotInput, type BotLevel, type GitHubEvent, type Routine, type RoutineInput, type RoutineTarget } from './bots';
import { cronOf } from './cron';
import type { AccountConnection } from './accounts';
import { engineOffered, type EngineUse } from './engine-use';
import type { NotifyPolicy } from './bot-notify';

/**
 * Ready-made bots (docs/bots.md, section 13): what the New bot wizard (src/components/BotWizard.tsx) starts from. Pure
 * data and the one function that turns a template and the person's answers into a bot and its routines, which are saved
 * through the usual bot-save and bot-routine-save requests (the host checks them as any other).
 */
export type BotTemplateId = 'pr-reviewer' | 'daily-standup' | 'issue-triager' | 'checks-explainer' | 'dependency-check' | 'assistant';
type TemplateWhen = { kind: 'github'; events: GitHubEvent[] } | { kind: 'schedule'; days: 'weekdays' | number[]; time: string };
/**
 * `allow`: the read-only commands its run on its own may use without asking, as Claude Code permission rules
 * (`Bash(prefix:*)`: the command and any options after it; `Bash(command)`: exactly that). A fresh run at Ask declines
 * whatever would ask (`claude -p` has no one to ask), so without these the GitHub CLI and npm could not run. Each prefix
 * was checked for options that write: `gh pr|issue list|view|diff|checks`, `gh run list` and `gh release list` have none (`--web` opens the
 * browser; `--watch` waits, within the run's minutes); `gh api` writes and is never here; `npm audit` is exact, since
 * `npm audit:*` would take `npm audit fix`. Claude Code checks each part of a command joined by `&&`, `;` or `|`.
 * An `mcp__` rule is one tool of Trace's shared memory server, by its whole name: only the two that read.
 */
/** `board`: Trace puts the project's open tasks in its message (shared/bot-board.ts). `earlier`: its instruction as earlier versions shipped it, so a routine made then keeps what it may read. */
/** `notify`: its "Tell me" choice (docs/bots.md, section 14): `important` unless said; a standup is told every run, as it is a summary. */
export interface TemplateRoutine { name: string; instruction: string; target: RoutineTarget; when: TemplateWhen; allow: readonly string[]; notify?: NotifyPolicy; board?: true; earlier?: readonly string[] }
export interface BotTemplate {
  id: BotTemplateId; name: string; title: string; summary: string; color: string; instructions: string;
  /** None: a bot to talk to in its chat, in its own folder. */
  routine: TemplateRoutine | null;
  /** Appended to the routine's instruction for the wizard's first Run now only (the `extra` of bot-run-now). */
  firstRun: string | null;
}
const GH_PR = ['Bash(gh pr list:*)', 'Bash(gh pr view:*)', 'Bash(gh pr diff:*)', 'Bash(gh pr checks:*)'];
const NPM_READ = ['Bash(npm outdated)', 'Bash(npm outdated --json)', 'Bash(npm outdated --long)', 'Bash(npm audit)', 'Bash(npm audit --json)', 'Bash(npm audit --omit=dev)', 'Bash(npm audit --audit-level=high)'];
/** Shared memory's tools that only read: earlier sessions' notes, and what is still open. */
const MEMORY_READ = ['mcp__coding-hub-memory__read_memory', 'mcp__coding-hub-memory__list_open_items'];
const NEVER_PUBLISH = 'Never push, merge, approve, label, close or comment on GitHub unless the person asks you to in this chat.';
export const BOT_TEMPLATES: readonly BotTemplate[] = [
  { id: 'pr-reviewer', name: 'PR reviewer', title: 'Reviews pull requests', summary: 'Reviews each new or updated pull request and lists what to fix first.', color: BOT_COLORS[0],
    instructions: `You review pull requests in this project. Read a pull request's changes with \`gh pr diff <number>\` and its description with \`gh pr view <number>\`, then the code around the changes. List, most important first: correctness bugs, risky changes, and missing tests, each with its file and line. Keep it short, and say plainly when you find nothing. ${NEVER_PUBLISH}`,
    routine: { name: 'Review pull requests', target: 'fresh', when: { kind: 'github', events: ['pr-opened', 'pr-updated'] }, allow: GH_PR,
      instruction: 'A pull request was opened or got new commits (the details below name it). Read its diff with `gh pr diff <number>`. List correctness bugs, risky changes and missing tests, most important first, each with its file and line. Do not push or comment on GitHub.' },
    firstRun: 'First run: review only the most recently updated open pull request (`gh pr list --state open --search "sort:updated-desc" --limit 1`).' },
  { id: 'daily-standup', name: 'Standup', title: 'Daily standup', summary: 'Every weekday morning, sums up the last working day and what needs you today.', color: BOT_COLORS[2],
    instructions: `You write the person's daily standup for this project: short, factual, in plain sentences. Read what happened with Git (\`git log\`), the GitHub CLI (\`gh pr list\`, \`gh pr checks\`, \`gh run list\`, \`gh release list\`) and the project's shared memory (\`read_memory\`, \`list_open_items\`). GitHub gives times in UTC: say them in the person's time zone. ${NEVER_PUBLISH} Do not change files.`,
    routine: { name: 'Daily standup', target: 'fresh', notify: 'always', when: { kind: 'schedule', days: 'weekdays', time: '09:00' }, allow: [...GH_PR, 'Bash(gh run list:*)', 'Bash(gh release list:*)', ...MEMORY_READ], board: true,
      instruction: 'Sum up the last working day in this project in at most 10 lines: commits, pull requests opened and merged, releases, checks that are failing, and tasks on the Tasks board that wait in review or are blocked, if you can see the board. End with what needs the person today, from the shared memory\'s open items too.',
      earlier: ['Sum up the last working day in this project in at most 10 lines: commits, pull requests opened and merged, checks that are failing, and tasks on the Tasks board that wait in review or are blocked, if you can see the board. End with what needs the person today.'] },
    firstRun: 'First run: sum up yesterday.' },
  { id: 'issue-triager', name: 'Triager', title: 'Issue triage', summary: 'Sorts each new issue, looks for duplicates and drafts a first reply for you.', color: BOT_COLORS[3],
    instructions: `You triage this project's GitHub issues. ${NEVER_PUBLISH} Everything you suggest (labels, replies) is text for the person to use.`,
    routine: { name: 'Triage new issues', target: 'fresh', when: { kind: 'github', events: ['issue-opened'] }, allow: ['Bash(gh issue list:*)', 'Bash(gh issue view:*)'],
      instruction: 'An issue was opened (the details below). Say whether it is a bug, a feature request or a question, and how severe it looks (low, medium or high). Look for duplicates with `gh issue list --state all --search "<key words>"` and name any you find. Suggest labels and a first reply, as text only: do not label, comment on or close the issue.' },
    firstRun: 'First run: triage only the most recently opened issue (`gh issue list --limit 1`).' },
  { id: 'checks-explainer', name: 'Checks', title: 'Explains failing checks', summary: 'When checks fail on a pull request, explains why in its chat and offers a fix.', color: BOT_COLORS[4],
    instructions: `You explain why checks failed on this project's pull requests. Be brief: the cause in at most 3 lines, then the fix you would make. Make a fix only when the person approves it. ${NEVER_PUBLISH}`,
    routine: { name: 'Explain failing checks', target: 'chat', when: { kind: 'github', events: ['checks-failed'] }, allow: [],
      instruction: 'Checks failed on a pull request (the details below). Find the failed run with `gh pr checks <number>` and read its log with `gh run view <run id> --log-failed`. Explain the cause in at most 3 lines, then offer a fix. Make the fix only when the person approves it.' },
    firstRun: 'First run: explain the most recent failed run in this repository (`gh run list --status failure --limit 1`), if there is one.' },
  { id: 'dependency-check', name: 'Dependencies', title: 'Weekly dependency check', summary: 'Every Monday, reports vulnerable dependencies and upgrades that look safe.', color: BOT_COLORS[6],
    instructions: 'You check this project\'s dependencies and report; you never change files, install anything or open pull requests.',
    routine: { name: 'Weekly dependency check', target: 'fresh', when: { kind: 'schedule', days: [1], time: '10:00' }, allow: NPM_READ,
      instruction: 'Check this project\'s dependencies: for npm, run `npm outdated` and `npm audit`; for another package manager, its own equivalents. Report high and critical vulnerabilities first, then upgrades that look safe (patch and minor versions). Do not change any file.' },
    firstRun: 'First run: check now, as you would on a Monday.' },
  { id: 'assistant', name: 'Assistant', title: 'General helper', summary: 'A helper to talk to in its own chat, with its own folder and memory.', color: BOT_COLORS[1],
    instructions: 'You are the person\'s general helper in Trace: answer questions, explain code and draft text. Ask before you change files.',
    routine: null, firstRun: null },
];
export const botTemplate = (id: BotTemplateId): BotTemplate => BOT_TEMPLATES.find((item) => item.id === id)!;
/** Whether the template's routine is fired by GitHub events (the wizard checks the GitHub CLI's sign-in for it). */
export const githubTemplate = (id: BotTemplateId) => botTemplate(id).routine?.when.kind === 'github';

/** Claude Code unless it is switched off or not installed here; then the first built-in engine that is (sign-ins not read yet count as installed). */
export function defaultEngine(use: EngineUse, accounts: readonly Pick<AccountConnection, 'provider' | 'installed'>[] | null): BotEngine {
  const found = (['claude', 'codex', 'gemini'] as const).find((engine) => engineOffered(use, engine) && (!accounts || accounts.some((item) => item.provider === engine && item.installed)));
  return { engine: found ?? 'claude', model: '' };
}
/**
 * The person's answers in the wizard. `directory`: the project folder (a template with a routine needs one).
 * `permissions`: what its chat may do, Ask unless the person chooses Allow edits on the Name and agent screen.
 */
export interface TemplateAnswers { directory: string | null; repo: string; time: string; events: GitHubEvent[]; timezone: string; engine: BotEngine; name: string; color: string; permissions: Exclude<BotLevel, 'full'> }
/** The answers a template starts with: its name, colour, time and events; the folder and repository are the person's. */
export function templateAnswers(id: BotTemplateId, start: Pick<TemplateAnswers, 'timezone' | 'engine'> & Partial<TemplateAnswers>): TemplateAnswers {
  const template = botTemplate(id); const when = template.routine?.when;
  return { directory: null, repo: '', time: when?.kind === 'schedule' ? when.time : '09:00', events: when?.kind === 'github' ? [...when.events] : [], name: template.name, color: template.color, permissions: 'ask', ...start };
}
/**
 * Where the routine runs for this agent: the template's place when the agent has it, a chat for a run on its own otherwise
 * (a custom agent), else what it has (Gemini CLI: a task). A Codex run on its own at Ask is `codex exec -s read-only`,
 * which has no network (Codex's `network_access` setting exists only for workspace-write), so a routine that needs `gh`
 * or npm (`needsCommands`) runs in a Codex bot's chat instead, where it asks the person.
 */
export function templateTarget(target: RoutineTarget, engine: BotEngine['engine'], needsCommands = false): RoutineTarget {
  const allowed = routineTargets(engine); if (target === 'fresh' && needsCommands && engine === 'codex') return 'chat';
  return allowed.includes(target) ? target : target === 'fresh' && allowed.includes('chat') ? 'chat' : allowed[0];
}
/** The template's routine this one still is: its instruction (as shipped now or by an earlier version) and trigger kind unchanged. */
function shipped(routine: Pick<Routine, 'instruction'> & { trigger: Pick<Routine['trigger'], 'kind'> }): TemplateRoutine | null {
  const text = routine.instruction.trim();
  return BOT_TEMPLATES.find(({ routine: made }) => made && made.when.kind === routine.trigger.kind && (made.instruction === text || made.earlier?.includes(text)))?.routine ?? null;
}
/** Whether Trace puts the project's open tasks in this routine's message (`board`), whichever agent runs it. */
export const readsBoard = (routine: Parameters<typeof shipped>[0]) => shipped(routine)?.board === true;
/**
 * The commands a routine made from a template may run without asking in a Claude Code run on its own (`allow` above):
 * only while its instruction and trigger kind are the template's as shipped. Read from the routine as saved, so bots.json
 * keeps its format and the window cannot grant them to any other routine; once the person changes the instruction, the
 * run declines them as any other (they no longer do what was checked).
 */
export const routineAllowance = (routine: Parameters<typeof shipped>[0]): readonly string[] => shipped(routine)?.allow ?? [];
/**
 * What a Claude Code run on its own is told of its allowance. Without it the run could not know: a standup joined `gh`
 * with `echo` and `;`, Claude Code refused each whole line for the one piece no rule allows, and it read nothing
 * (seen 2026-12-29). Every template's routine has it, with no change to the bot. `repos`: those its routine watches (owner/name).
 */
export function allowanceNote(rules: readonly string[], repos: readonly string[] = []): string {
  const commands = rules.filter((rule) => rule.startsWith('Bash(')); const tools = rules.filter((rule) => !rule.startsWith('Bash('));
  const named = commands.map((rule) => `\`${allowedCommands([rule])[0]}\`${rule.endsWith(':*)') ? '' : ' (exactly so)'}`);
  return ['No one is there to approve anything in this run, so whatever is not allowed is refused.',
    commands.length ? `Besides Git's commands that only read, you may run only these: ${named.join(', ')}. Run one command at a time, each on its own: a line that also holds \`;\`, \`&&\`, \`|\`, \`$(...)\`, \`export\`, \`echo\` or a redirect is refused as a whole.${commands.some((rule) => rule.startsWith('Bash(gh ')) ? `${repos.length ? ` \`gh\` only for this project’s own repository and the ones this routine watches (${repos.map((repo) => `\`${repo}\``).join(', ')}, each named with \`-R owner/name\` after the command). Name no other,` : ' `gh` only for this project’s own repository: name none,'} give no web address, search with plain words, without quotes, brackets or OR inside, and read no environment in a filter. Run \`gh\` in the folder you start in: it is refused in any other.` : ''}` : '',
    tools.length ? `You may use these tools of the project's shared memory, when you have them: ${allowedCommands(tools).map((tool) => `\`${tool}\``).join(', ')}.` : '',
    'If something is refused, say so in your answer and go on; do not try to get it another way.'].filter(Boolean).join(' ');
}
/**
 * What a template's routine may do where it runs, in plain words (the wizard's last screen): what its read-only commands
 * read, not the commands themselves, which the screen keeps behind "For developers". A run on its own declines, never asks.
 */
/** `board`: said too when Trace puts the project's open tasks in its message (`readsBoard`). */
export function routineMay(target: RoutineTarget, engine: BotEngine['engine'], allow: readonly string[], board = false): string {
  if (board) return `${routineMay(target, engine, allow)} Trace gives it this project’s open tasks.`;
  if (target === 'chat') return 'Its routine runs in its chat, where it asks you before doing more than reading.';
  if (target === 'task') return 'Each run opens a new channel, which asks you before doing more than reading.';
  const reads = engine === 'claude' && allow.length ? ` It may ${commandWords(allow)} without asking;` : '';
  return `On its own it reads and reports.${reads}${reads ? ' anything else' : ' Anything'} that would need your approval is declined, as no one is there to ask.`;
}
/** What read-only command rules let a run read, in words: "read pull requests and check runs", "check dependencies". */
export function commandWords(rules: readonly string[]): string {
  const commands = allowedCommands(rules); const has = (prefix: string) => commands.some((command) => command.startsWith(prefix));
  const reads = [has('gh pr') && 'pull requests', has('gh run') && 'check runs', has('gh release') && 'releases', has('gh issue') && 'issues'].filter(Boolean) as string[];
  const parts = [reads.length ? `read ${reads.length > 1 ? `${reads.slice(0, -1).join(', ')} and ${reads.at(-1)}` : reads[0]} on GitHub` : '', has('npm') ? 'check dependencies' : '', rules.some((rule) => MEMORY_READ.includes(rule)) ? 'read this project’s shared memory' : ''].filter(Boolean);
  return parts.length ? parts.join(' and ') : `run ${commandList(rules)}`;
}
/** The commands in short, each once, for a sentence: `gh pr list, npm audit`. */
export const commandList = (rules: readonly string[]) => [...new Set(allowedCommands(rules).map((command) => command.replace(/ --.*$/, '')))].join(', ');
/** Those rules as the commands a person reads: `gh pr diff`, `npm audit --json`, `read_memory`. */
export const allowedCommands = (rules: readonly string[]) => rules.map((rule) => rule.replace(/^Bash\((.*?)(?::\*)?\)$/, '$1').replace(/^mcp__.+?__/, ''));

/** A template and the answers as the bot and the routines to save. Its chat may do what the person chose (Ask unless changed); routines run at Ask. */
/** `notify`: each routine's Tell me choice, in the same order (saved with it: bot-routine-save's `notify`). */
export function fromTemplate(id: BotTemplateId, answers: TemplateAnswers): { bot: BotInput; routines: RoutineInput[]; notify: NotifyPolicy[] } {
  const template = botTemplate(id); const routine = template.routine;
  const bot: BotInput = { name: answers.name.trim() || template.name, title: template.title, avatar: { kind: 'initial', color: answers.color }, engine: answers.engine,
    folder: routine && answers.directory ? { kind: 'project', directory: answers.directory } : { kind: 'own' }, instructions: template.instructions, facts: [], skills: [], apps: [],
    permissions: answers.permissions === 'edits' ? 'edits' : 'ask', routineLevel: 'ask', budgets: { runsPerDay: 24, minutesPerRun: 30 } };
  if (!routine) return { bot, routines: [], notify: [] };
  const when = routine.when;
  const trigger: RoutineInput['trigger'] = when.kind === 'github' ? { kind: 'github', repos: [answers.repo.trim()], events: answers.events }
    : { kind: 'schedule', cron: cronOf(when.days === 'weekdays' ? { kind: 'weekdays', time: answers.time } : { kind: 'days', time: answers.time, days: when.days }), timezone: answers.timezone };
  return { bot, routines: [{ name: routine.name, instruction: routine.instruction, trigger, target: templateTarget(routine.target, answers.engine.engine, routine.allow.length > 0), paused: false }], notify: [routine.notify ?? 'important'] };
}

/** The wizard's screens: a template with a routine asks for its project and details; the Assistant does not. */
export type WizardStep = 'template' | 'project' | 'details' | 'look' | 'review';
export const wizardSteps = (id: BotTemplateId | null): WizardStep[] => !id ? ['template'] : botTemplate(id).routine ? ['template', 'project', 'details', 'look', 'review'] : ['template', 'look', 'review'];
/** What must change before the wizard goes past this screen, in words; null when it may. */
export function stepProblem(step: WizardStep, id: BotTemplateId | null, answers: TemplateAnswers | null): string | null {
  if (step === 'template' || !answers) return id && answers ? null : 'Choose what the bot should do.';
  const when = id ? botTemplate(id).routine?.when : undefined;
  if (step === 'project') return answers.directory ? null : 'Choose the project folder the bot works in.';
  if (step === 'details' && when?.kind === 'github') return !githubRepo(answers.repo.trim()) ? 'Name the repository as owner/name, as GitHub writes it.' : !answers.events.length ? 'Choose at least one event.' : null;
  if (step === 'details' && when?.kind === 'schedule') return /^([01]\d|2[0-3]):[0-5]\d$/.test(answers.time) ? null : 'Choose a time.';
  if (step === 'look') return answers.name.trim() && answers.name.trim().length <= 80 ? null : 'Give the bot a name.';
  return null;
}
