import { BOT_COLORS, type BotInput } from './bots';

/**
 * A bot's role in its team (docs/bots.md, section 21): a label and a starting job. Only Team lead is more: the team's
 * record points at it, one for each team (electron/services/bots/teams.ts). The role's name is written into the bot's
 * `title`, so the phone, Discord and All settings show it with no change of their own.
 */
export const BOT_ROLE_IDS = ['lead', 'reviewer', 'tester', 'writer', 'researcher', 'builder', 'teammate'] as const;
export type BotRoleId = typeof BOT_ROLE_IDS[number];
export type RoleEngine = 'claude' | 'codex' | 'gemini';
export interface BotRole {
  id: BotRoleId; /** As the page and the bot's `title` say it. */ name: string; /** What it does, in plain words, under its name in Add a bot. */ what: string;
  /** The name a new bot of this role is offered, and the agent it is offered when that agent is used on this computer (Claude Code for Writer and Researcher, not the mock-up's Gemini CLI: a Gemini CLI bot has no chat in Trace, the owner's decision). */ botName: string; engine: RoleEngine;
  /** Its job to begin with: the bot's instructions, for the person to rewrite under About. */ instructions: string;
  /** Things to ask it, for its chat on the page (a later stage). */ asks: readonly string[];
}
/** The role a bot has until the person gives it another: every bot made before teams, and one started blank. */
export const DEFAULT_ROLE: BotRoleId = 'teammate'; export const LEAD_ROLE: BotRoleId = 'lead';
export const BOT_ROLES: readonly BotRole[] = [
  { id: 'lead', name: 'Team lead', what: 'Briefs you each morning and hands work to the right bot', botName: 'Scout', engine: 'claude',
    instructions: 'You lead this team. Each morning, look over the project and tell me what needs me.\nWhen I ask the team for something, decide who should do it and hand it over.\nKeep it short.', asks: ['What needs me today?', 'What is everyone working on?', 'Plan this week'] },
  { id: 'reviewer', name: 'Reviewer', what: 'Reads every change and says what is wrong with it', botName: 'Vera', engine: 'codex',
    instructions: 'Review every pull request before I see it.\nReport only what you traced in the code, most serious first.\nNever approve a version bump without its release note.', asks: ['Review the latest change', 'What did you find last time?'] },
  { id: 'tester', name: 'Tester', what: 'Runs the checks and tells you what failed and why', botName: 'Tess', engine: 'claude',
    instructions: 'Run the build, the unit tests and the smoke tests when asked or when a change lands.\nSay whether a failure is real or the machine being slow, with the evidence.', asks: ['Run every check on the latest change', 'Did anything fail overnight?'] },
  { id: 'writer', name: 'Writer', what: 'Writes release notes, help pages and replies in plain words', botName: 'Quill', engine: 'claude',
    instructions: 'Write for someone who does not read code.\nLead with what the person will notice.', asks: ['Draft the release note', 'Explain the last change in plain words'] },
  { id: 'researcher', name: 'Researcher', what: 'Looks things up and comes back with sources', botName: 'Rhea', engine: 'claude',
    instructions: 'Answer questions with sources.\nSay plainly what you could not find.', asks: ['Look this up and give me sources', 'Compare the two options'] },
  { id: 'builder', name: 'Builder', what: 'Makes the change, with tests, on its own branch', botName: 'Bram', engine: 'claude',
    instructions: 'Make the smallest change that fully fixes the problem, with a test.\nWork on a branch and never merge by yourself.', asks: ['Fix the top open issue', 'Make this change on a branch'] },
  { id: 'teammate', name: 'Teammate', what: 'Start blank and write its job yourself', botName: 'Nova', engine: 'claude',
    instructions: 'Describe this bot’s job here.', asks: ['What can you do?', 'What are you working on?'] },
];
/** Names offered when a role's own is taken in the team. */
export const SPARE_NAMES: readonly string[] = ['Ada', 'Milo', 'Iris', 'Otto', 'Lena', 'Hugo', 'Mira', 'Felix', 'Nell', 'Arlo'];
/** A role by its id; Teammate for one this Trace does not know (a later Trace's). */
export const botRole = (id: string | undefined): BotRole => BOT_ROLES.find((role) => role.id === id) ?? BOT_ROLES[BOT_ROLES.length - 1];
/** "the reviewer", "a teammate": a role inside a sentence. */
export const roleWords = (id: string | undefined) => { const role = botRole(id); return role.id === 'teammate' ? 'a teammate' : `the ${role.name.toLowerCase()}`; };
/** A name as teams compare it: two bots of one team may not differ only by case or the spaces around. */
export const nameKey = (name: string) => name.trim().toLowerCase();
/** The first of `wanted` and the spare names that no bot of the team has; '' when every one is taken. */
export const freeName = (wanted: string, taken: readonly string[]) => { const used = new Set(taken.map(nameKey)); return [wanted, ...SPARE_NAMES].find((name) => name.trim() && !used.has(nameKey(name))) ?? ''; };
/** The roles Add a bot offers: every one, but Team lead only while the team has none. */
export const rolesOffered = (hasLead: boolean) => BOT_ROLES.filter((role) => role.id !== 'lead' || !hasLead);
/** The role chosen as Add a bot opens: the first offered that no bot of the team has, else Teammate. */
export const firstRoleLacking = (roles: readonly string[], hasLead: boolean) => { const offered = rolesOffered(hasLead); return (offered.find((role) => !roles.includes(role.id)) ?? offered[offered.length - 1]).id; };
/** The first of BOT_COLORS no bot of the team has, so new bots are told apart; round again once all are used. */
export const freeColor = (taken: readonly string[]) => BOT_COLORS.find((color) => !taken.map((item) => item.toLowerCase()).includes(color)) ?? BOT_COLORS[taken.length % BOT_COLORS.length];
/**
 * A new bot of a role, as the host saves it: the role's name as its title and its job as its instructions, in the team's
 * folder, at Ask for its chat and its routines, with the limits a new bot gets and the agent's default model.
 */
export function roleBot(id: BotRoleId, fields: { name: string; engine: RoleEngine; directory: string; color: string }): BotInput {
  const role = botRole(id);
  return { name: fields.name.trim(), title: role.name, avatar: { kind: 'initial', color: fields.color }, engine: { engine: fields.engine, model: '' }, folder: { kind: 'project', directory: fields.directory },
    instructions: role.instructions, facts: [], skills: [], apps: [], permissions: 'ask', routineLevel: 'ask', budgets: { runsPerDay: 24, minutesPerRun: 30 } };
}
