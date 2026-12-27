import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { HubError } from '../cli/engine-adapter';
import type { AcpAgent } from '../chat/acp-stream';
import type { Executable } from '../cli/discovery';
import { STRATA_URL, STRATA_URL_VARIABLE } from '../../../shared/strata';

/**
 * Strata's chat (docs/strata.md): its app's own agent (the DeepSeek Harness, an ACP server) on the model Strata has
 * loaded. By itself that agent uses DeepSeek's online service, changes files in the folder without asking, and offers web
 * tools, so Trace starts it with a configuration of its own: one route, to this computer, no web tools, and a gate that
 * asks Trace before anything but reading. Checked 2026-12-26 with Strata 0.2.34 (Harness 0.2.1-alpha.3) on macOS.
 */
const ROUTE = 'strata-local'; const KEY = 'TRACE_STRATA_KEY'; const PROBE_MS = 4000; const PROBE_BYTES = 256 * 1024;
/** The tools that only look. Everything else asks, a tool added later too. */
export const READS: ReadonlySet<string> = new Set(['read', 'glob', 'grep', 'read_image', 'todo_write', 'job_list', 'job_output']);
/** What each tool does, as ACP names it: the Harness calls every tool `other`. */
export const KINDS: Readonly<Record<string, string>> = { read: 'read', glob: 'search', grep: 'search', write: 'edit', edit: 'edit', bash: 'execute', pwsh: 'execute' };
/**
 * Parts of the agent that are left out: DeepSeek's service, its account and its session log, the web tools, and helpers,
 * goals and workflows, whose instructions alone fill much of a local model's window.
 */
export const LEFT_OUT = ['llm-deepseek', 'deepseek-account', 'session-log-deepseek', 'plugin-package-inventory-deepseek', 'session-telemetry-otel', 'session-title-llm', 'tool-web', 'web', 'web-search-deepseek', 'web-fetch-http',
  'tool-subagent', 'tool-subagent-fork', 'tool-subagent-control', 'tool-subagent-list-agents', 'tool-workflow', 'workflow-ptc', 'tool-goal', 'command-goal', 'goal-round-driver', 'tool-plugin-manager', 'mcp-resources'];

/**
 * The gate, a plugin the agent loads from Trace's folder. The agent carries on when a plugin is missing or fails, and
 * would then change files unasked (seen in the check), so the gate says that it runs by writing this start's word to a
 * file, and Trace sends no message before it has read it.
 */
export const GATE = `import fs from 'node:fs';
export const name = 'trace-gate';
export const inject = ['approval', 'tools'];
const READS = new Set(${JSON.stringify([...READS])});
export function apply(ctx, config) {
  ctx.on('tools/pre-execute', async (exec, next) => {
    const decision = await next();
    if (decision.kind !== 'allow' || READS.has(exec.name)) return decision;
    const reason = 'Trace asks before ' + exec.name + ' runs.';
    return { kind: 'ask', reason, displayReason: { en: reason } };
  }, { prepend: true });
  fs.writeFileSync(config.file, config.word, { mode: 0o600 });
}
`;

export interface StrataModel { id: string; context: number; images: boolean }
/** The server's address, which must be this computer: the chat's whole point is that nothing leaves it. */
export function strataAddress(env: Record<string, string> | undefined): URL {
  const given = env?.[STRATA_URL_VARIABLE] || STRATA_URL; let url: URL | null = null; try { url = new URL(given); } catch { /* Said below. */ }
  if (!url || url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.username || url.password) throw new HubError('STRATA_ADDRESS', `${STRATA_URL_VARIABLE} must be an address on this computer, such as ${STRATA_URL}. Change it under Settings → Agents → Strata.`);
  return url;
}
/** The model Strata has loaded, from its own list. No prompt is sent, and no proxy is used. */
export function strataModel(url: URL): Promise<StrataModel> {
  const off = () => new HubError('STRATA_OFF', `Strata has no model running on this computer (${url.origin}). Open Strata, load a model, then start this channel again.`);
  return new Promise((resolve, reject) => {
    const request = http.get({ host: url.hostname.replace(/^\[|\]$/g, ''), port: url.port || 80, path: '/v1/models', timeout: PROBE_MS }, (response) => {
      let body = ''; response.setEncoding('utf8');
      response.on('data', (piece: string) => { body += piece; if (body.length > PROBE_BYTES) response.destroy(); });
      response.on('error', () => reject(off())); response.on('close', () => reject(off()));
      response.on('end', () => {
        if (response.statusCode === 401 || response.statusCode === 403) return reject(new HubError('STRATA_KEY', 'Strata asks for an API key, which Trace does not use. In Strata, turn the key off for this computer, then start this channel again.'));
        let entry: Record<string, unknown> | undefined;
        try { entry = (JSON.parse(body) as { data?: Record<string, unknown>[] }).data?.find((item) => item.owned_by === 'strata' && typeof item.id === 'string' && (item.status as { value?: unknown } | undefined)?.value !== 'unloaded'); } catch { /* Not Strata. */ }
        if (!entry) return reject(response.statusCode === 200 ? new HubError('STRATA_OTHER', `Another program answers at ${url.origin}, or Strata has no model loaded. Load a model in Strata, or set ${STRATA_URL_VARIABLE} under Settings → Agents → Strata to the address it shows.`) : off());
        const context = Number(entry.context_length); const input = (entry.architecture as { input_modalities?: unknown } | undefined)?.input_modalities;
        resolve({ id: String(entry.id), context: Number.isInteger(context) && context > 0 ? context : 32_768, images: Array.isArray(input) && input.includes('image') });
      });
    });
    request.on('timeout', () => request.destroy()); request.on('error', () => reject(off()));
  });
}

