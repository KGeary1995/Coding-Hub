import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AGENT_ID, agentDefinitionSchema, definitionProblems, DRAFT_FORMAT, MAX_AGENTS, programCommand, validModel, validResumeId, type AgentDefinition } from '../../../shared/agent-definition';
import { agentLook, PERMISSION_NAMES, type AgentLook } from '../../../shared/agent-look';
import type { AgentConversation, AgentDraft, AgentEntry, AgentFetched, AgentList, AgentRequest, AgentTestResult } from '../../../shared/agents';
import type { PluginBrowseItem } from '../../../shared/plugins';
import { HubError } from '../cli/engine-adapter';
import { advertisesFlag, findExecutable, freshHostEnvironment, nodeScriptCommand, probeDirectory, PROBE_ENVIRONMENT, type Executable } from '../cli/discovery';
import { readConfig, updateConfig } from '../hub/config';
import { keepBackup } from '../hub/file-backups';
import { load, save } from '../workbench/local-store';
import { topicList, type Git, type RepoUrl } from '../plugins/github';
import type { SyncedAgents } from '../hub/device-sync';
import { fetchDefinition } from './from-github';
import { offeredModels } from '../chat/acp-stream';
import { onChildEnd, stopTree } from '../repository/process-tree';
import { READY_AGENTS, readyAgent, type ReadyAgent } from '../../../shared/agent-catalog';
import { terminalModelArg } from '../../../shared/hermes';

/**
 * Custom agents' store (docs/custom-agents.md): `agents/<id>.json` in Trace's storage, one definition per file, written
 * with updateConfig (backup, atomic replace). Saving or activating one asks in a native dialog that names the exact
 * program and arguments (`confirmSave`); only a definition confirmed on this computer starts. The confirmation is the
 * definition's hash in `agents-confirmed.json`, so a file changed or copied in by any other way waits to be confirmed.
 */
const requestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('agent-list') }).strict(),
  z.object({ action: z.literal('agent-save'), definition: z.unknown(), replaces: z.string().regex(AGENT_ID).optional() }).strict(),
  z.object({ action: z.literal('agent-remove'), id: z.string().regex(AGENT_ID) }).strict(),
  z.object({ action: z.literal('agent-activate'), id: z.string().regex(AGENT_ID) }).strict(),
  z.object({ action: z.literal('agent-deactivate'), id: z.string().regex(AGENT_ID) }).strict(),
  z.object({ action: z.literal('agent-test'), definition: z.unknown() }).strict(),
  z.object({ action: z.literal('agent-draft'), command: programCommand }).strict(),
  z.object({ action: z.literal('agent-models'), id: z.string().regex(AGENT_ID) }).strict(),
  z.object({ action: z.literal('agent-browse') }).strict(),
  z.object({ action: z.literal('agent-fetch'), repo: z.string().min(1).max(300) }).strict(),
  z.object({ action: z.literal('agent-ready'), id: z.string().regex(AGENT_ID) }).strict(),
  z.object({ action: z.literal('agent-conversations'), id: z.string().regex(AGENT_ID), directory: z.string().min(1).max(4096).refine((value) => !value.includes('\0')).optional() }).strict(),
]);
const confirmedSchema = z.object({ confirmed: z.record(z.string().regex(AGENT_ID), z.string().regex(/^[a-f0-9]{64}$/)) }).strict();
const CONFIRMED = 'agents-confirmed.json';
/** Definitions another computer's sync wrote here: from which computer, and the hash it wrote (still Off until confirmed). */
const receivedSchema = z.object({ received: z.record(z.string().regex(AGENT_ID), z.object({ from: z.string().max(100), hash: z.string().regex(/^[a-f0-9]{64}$/), changed: z.boolean() }).strict()) }).strict();
const RECEIVED = 'agents-received.json';
/** What a probe (version, help, model list) may take: 10 seconds and 64 KB of output. */
export const PROBE_MS = 10_000; export const PROBE_BYTES = 64 * 1024;
/** How long an ACP agent has to list its models: Hermes Agent 0.23.6 starts or attaches to its gateway first, which can take tens of seconds. */
export const ACP_PROBE_MS = 60_000;
/** The most models a program's list gives (one agent printed 177 for two providers); a linked computer takes up to 500. */
const MAX_LISTED_MODELS = 300;
/** Claude Code drafting a definition: at most two minutes. */
export const DRAFT_MS = 120_000;
const SCRIPT = /\.(?:c|m)?js$/i;
const ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/;

