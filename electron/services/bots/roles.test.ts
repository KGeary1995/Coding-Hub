import { describe, expect, it } from 'vitest';
import { BOT_ROLE_IDS, BOT_ROLES, botRole, DEFAULT_ROLE, firstRoleLacking, freeColor, freeName, nameKey, roleBot, rolesOffered, roleWords, SPARE_NAMES } from '../../../shared/bot-roles';
import { BOT_COLORS } from '../../../shared/bots';
import { botInputSchema } from './store';

describe('bot roles', () => {
  it.each(BOT_ROLES.map((role) => [role.id]))('%s makes a bot the host accepts, at Ask, in the team’s folder, with the role’s name as its title', (id) => {
    const role = botRole(id); const made = roleBot(role.id, { name: ` ${role.botName} `, engine: role.engine, directory: '/work/app', color: BOT_COLORS[0] });
    expect(botInputSchema.safeParse(made).success).toBe(true);
    expect(made).toMatchObject({ name: role.botName, title: role.name, folder: { kind: 'project', directory: '/work/app' }, instructions: role.instructions, permissions: 'ask', routineLevel: 'ask', engine: { engine: role.engine, model: '' }, skills: [], facts: [], apps: [] });
    // Its words fit what the host takes and what the page shows: a name, a line of what it does, a job, and things to ask.
    expect(role.name.length).toBeLessThanOrEqual(120); expect(role.what).toBeTruthy(); expect(role.instructions.length).toBeLessThanOrEqual(20_000); expect(role.asks.length).toBeGreaterThan(0);
    for (const engine of ['claude', 'codex', 'gemini'] as const) expect(botInputSchema.safeParse(roleBot(role.id, { name: 'X', engine, directory: '/w', color: BOT_COLORS[1] })).success).toBe(true);
  });
  it('has the seven roles of the approved design, Team lead first and Teammate, the blank one, last', () => {
    expect(BOT_ROLES.map((role) => role.name)).toEqual(['Team lead', 'Reviewer', 'Tester', 'Writer', 'Researcher', 'Builder', 'Teammate']); expect(BOT_ROLES.map((role) => role.id)).toEqual([...BOT_ROLE_IDS]);
    expect(BOT_ROLES.map((role) => [role.botName, role.engine])).toEqual([['Scout', 'claude'], ['Vera', 'codex'], ['Tess', 'claude'], ['Quill', 'claude'], ['Rhea', 'claude'], ['Bram', 'claude'], ['Nova', 'claude']]);
    // No role starts on Gemini CLI: a Gemini CLI bot has no chat in Trace (the owner's decision; the mock-up had Writer and Researcher on it).
    expect(BOT_ROLES.some((role) => role.engine === 'gemini')).toBe(false);
    expect(new Set(BOT_ROLES.map((role) => role.botName)).size).toBe(7); expect(DEFAULT_ROLE).toBe('teammate');
    // A role this Trace does not know (a later Trace's) reads as Teammate.
    expect(botRole('architect').id).toBe('teammate'); expect(botRole(undefined).id).toBe('teammate');
    expect(roleWords('reviewer')).toBe('the reviewer'); expect(roleWords('lead')).toBe('the team lead'); expect(roleWords('teammate')).toBe('a teammate'); expect(roleWords(undefined)).toBe('a teammate');
  });
  it('offers Team lead only while the team has none, and chooses first the first role the team lacks', () => {
    expect(rolesOffered(false).map((role) => role.id)).toEqual([...BOT_ROLE_IDS]); expect(rolesOffered(true).map((role) => role.id)).toEqual(BOT_ROLE_IDS.filter((id) => id !== 'lead'));
    expect(firstRoleLacking([], false)).toBe('lead'); expect(firstRoleLacking(['teammate'], true)).toBe('reviewer'); expect(firstRoleLacking(['reviewer', 'tester'], true)).toBe('writer');
    // Every role taken: Teammate, the blank one.
    expect(firstRoleLacking(['reviewer', 'tester', 'writer', 'researcher', 'builder', 'teammate'], true)).toBe('teammate');
  });
  it('offers a name no bot of the team has, case and spaces aside, and a colour none has', () => {
    expect(freeName('Vera', [])).toBe('Vera'); expect(freeName('Vera', [' vera '])).toBe('Ada'); expect(freeName('Vera', ['VERA', 'ada'])).toBe('Milo');
    expect(freeName('Vera', ['Vera', ...SPARE_NAMES])).toBe(''); expect(nameKey('  Scout ')).toBe('scout');
    expect(freeColor([])).toBe(BOT_COLORS[0]); expect(freeColor([BOT_COLORS[0].toUpperCase(), BOT_COLORS[1]])).toBe(BOT_COLORS[2]); expect(BOT_COLORS).toContain(freeColor([...BOT_COLORS]));
  });
});