/** Room for a reply, as Strata's app sets it: 30 percent of the window, 4K to 32K. */
export const replyRoom = (context: number) => Math.max(1024, Math.min(32_768, Math.floor(context * 0.3)));
/** The agent's configuration (JSON is YAML): the one route, Trace's gate, and changes kept to the channel's folder. */
export function strataConfig(model: StrataModel, url: URL, gate: { plugin: string; file: string; word: string }): string {
  const reply = replyRoom(model.context); const route = { provider: ROUTE, model: model.id };
  return JSON.stringify([
    { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers: { [ROUTE]: { displayName: 'Strata (this computer)', api: 'openai-completions', baseURL: `${url.origin}/v1`, apiKeyEnv: KEY,
      // A local model can read a long prompt for minutes before its first word; the agent's own limit is 5.
      streamIdleTimeoutMs: 3_600_000, compat: { supportsStore: false },
      models: [{ id: model.id, name: model.id, contextWindow: model.context, maxTokens: reply, input: model.images ? ['text', 'image'] : ['text'] }] } } } },
    { id: 'agent-default-model', name: '@deepseek-ai/dsh-agent-default-model', config: route },
    { id: 'acp', name: '@deepseek-ai/dsh-acp', inject: ['acpAppStartup'], config: route },
    // Its own default keeps 64K free, more than a small window has, and it then never makes room.
    { id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic', config: { modelPolicies: [{ ...route, headroomTokens: Math.max(512, Math.floor((model.context - reply) / 8)), thresholdRatio: 0.8 }] } },
    { id: 'permission', config: { presets: { trace: { sandbox: 'workspace-write', approval: 'ask', name: 'Trace', description: 'Trace asks before each change.' } }, defaultPreset: 'trace' } },
    { insert: [{ id: 'trace-gate', name: gate.plugin, config: { file: gate.file, word: gate.word } }] },
    ...LEFT_OUT.map((id) => ({ id, disabled: true })),
  ], null, 1);
}

/** Strata's own Node, which its agent is built for, beside it in the app; otherwise the one Trace found for the script. */
export function strataNode(entry: string, found: Executable, platform: NodeJS.Platform = process.platform): Executable {
  const node = path.resolve(path.dirname(entry), '..', '..', 'node', platform === 'win32' ? 'node.exe' : 'node');
  try { if (fs.statSync(node).isFile()) return { file: node, prefixArgs: [entry], extraEnv: {}, displayPath: entry }; } catch { /* Kept elsewhere. */ }
  return found;
}

export interface StrataLaunch { file: string; args: string[]; env: Record<string, string>; agent: Pick<AcpAgent, 'kinds' | 'model' | 'strict'> }
/** How long a run's files stay: they are read only as it starts, and hold no secret. */
const KEEP_MS = 86_400_000;
/** Writes this run's configuration and gate under Trace's storage, and gives the launch. Those of earlier runs go. */
export function prepareStrata(input: { root: string; runId: string; entry: string; executable: Executable; model: StrataModel; url: URL; platform?: NodeJS.Platform }): StrataLaunch {
  const home = path.join(input.root, 'strata'); const runs = path.join(home, 'runs'); fs.mkdirSync(runs, { recursive: true, mode: 0o700 });
  for (const name of fs.readdirSync(runs)) try { const old = path.join(runs, name); if (Date.now() - fs.statSync(old).mtimeMs > KEEP_MS) fs.rmSync(old, { force: true }); } catch { /* Gone, or in use. */ }
  const word = randomUUID(); const config = path.join(runs, `${input.runId}.yml`); const plugin = path.join(runs, `${input.runId}.gate.mjs`); const file = path.join(runs, `${input.runId}.gate`);
  fs.writeFileSync(plugin, GATE, { mode: 0o600 }); fs.writeFileSync(config, strataConfig(input.model, input.url, { plugin, file, word }), { mode: 0o600 });
  const node = strataNode(input.entry, input.executable, input.platform);
  return {
    file: node.file, args: [...node.prefixArgs, '--profile', 'acp', '--patch', config],
    // The key is a word the agent insists on having; Strata checks none for this computer.
    env: { ...node.extraEnv, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1', DSH_PERMISSION_MODE: 'workspace-write', [KEY]: 'trace' },
    agent: { kinds: KINDS, model: input.model.id, strict: { reads: READS, ready: () => { try { return fs.readFileSync(file, 'utf8') === word; } catch { return false; } } } },
  };
}