export const definitionHash = (definition: AgentDefinition) => createHash('sha256').update(JSON.stringify(definition)).digest('hex');
const pathOf = (env: Record<string, string>) => env[Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'] ?? '';

/** A Node script runs with Node: a console node.exe from PATH on Windows, else Trace itself as Node. */
function nodeExecutable(entry: string, env: Record<string, string>): Executable {
  const command = nodeScriptCommand(entry, env);
  return { file: command.file, prefixArgs: command.args, extraEnv: command.env.ELECTRON_RUN_AS_NODE === '1' && env.ELECTRON_RUN_AS_NODE !== '1' ? { ELECTRON_RUN_AS_NODE: '1' } : {}, displayPath: entry };
}
/**
 * The program an npm or pnpm `.cmd` shim starts, read from the shim's text (never run): its `.js` entry or `.exe`, inside
 * the shim's own folder. Trace runs no batch file, but most Node CLIs on Windows are installed as one of these.
 */
export function shimTarget(shim: string): string | null {
  let text: string; try { if (fs.statSync(shim).size > PROBE_BYTES) return null; text = fs.readFileSync(shim, 'utf8'); } catch { return null; }
  const relative = /%~?dp0%?\\?([^"%*\r\n]+?\.(?:exe|cjs|mjs|js))"/i.exec(text)?.[1]; if (!relative) return null;
  const folder = path.dirname(path.resolve(shim)); const target = path.resolve(folder, relative);
  if (!target.toLowerCase().startsWith(folder.toLowerCase() + path.sep)) return null;
  try { return fs.statSync(target).isFile() ? target : null; } catch { return null; }
}
/**
 * Finds a definition's program without a shell: a full path as given, or the first match on PATH. On Windows that is an
 * .exe or .com, or a Node .js file, or the target of an npm shim; never a .cmd or .bat itself.
 */
export async function findProgram(command: string, env: Record<string, string>, platform: NodeJS.Platform = process.platform): Promise<Executable> {
  const windows = platform === 'win32';
  const isFile = (file: string) => { try { return fs.statSync(file).isFile(); } catch { return false; } };
  const accept = (file: string): Executable | null => {
    if (SCRIPT.test(file)) return nodeExecutable(file, env);
    if (windows) return /\.(?:exe|com)$/i.test(file) ? { file, prefixArgs: [], extraEnv: {}, displayPath: file } : null;
    try { fs.accessSync(file, fs.constants.X_OK); return { file, prefixArgs: [], extraEnv: {}, displayPath: file }; } catch { return null; }
  };
  if (ABSOLUTE.test(command)) {
    const file = path.normalize(command);
    if (!isFile(file)) throw new HubError('AGENT_PROGRAM', `${command} was not found. Check the path, or give the program's name to find it on PATH.`);
    const found = accept(file); if (found) return found;
    throw new HubError('AGENT_PROGRAM', windows ? `${command} is not a program Trace can run. Name an .exe, or a Node .js file.` : `${command} can't be run: it is not marked executable (chmod +x).`);
  }
  const names = windows ? (/\.(?:exe|com|c?js|mjs)$/i.test(command) ? [command] : [`${command}.exe`, `${command}.com`, `${command}.cmd`]) : [command];
  for (const directory of pathOf(env).split(path.delimiter).filter(Boolean)) for (const name of names) {
    const candidate = path.join(directory.replace(/^"|"$/g, ''), name); if (!isFile(candidate)) continue;
    if (/\.cmd$/i.test(candidate)) { const target = shimTarget(candidate); const found = target ? accept(target) : null; if (found) return { ...found, displayPath: candidate }; continue; }
    const found = accept(candidate); if (found) return found;
  }
  throw new HubError('AGENT_NOT_FOUND', `${command} was not found on PATH. Install it, check that it runs in a terminal, then try again (or give its full path).`);
}

/**
 * A ready-made agent's program (shared/agent-catalog.ts): on PATH, else where its installer puts it (an installer that
 * changed PATH while Trace ran, before Windows told Trace). `command` is what its definition names: the bare name when
 * PATH has it, else the full path.
 */
export async function findReady(ready: ReadyAgent, env: Record<string, string>, platform: NodeJS.Platform = process.platform): Promise<{ command: string; executable: Executable }> {
  const name = ready.definition.program.command;
  try { if (ready.placeOnly) throw new Error('Not looked for on PATH.'); return { command: name, executable: await findProgram(name, env, platform) }; }
  catch {
    const place = platform === 'win32' && ready.windowsDefault && env[ready.windowsDefault.variable] ? path.join(env[ready.windowsDefault.variable]!, ...ready.windowsDefault.parts) : platform === 'darwin' ? ready.macDefault ?? null : null;
    let found = false; try { found = Boolean(place) && fs.statSync(place!).isFile(); } catch { /* Not there either. */ }
    if (!found) throw new HubError('AGENT_NOT_FOUND', `${ready.definition.name} was not found on this computer. ${ready.install}`);
    if (SCRIPT.test(place!)) return { command: place!, executable: await findProgram(place!, env, platform) };
    return { command: place!, executable: { file: place!, prefixArgs: [], extraEnv: {}, displayPath: place! } };
  }
}

/**
 * Runs a program without a shell and keeps what it prints, at most `limit` bytes; stopped after `timeout`. The stop ends
 * everything it started (a pip launcher's Python), and the run ends with the program even while something it left
 * running holds the output open (onChildEnd), so a probe never waits for ever.
 */
export function runCaptured(executable: Executable, args: string[], options: { env: Record<string, string>; timeout: number; limit: number; input?: string; cwd?: string }): Promise<{ output: string; exitCode: number | null; timedOut: boolean }> {
  return new Promise((resolve) => {
    let output = ''; let timedOut = false; let done = false; let stopped = false;
    const finish = (exitCode: number | null) => { if (done) return; done = true; clearTimeout(timer); resolve({ output: output.slice(0, options.limit), exitCode, timedOut }); };
    let child: ReturnType<typeof spawn>;
    try { child = spawn(executable.file, [...executable.prefixArgs, ...args], { cwd: options.cwd ?? probeDirectory(), env: { ...options.env, ...executable.extraEnv }, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch (error) { resolve({ output: `It could not start: ${(error as Error).message}`, exitCode: null, timedOut: false }); return; }
    /** Once: every later chunk past the limit would start another taskkill on Windows. */
    const stop = () => { if (stopped) return; stopped = true; stopTree(child.pid); };
    const timer = setTimeout(() => { timedOut = true; stop(); }, options.timeout);
    const take = (chunk: Buffer) => { if (output.length < options.limit) output += chunk.toString('utf8'); else stop(); };
    child.stdout?.on('data', take); child.stderr?.on('data', take);
    child.once('error', (error) => { output += `It could not start: ${error.message}`; finish(null); });
    onChildEnd(child, finish);
    child.stdin?.on('error', () => {}); child.stdin?.end(options.input ?? '');
  });
}

/**
 * The models an ACP agent offers (docs/custom-agents.md): `initialize`, then `session/new` in Trace's probe folder, whose
 * answer lists them; no prompt is sent, so no model runs. For an agent whose definition gives no list to print (Hermes
 * Agent offers 84 for one sign-in, and lists them only so). The program is ended with everything it started (its
 * launcher starts Python); at most ACP_PROBE_MS and 256 KB. Empty when it does not answer (the window asks again then).
 */
export function acpModels(executable: Executable, args: string[], env: Record<string, string>, timeout = ACP_PROBE_MS): Promise<string[]> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try { child = spawn(executable.file, [...executable.prefixArgs, ...args], { cwd: probeDirectory(), env: { ...env, ...executable.extraEnv }, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'ignore'] }); }
    catch { resolve([]); return; }
    let buffer = ''; let bytes = 0; let done = false;
    const finish = (models: string[]) => { if (done) return; done = true; clearTimeout(timer); child.stdin?.end(); stopTree(child.pid); resolve([...new Set(models.filter(validModel))].slice(0, MAX_LISTED_MODELS)); };
    const timer = setTimeout(() => finish([]), timeout);
    const send = (message: Record<string, unknown>) => { try { child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n'); } catch { finish([]); } };
    child.stdout?.on('data', (chunk: Buffer) => {
      bytes += chunk.length; if (bytes > 4 * PROBE_BYTES) return finish([]);
      buffer += chunk.toString('utf8'); let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).trim(); buffer = buffer.slice(end + 1); let message: Record<string, unknown>;
        try { message = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
        // A request of its own (none is expected before a prompt) is refused, as AcpStream refuses what it does not serve.
        if (message.method !== undefined) { if (message.id !== undefined) send({ id: message.id, error: { code: -32601, message: 'Trace does not serve this.' } }); continue; }
        if (message.error) return finish([]);
        if (message.id === 1) send({ id: 2, method: 'session/new', params: { cwd: probeDirectory(), mcpServers: [] } });
        else if (message.id === 2) return finish(offeredModels(message.result));
      }
    });
    child.once('error', () => finish([])); child.once('close', () => finish([])); child.stdin?.on('error', () => {});
    send({ id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } } });
  });
}

/** Colour, cursor and title sequences a program prints even into a pipe. */
const ESCAPES = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g;
/**
 * The conversations a program's `resume.listArgs` printed (docs/custom-agents.md), read defensively: one per line, its
 * first word the ID (a trailing `:` or `,` dropped), the rest of the line its label. Only IDs that can fill {id}; a
 * header word in capitals (ID, SESSION) is not one. At most 50, in the order printed.
 */
export function conversationsFrom(output: string): AgentConversation[] {
  const found = new Map<string, string>();
  for (const line of output.replace(ESCAPES, '').split(/\r?\n/)) {
    const [first = '', ...rest] = line.trim().split(/\s+/); const id = first.replace(/[:,;]+$/, '');
    if (!validResumeId(id) || /^[A-Z_]+$/.test(id) || found.has(id)) continue;
    found.set(id, rest.join(' ').replace(/^[-|:\s]+/, '').slice(0, 120));
    if (found.size >= 50) break;
  }
  return [...found].map(([id, label]) => ({ id, label }));
}

/** An argument as the confirmation shows it: quoted when it has spaces, so the person sees where each one ends. */
const shown = (value: string) => value === '' ? '""' : /[\s"]/.test(value) ? JSON.stringify(value) : value;
export const commandLine = (parts: string[]) => parts.map(shown).join(' ');
/** The native confirmation's text: the exact program, every argument it can be given, and its environment. */
export function describeDefinition(definition: AgentDefinition, program: string): string {
  const lines = [`Program: ${program}`, `Always with: ${definition.program.args?.length ? commandLine(definition.program.args) : '(no arguments)'}`];
  if (definition.permissions) for (const level of ['ask', 'edits', 'full'] as const) lines.push(`${PERMISSION_NAMES[level]}: ${definition.permissions[level].length ? commandLine(definition.permissions[level]) : '(no arguments)'}`);
  else lines.push('Permissions: the program’s own settings (no arguments)');
  const modelArg = terminalModelArg(definition); if (modelArg) lines.push(`Model: ${commandLine([...modelArg])}`);
  if (definition.resume) lines.push(`Resume: ${commandLine(definition.resume.args)}`);
  // Run as given too: the list alone (conversations), and a first request after the other arguments (launch.ts).
  if (definition.resume?.listArgs) lines.push(`Conversation list: ${commandLine(definition.resume.listArgs)}`);
  if (definition.firstRequest) lines.push(`First request: ${commandLine(definition.firstRequest.args)}`);
  if (definition.mcp && definition.mcp.format !== 'none') lines.push(`Shared memory and channel tools: ${definition.mcp.format === 'claude-json' ? commandLine(definition.mcp.args ?? []) : 'Codex-style --config mcp_servers.* arguments'}`);
  if (definition.instructions) lines.push(`Instructions: ${'args' in definition.instructions ? commandLine(definition.instructions.args) : `in ${definition.instructions.env}`}`);
  // A chat or Round Table seat starts the program with these instead (docs/custom-agents.md, phase 2).
  if (definition.acp) lines.push(`Chat (ACP): ${definition.acp.args.length ? commandLine(definition.acp.args) : '(no arguments)'}${definition.acp.modes ? `; modes ${(['ask', 'edits', 'full'] as const).map((level) => `${PERMISSION_NAMES[level]} ${definition.acp!.modes![level] ?? '(its own)'}`).join(', ')}` : ''}`);
  for (const [name, value] of Object.entries(definition.env ?? {})) lines.push(`Environment: ${name}=${value}`);
  if (definition.version) lines.push(`Test start: ${commandLine(definition.version.args)}`);
  if (definition.models?.listArgs) lines.push(`Model list: ${commandLine(definition.models.listArgs)}`);
  return lines.join('\n');
}

/** The JSON object in Claude Code's answer: a fenced block, or the outermost braces. */
export function jsonFrom(answer: string): Record<string, unknown> | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(answer)?.[1]; const start = answer.indexOf('{'); const end = answer.lastIndexOf('}');
  for (const text of [fenced, start >= 0 && end > start ? answer.slice(start, end + 1) : undefined]) {
    if (!text) continue; try { const value = JSON.parse(text.trim()); if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>; } catch { /* Try the next form. */ }
  }
  return null;
}

export interface AgentDialogs {
  /** Saving or activating: the agent's name and the text of describeDefinition. */
  confirmSave(agent: { name: string; detail: string; activate: boolean }): Promise<boolean>;
  /** Running a program the person has not confirmed yet (Test start, the help a draft is made from). */
  confirmRun(run: { title: string; message: string; detail: string }): Promise<boolean>;
}

export class CustomAgents implements SyncedAgents {
  readonly folder: string;
  private browsed?: () => Promise<PluginBrowseItem[]>;
  /** What each agent's own model list printed when the window last asked, for phones (which never run it). */
  private listed = new Map<string, string[]>();
  constructor(private root: string, private dialogs: AgentDialogs, private options: { environment?: () => Promise<Record<string, string>>; claude?: (env: Record<string, string>) => Promise<Executable>; github?: { git?: Git; url?: RepoUrl; fetcher?: typeof fetch }; acpModels?: typeof acpModels; platform?: NodeJS.Platform } = {}) { this.folder = path.join(root, 'agents'); }
  private environment() { return (this.options.environment ?? freshHostEnvironment)(); }
  private confirmed() { return load(this.root, CONFIRMED, confirmedSchema, { confirmed: {} }).confirmed; }
  private setConfirmed(id: string, hash: string | null) { const confirmed = { ...this.confirmed() }; if (hash) confirmed[id] = hash; else delete confirmed[id]; save(this.root, CONFIRMED, { confirmed }); }
  private received() { return load(this.root, RECEIVED, receivedSchema, { received: {} }).received; }
  private setReceived(id: string, value: { from: string; hash: string; changed: boolean } | null) { const received = { ...this.received() }; if (value) received[id] = value; else if (id in received) delete received[id]; else return; save(this.root, RECEIVED, { received }); }
  private file(id: string) { if (!AGENT_ID.test(id)) throw new HubError('AGENT_ID', 'That is not an agent id.'); return path.join(this.folder, `${id}.json`); }

  /** The definition saved under `id`, checked; null when there is no file. */
  private read(id: string): { definition: AgentDefinition | null; problem: string | null } | null {
    const file = this.file(id); if (!fs.existsSync(file)) return null;
    let data: unknown; try { data = readConfig(file).data; } catch (error) { return { definition: null, problem: error instanceof HubError ? error.message : 'The file could not be read.' }; }
    const parsed = agentDefinitionSchema.safeParse(data);
    if (!parsed.success) return { definition: null, problem: `This definition is not valid: ${definitionProblems(parsed.error).join(' ')}` };
    if (parsed.data.id !== id) return { definition: null, problem: `The file is named ${id}.json but its id is ${parsed.data.id}. Rename one so they match.` };
    return { definition: parsed.data, problem: null };
  }
  private ids(): string[] { try { return fs.readdirSync(this.folder).flatMap((name) => { const id = name.endsWith('.json') ? name.slice(0, -5) : ''; return AGENT_ID.test(id) ? [id] : []; }).sort(); } catch { return []; } }

  async list(): Promise<AgentList> {
    const confirmed = this.confirmed(); const env = await this.environment(); let received: ReturnType<CustomAgents['received']> = {}; try { received = this.received(); } catch { /* Only the note is lost. */ }
    const agents = await Promise.all(this.ids().map(async (id): Promise<AgentEntry> => {
      const read = this.read(id)!; const definition = read.definition;
      let program: string | null = null; let problem = read.problem;
      if (definition) try { program = (await findProgram(definition.program.command, env)).displayPath; } catch (error) { problem = error instanceof HubError ? error.message : 'Its program was not found.'; }
      const active = Boolean(definition && confirmed[id] === definitionHash(definition)); const from = received[id];
      return { id, look: agentLook(definition ?? { id, name: id }), definition, active, program, problem, synced: !active && definition && from?.hash === definitionHash(definition) ? { from: from.from, changed: from.changed } : null };
    }));
    const found = (await Promise.all(READY_AGENTS.filter((ready) => ready.placeOnly).map((ready) => findReady(ready, env, this.options.platform).then(() => [ready.definition.id], () => [])))).flat();
    return { agents, found };
  }

  /** How each agent turned on here looks, read without looking for programs: for phones' + Channel and channel lists. */
  looks(): AgentLook[] {
    let confirmed: Record<string, string>; try { confirmed = this.confirmed(); } catch { return []; }
    return this.ids().flatMap((id) => { try { const definition = this.read(id)?.definition; return definition && confirmed[id] === definitionHash(definition) ? [agentLook(definition)] : []; } catch { return []; } });
  }
  /** How one agent looks, turned on or not (a channel keeps its agent's name and colour); null when it is gone. */
  look(id: string): AgentLook | null { try { const definition = this.read(id)?.definition; return definition ? agentLook(definition) : null; } catch { return null; } }
  /** The models a saved agent's definition lists (`models.choices`), and those its program listed when last asked. */
  choices(id: string): string[] { try { return [...new Set([...this.read(id)?.definition?.models?.choices ?? [], ...this.listed.get(id) ?? []])]; } catch { return []; } }
  /** The models a new channel for it can start with, a chat where it has one: none when its definition takes no model there. `unlisted`: its program lists some too, and was not asked since Trace opened. */
  startChoices(id: string): { ids: string[]; unlisted?: true } {
    if (!this.settings(id, Boolean(this.look(id)?.chat)).models) return { ids: [] };
    return { ids: this.choices(id), ...(this.read(id)?.definition?.models?.listArgs && !this.listed.has(id) ? { unlisted: true as const } : {}) };
  }
  /** What a phone's channel settings may offer for this agent: whether it takes a model and maps permission levels. */
  /** What a channel's settings offer: a chat (over ACP) always has the levels, and a model when the definition lists models; a terminal only what its arguments take. */
  settings(id: string, chat = false): { models: boolean; permissions: boolean } { try { const definition = this.read(id)?.definition; return { models: Boolean(chat ? definition?.models && definition.acp : definition && terminalModelArg(definition)), permissions: chat ? Boolean(definition?.acp) : Boolean(definition?.permissions) }; } catch { return { models: false, permissions: false }; } }
  /** A saved agent's status signals, whether or not it is on (a run the background runner kept is read with them). */
  status(id: string): AgentDefinition['status'] | null { try { return this.read(id)?.definition?.status ?? null; } catch { return null; } }
  /** What a channel start needs: the confirmed definition and its program on this computer. */
  async launchable(id: string, env: Record<string, string>): Promise<{ definition: AgentDefinition; executable: Executable }> {
    const read = this.read(id);
    if (!read) throw new HubError('AGENT_MISSING', 'This channel’s agent was removed. Add it again under Settings → Agents, or close the channel.');
    if (!read.definition) throw new HubError('AGENT_INVALID', `${read.problem} Fix it under Settings → Agents.`);
    if (this.confirmed()[id] !== definitionHash(read.definition)) throw new HubError('AGENT_NOT_CONFIRMED', `${read.definition.name} is off: it was turned off, changed or came from another computer, so it needs your confirmation before it runs. Open Settings → Agents, open the agent and choose Turn on.`);
    return { definition: read.definition, executable: await findProgram(read.definition.program.command, env) };
  }

  private checked(input: unknown): AgentDefinition {
    const parsed = agentDefinitionSchema.safeParse(input);
    if (!parsed.success) throw new HubError('AGENT_INVALID', definitionProblems(parsed.error).join(' '));
    return parsed.data;
  }

  async save(input: unknown, replaces?: string): Promise<AgentList> {
    const definition = this.checked(input); const file = this.file(definition.id);
    if (definition.id !== replaces && fs.existsSync(file)) throw new HubError('AGENT_EXISTS', `An agent with the id ${definition.id} already exists. Choose another id, or edit that one.`);
    if (!replaces && this.ids().length >= MAX_AGENTS) throw new HubError('AGENT_LIMIT', `Up to ${MAX_AGENTS} custom agents are supported.`);
    const program = await findProgram(definition.program.command, await this.environment());
    if (!await this.dialogs.confirmSave({ name: definition.name, detail: describeDefinition(definition, program.displayPath), activate: false })) throw new HubError('AGENT_DECLINED', 'The agent was not saved.');
    const inspected = readConfig(file);
    updateConfig(file, inspected.hash, (data) => { for (const key of Object.keys(data)) delete data[key]; Object.assign(data, definition); });
    this.setConfirmed(definition.id, definitionHash(definition));
    if (replaces && replaces !== definition.id) this.remove(replaces);
    return this.list();
  }

  /**
   * Ready-made (shared/agent-catalog.ts): its definition, with the program found on PATH or, when PATH does not have it
   * (an installer that changed PATH while Trace ran, before Windows told it), where its installer puts it. Saved as any
   * definition is, after the native confirmation that names the exact program.
   */
  async addReady(id: string): Promise<AgentList> {
    const ready = readyAgent(id); if (!ready) throw new HubError('AGENT_ID', 'Trace has no ready-made agent by that id.');
    const { definition } = ready; const platform = this.options.platform ?? process.platform;
    if (fs.existsSync(this.file(definition.id))) throw new HubError('AGENT_EXISTS', `${definition.name} is already added: it is under Your agents.`);
    const { command } = await findReady(ready, await this.environment(), platform);
    return this.save({ ...definition, program: { ...definition.program, command } });
  }

  /** Removes a definition; a private copy is kept with Trace's other configuration backups. */
  remove(id: string) {
    const file = this.file(id);
    try { const text = fs.readFileSync(file, 'utf8'); keepBackup(file, text); fs.rmSync(file, { force: true }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new HubError('AGENT_REMOVE', 'The agent could not be removed. Check that Trace can write its storage folder.'); }
    this.setConfirmed(id, null); this.setReceived(id, null);
  }

  /** For device sync: every definition file here by id, checked; null for one that is there but not valid (sync leaves it alone). */
  definitions(): Map<string, AgentDefinition | null> { return new Map(this.ids().map((id) => [id, this.read(id)?.definition ?? null])); }
  /** When a definition's file last changed here: the newer side wins when two computers both changed one. */
  modifiedAt(id: string) { try { return fs.statSync(this.file(id)).mtimeMs; } catch { return 0; } }
  /**
   * A definition from another computer's sync: written like a saved one (backup, atomic replace) but not confirmed, so it
   * stays Off here until the person checks it and turns it on. False when this computer already has the most agents.
   */
  receive(input: AgentDefinition, from: string): boolean {
    const definition = this.checked(input); const file = this.file(definition.id); const changed = fs.existsSync(file);
    if (!changed && this.ids().length >= MAX_AGENTS) return false;
    fs.mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    const inspected = readConfig(file);
    updateConfig(file, inspected.hash, (data) => { for (const key of Object.keys(data)) delete data[key]; Object.assign(data, definition); });
    this.setReceived(definition.id, { from: from.slice(0, 100), hash: definitionHash(definition), changed });
    return true;
  }

  /** Confirms a definition that changed or was copied in, after the same dialog as saving. */
  async activate(id: string): Promise<AgentList> {
    const read = this.read(id); if (!read?.definition) throw new HubError('AGENT_INVALID', read?.problem ?? 'That agent is gone.');
    const program = await findProgram(read.definition.program.command, await this.environment());
    if (!await this.dialogs.confirmSave({ name: read.definition.name, detail: describeDefinition(read.definition, program.displayPath), activate: true })) throw new HubError('AGENT_DECLINED', 'The agent was not turned on.');
    this.setConfirmed(id, definitionHash(read.definition)); return this.list();
  }

  /** Test start: the version arguments (or --version), run once. A definition not yet confirmed asks first. */
  async test(input: unknown): Promise<AgentTestResult> {
    const definition = this.checked(input); const env = { ...await this.environment(), ...definition.env };
    const program = await findProgram(definition.program.command, env); const args = definition.version?.args ?? ['--version'];
    const command = commandLine([program.displayPath, ...args]);
    if (this.confirmed()[definition.id] !== definitionHash(definition) && !await this.dialogs.confirmRun({ title: 'Test start', message: `Run ${definition.name} once to see that it starts?`, detail: `${command}\n\nIt runs as you, without a shell, for at most 10 seconds.` })) throw new HubError('AGENT_DECLINED', 'The test did not run.');
    return { command, ...await runCaptured(program, args, { env, timeout: PROBE_MS, limit: PROBE_BYTES }) };
  }

  /**
   * The models the program lists (`models.listArgs`), one per line; only names that can fill {model}. An agent with `acp`
   * and `models` but no list to run is asked over ACP instead (`acpModels`): what its chat offers.
   */
  async models(id: string): Promise<string[]> {
    const env = await this.environment(); const { definition, executable } = await this.launchable(id, env);
    const listed = definition.models?.listArgs ? await runCaptured(executable, definition.models.listArgs, { env: { ...env, ...definition.env }, timeout: PROBE_MS, limit: PROBE_BYTES }) : null;
    const names = definition.models && !definition.models.listArgs && definition.acp ? await (this.options.acpModels ?? acpModels)(executable, definition.acp.args, { ...env, ...definition.env }, ACP_PROBE_MS)
      : (listed?.exitCode === 0 ? listed.output.split(/\r?\n/).map((line) => line.trim().split(/\s+/)[0] ?? '') : []).filter(validModel);
    if (names.length) this.listed.set(id, names.slice(0, MAX_LISTED_MODELS));
    return [...new Set([...(definition.models?.choices ?? []), ...names])].slice(0, MAX_LISTED_MODELS);
  }

  /**
   * The conversations a confirmed agent can continue (`resume.listArgs`), run without a shell in the channel's folder
   * (10 s, 64 KB). Empty when the definition gives no list or the program printed none it can use: the ID is typed instead.
   */
  async conversations(id: string, directory?: string): Promise<AgentConversation[]> {
    const env = await this.environment(); const { definition, executable } = await this.launchable(id, env);
    if (!definition.resume?.listArgs) return [];
    let cwd: string | undefined; try { if (directory && path.isAbsolute(directory) && fs.statSync(directory).isDirectory()) cwd = directory; } catch { /* Its probe folder instead. */ }
    const listed = await runCaptured(executable, definition.resume.listArgs, { env: { ...env, ...definition.env }, timeout: PROBE_MS, limit: PROBE_BYTES, ...(cwd ? { cwd } : {}) });
    if (listed.timedOut) throw new HubError('AGENT_LIST', `${definition.name} did not list its conversations within 10 seconds. Type the conversation’s ID instead.`);
    if (listed.exitCode !== 0) throw new HubError('AGENT_LIST', `${definition.name} could not list its conversations${listed.exitCode === null ? '' : ` (it exited with code ${listed.exitCode})`}. Type the conversation’s ID instead.`);
    return conversationsFrom(listed.output);
  }

  /**
   * Draft it for me: after a confirmation, the program's --help and --version (10 s, 64 KB each), then the person's own
   * Claude Code in print mode (`claude -p`, no tools) fills in a definition from them. The answer is checked, never trusted.
   */
  async draft(command: string): Promise<AgentDraft> {
    const env = await this.environment(); const program = await findProgram(command, env);
    let claude: Executable;
    try { claude = await (this.options.claude ?? ((value) => findExecutable('claude', value)))(env); }
    catch { throw new HubError('CLAUDE_MISSING', 'Claude Code was not found on this computer, so Trace can’t draft the agent. Fill in the form yourself instead.'); }
    if (!await this.dialogs.confirmRun({ title: 'Draft an agent', message: `Run ${command} to read its help?`, detail: `Trace runs ${commandLine([program.displayPath, '--help'])} and ${commandLine([program.displayPath, '--version'])} (10 seconds each, without a shell), then asks your Claude Code (claude -p, with no tools) to draft a definition from what they print. You check the draft before anything is saved.` })) throw new HubError('AGENT_DECLINED', 'Nothing was run.');
    const probe = { env: { ...env, ...PROBE_ENVIRONMENT }, timeout: PROBE_MS, limit: PROBE_BYTES };
    const [help, version] = await Promise.all([runCaptured(program, ['--help'], probe), runCaptured(program, ['--version'], probe)]);
    if (!help.output.trim()) throw new HubError('AGENT_HELP', `${command} --help printed nothing${help.timedOut ? ' in 10 seconds' : ''}, so there is nothing to draft from. Fill in the form yourself.`);
    const own = await runCaptured(claude, ['--help'], probe);
    const flags = [...(advertisesFlag(own.output, '--tools') ? ['--tools', ''] : []), ...(advertisesFlag(own.output, '--no-session-persistence') ? ['--no-session-persistence'] : []), ...(advertisesFlag(own.output, '--strict-mcp-config') ? ['--strict-mcp-config'] : [])];
    const prompt = [`Fill in a Trace agent definition for the command-line program "${command}". Answer with the JSON object only.`, '', DRAFT_FORMAT, '', `Its --version printed:\n${version.output.slice(0, 2000)}`, '', `Its --help printed:\n${help.output.slice(0, 40_000)}`].join('\n');
    const answer = await runCaptured(claude, ['-p', '--output-format', 'text', ...flags], { env: probe.env, timeout: DRAFT_MS, limit: 256 * 1024, input: prompt });
    if (answer.timedOut) throw new HubError('DRAFT_TIMEOUT', 'Claude Code did not answer within 2 minutes. Try again, or fill in the form yourself.');
    const draft = jsonFrom(answer.output);
    if (!draft) throw new HubError('DRAFT_UNREADABLE', `Claude Code did not answer with a definition${answer.exitCode ? ` (it exited with code ${answer.exitCode}; is it signed in?)` : ''}. Try again, or fill in the form yourself.`);
    // The program is the one the person named, whatever the draft says.
    draft.schema = 1; const drafted = draft.program && typeof draft.program === 'object' ? draft.program as Record<string, unknown> : {}; draft.program = { ...drafted, command };
    const parsed = agentDefinitionSchema.safeParse(draft);
    return { definition: draft, problems: parsed.success ? [] : definitionProblems(parsed.error) };
  }

  async execute(input: unknown): Promise<AgentList | AgentTestResult | AgentDraft | AgentFetched | AgentConversation[] | PluginBrowseItem[] | string[] | null> {
    const request = requestSchema.parse(input) as AgentRequest;
    if (request.action === 'agent-list') return this.list();
    if (request.action === 'agent-browse') return (this.browsed ??= topicList('trace-agent', this.options.github?.fetcher))();
    if (request.action === 'agent-fetch') return fetchDefinition(request.repo, this.options.github?.git, this.options.github?.url);
    if (request.action === 'agent-save') return this.save(request.definition, request.replaces);
    if (request.action === 'agent-ready') return this.addReady(request.id);
    if (request.action === 'agent-remove') { this.remove(request.id); return this.list(); }
    if (request.action === 'agent-activate') return this.activate(request.id);
    // Turned off: its confirmation is dropped, so no channel starts with it until Turn on asks again. One running goes on.
    if (request.action === 'agent-deactivate') { this.setConfirmed(request.id, null); return this.list(); }
    if (request.action === 'agent-test') return this.test(request.definition);
    if (request.action === 'agent-models') return this.models(request.id);
    if (request.action === 'agent-conversations') return this.conversations(request.id, request.directory);
    return this.draft(request.command);
  }
}
