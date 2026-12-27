import { spawn, type ChildProcess } from 'node:child_process';
import { homedir } from 'node:os';
import { z } from 'zod';
import { StringDecoder } from 'node:string_decoder';
import { isClaudeEffort, defaultReasoning, effortLabel, modelChoices, modelLabel, type ModelChoice } from '../../../shared/model-name';
import type { ClaudeModelCatalog, CodexDefaults, CodexModelCatalog, GeminiModelCatalog } from '../../../shared/workbench';
import { findExecutable, freshHostEnvironment, probeCLI } from './discovery';
import { atLeast } from './attention';
import { HubError } from './engine-adapter';
import { directory } from '../workbench/local-store';

/** Claude's aliases move. Save the resolved ID when available, leaving the default choice unpinned. */
const claudeId = z.string().max(160).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/[\]-]*$/);
const claudeEntry = z.object({ supportsEffort: z.boolean().optional().catch(undefined), supportedEffortLevels: z.array(z.unknown()).max(32).optional().catch(undefined), value: claudeId, resolvedModel: claudeId.nullish(), displayName: z.string().trim().min(1).max(160).regex(/^[^\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+$/) });
export function parseClaudeModels(data: unknown): ModelChoice[] {
  if (!Array.isArray(data) || data.length > 1000) return [];
  const choices = new Map<string, ModelChoice>();
  for (const row of data) {
    const result = claudeEntry.safeParse(row);
    if (!result.success || result.data.value === 'default') continue;
    const id = result.data.resolvedModel ?? result.data.value;
    const levels = result.data.supportsEffort === false ? [] : result.data.supportedEffortLevels?.filter(isClaudeEffort);
    if (id !== 'default' && id !== 'other' && !choices.has(id)) choices.set(id, { id, name: result.data.displayName, ...(levels ? { efforts: [...new Set(levels)] } : {}) });
  }
  return [...choices.values()];
}

const identifier = z.string().min(1).max(160).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/);
const effort = z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const settings = z.object({ config: z.object({ model: identifier.nullish(), model_reasoning_effort: effort.nullish() }) });
const pageSchema = z.object({ data: z.array(z.object({
  model: identifier, displayName: z.string().max(300), description: z.string().max(10000).default(''),
  hidden: z.boolean().default(false), isDefault: z.boolean().default(false), defaultReasoningEffort: effort.optional().catch(undefined),
  supportedReasoningEfforts: z.array(z.object({ reasoningEffort: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/) }).passthrough()).max(100).default([]),
}).passthrough()).max(1000), nextCursor: z.string().max(4096).nullable().optional() }).passthrough();

/** Ask the official local CLI for its catalog. No direct provider API, prompt,
 * thread creation, shell interpolation, or credential-file reads. */
export class ModelCatalog {
  private active = new Map<string, Promise<CodexModelCatalog>>();
  private claudePending = new Map<string, Promise<ClaudeModelCatalog | undefined>>();
  private claudeCache = new Map<string, { catalog: ClaudeModelCatalog; at: number }>();
  private children = new Set<ChildProcess>();
  private closing = false;
  constructor(private dependencies: { find?: typeof findExecutable; spawn?: typeof spawn; probe?: typeof probeCLI; timeout?: number; clientVersion?: string; profile?: (engine: 'claude' | 'codex' | 'gemini', env: Record<string, string>, id: string) => Record<string, string> } = {}) {}
  private stop(child: ChildProcess) {
    child.stdin?.end(); child.kill();
    const force = setTimeout(() => process.platform === 'win32' ? child.kill() : child.kill('SIGKILL'), 1000); force.unref();
    child.once('close', () => clearTimeout(force));
  }

  execute(input: unknown): Promise<CodexModelCatalog> {
    const request = z.object({ action: z.literal('codex-models'), directory: z.string().max(4096).nullable(), profileId: z.uuid().optional() }).strict().parse(input);
    if (this.closing) throw new HubError('HOST_CLOSING', 'The application is shutting down.');
    const cwd = directory(request.directory || homedir());
    const key = JSON.stringify([cwd, request.profileId]);
    const existing = this.active.get(key); if (existing) return existing;
    if (this.active.size >= 4) throw new HubError('MODEL_BUSY', 'Wait for the current model discovery requests to finish.');
    const pending = this.query(cwd, request.profileId).finally(() => { this.active.delete(key); });
    this.active.set(key, pending); return pending;
  }

  private async launch(engine: 'claude' | 'codex' | 'gemini', profileId?: string) {
    const base = await freshHostEnvironment(); const executable = await (this.dependencies.find ?? findExecutable)(engine, base);
    const env = { ...base, ...executable.extraEnv };
    if (profileId && !this.dependencies.profile) throw new HubError('PROFILE_LOGIN_REQUIRED', 'Check the chosen account in Settings.');
    return { executable, env: profileId ? this.dependencies.profile!(engine, env, profileId) : env };
  }

  /** Read agy's list with the same sign-in as the channel, without sending a prompt. */
  async gemini(input: unknown): Promise<GeminiModelCatalog> {
    const { profileId } = z.object({ action: z.literal('gemini-models'), profileId: z.uuid().optional() }).strict().parse(input);
    if (this.closing) throw new HubError('HOST_CLOSING', 'The application is shutting down.');
    const { executable, env } = await this.launch('gemini', profileId);
    const probe = this.dependencies.probe ?? probeCLI;
    if (profileId) {
      // Older agy versions can use the shared OS login even with a separate home.
      const version = await probe(executable, ['--version'], env);
      if (version.exitCode !== 0 || !atLeast(version.stdout, 1, 6, 1)) throw new HubError('MODEL_CATALOG', 'Update agy to 1.6.1 or later to use named profiles.');
    }
    const result = await probe(executable, ['models'], env);
    const models = result.exitCode === 0 ? parseGeminiModels(result.stdout) : [];
    if (!models.length) throw new HubError(result.timedOut ? 'MODEL_TIMEOUT' : 'MODEL_CATALOG', result.timedOut ? 'Gemini did not list its models in time. Check its connection, then refresh.' : 'Gemini listed no models. Sign in to agy in a terminal, then refresh. You can still enter an exact model ID or use its default.');
    return { models, checkedAt: new Date().toISOString(), source: 'agy-models' };
  }

  private async query(cwd: string, profileId?: string): Promise<CodexModelCatalog> {
    const { executable, env } = await this.launch('codex', profileId);
    if (this.closing) throw new HubError('HOST_CLOSING', 'The application is shutting down.');
    return new Promise((resolve, reject) => {
      const child = (this.dependencies.spawn ?? spawn)(executable.file, [...executable.prefixArgs, 'app-server'], {
        cwd, env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.children.add(child);
      let settled = false; let partial = ''; let received = 0; let pages = 0; let expected = 1; let initialized = false;
      const decoder = new StringDecoder('utf8'); const models = new Map<string, CodexModelCatalog['models'][number]>(); const cursors = new Set<string>();
      let defaults: CodexDefaults | undefined;
      let readingSettings = false; let fallback: ReturnType<typeof setTimeout> | undefined;
      const finish = (error?: HubError) => {
        if (settled) return; settled = true; clearTimeout(timer); clearTimeout(fallback);
        this.stop(child);
        // app-server has no coding thread, so only its owned metadata process is stopped.
        if (error && !readingSettings) reject(error); else resolve({ ...(defaults ? { defaults } : {}), models: [...models.values()], checkedAt: new Date().toISOString(), source: 'codex-app-server', directory: cwd });
      };
      const fail = () => finish(new HubError('MODEL_CATALOG', 'Codex model discovery failed. Update Codex, check its local login/configuration, and refresh. You can still enter an exact model ID or use CLI defaults.'));
      const timer = setTimeout(() => finish(new HubError('MODEL_TIMEOUT', 'Codex model discovery timed out. Check its connection and local configuration, then refresh.')), this.dependencies.timeout ?? 20000);
      const send = (method: string, params?: unknown, id?: number) => { if (!settled) child.stdin?.write(JSON.stringify({ ...(id === undefined ? {} : { id }), method, ...(params === undefined ? {} : { params }) }) + '\n'); };
      child.stdin?.on('error', fail); child.on('error', fail);
      child.on('close', () => { this.children.delete(child); if (!settled) fail(); });
      child.stderr?.on('data', () => {}); // Never forward server diagnostics/auth material.
      child.stdout?.on('data', (bytes: Buffer) => {
        if (settled) return;
        received += bytes.length; if (received > 16 * 1024 * 1024) { fail(); return; }
        partial += decoder.write(bytes); if (Buffer.byteLength(partial) > 4 * 1024 * 1024) { fail(); return; }
        let newline: number;
        while (!settled && (newline = partial.indexOf('\n')) >= 0) {
          const line = partial.slice(0, newline); partial = partial.slice(newline + 1);
          try {
            const response = JSON.parse(line); if (!response || typeof response !== 'object' || response.id !== expected) continue;
            if (readingSettings) {
              // Keep private config and diagnostics inside this metadata process. Only return recognized settings.
              const read = settings.safeParse(response.result);
              if (!response.error && read.success) {
                const { model, model_reasoning_effort } = read.data.config;
                const chosen = model ?? [...models.values()].find(m => m.isDefault)?.model;
                defaults = { ...(chosen && models.has(chosen) ? { model: chosen } : {}), ...(model_reasoning_effort ? { effort: model_reasoning_effort } : {}) };
              }
              finish(); return;
            }
            if (response.error) { fail(); return; }
            if (!initialized) { initialized = true; send('initialized'); expected++; send('model/list', { limit: 100, includeHidden: true }, expected); continue; }
            const page = pageSchema.parse(response.result);
            for (const item of page.data) models.set(item.model, { model: item.model, displayName: item.displayName, description: item.description, hidden: item.hidden, isDefault: item.isDefault, ...(item.defaultReasoningEffort ? { defaultEffort: item.defaultReasoningEffort } : {}), reasoningEfforts: [...new Set(item.supportedReasoningEfforts.map((effort) => effort.reasoningEffort))] });
            if (models.size > 1000 || ++pages > 50) { fail(); return; }
            if (!page.nextCursor) {
              readingSettings = true;
              fallback = setTimeout(() => finish(), 1000);
              send('config/read', { cwd, includeLayers: false }, ++expected); continue;
            }
            if (cursors.has(page.nextCursor)) { fail(); return; } cursors.add(page.nextCursor);
            expected++; send('model/list', { limit: 100, includeHidden: true, cursor: page.nextCursor }, expected);
          } catch { fail(); return; }
        }
      });
      send('initialize', { clientInfo: { name: 'ai_coding_hub', title: 'Trace', version: this.dependencies.clientVersion ?? '1.0.0' }, capabilities: null }, expected);
    });
  }
  /** Share only simultaneous requests for the same login. Never cache failures or another login's fallback. */
  async claude(input: unknown, fallback: readonly string[]): Promise<ClaudeModelCatalog> {
    const { profileId, refresh } = z.object({ action: z.literal('claude-models'), profileId: z.uuid().optional(), refresh: z.boolean().optional() }).strict().parse(input);
    if (this.closing) throw new HubError('HOST_CLOSING', 'The application is shutting down.');
    const key = profileId ?? '';
    const saved = this.claudeCache.get(key);
    if (!refresh && saved && Date.now() - saved.at < 60000) return saved.catalog;
    let pending = this.claudePending.get(key);
    if (!pending && this.claudePending.size < 4) {
      pending = this.claudeMetadata(homedir(), profileId).then(({ models = [], defaults }) => {
        if (models.length) {
          if (this.claudeCache.size >= 24) this.claudeCache.delete(this.claudeCache.keys().next().value!);
          const catalog: ClaudeModelCatalog = { models, source: 'claude-cli', ...(defaults ? { defaults } : {}) };
          this.claudeCache.set(key, { catalog, at: Date.now() });
          return catalog;
        } else this.claudeCache.delete(key);
        return undefined;
      }).catch(() => { this.claudeCache.delete(key); return undefined; }).finally(() => this.claudePending.delete(key));
      this.claudePending.set(key, pending);
    }
    return await pending ?? { models: modelChoices({ engine: 'claude', ids: fallback }), source: 'catalog' };
  }

  /** Kept chats record all output. Ask a separate, tool-free process for the default so settings never enter a journal. */
  async chatDefault(engine: 'claude' | 'codex', cwd: string, model: string, profileId?: string): Promise<string> {
    if (this.closing) return '';
    if (engine === 'codex') {
      const catalog = await this.execute({ action: 'codex-models', directory: cwd, profileId });
      return defaultReasoning(modelChoices({ engine, models: catalog.models }, model), model, catalog.defaults);
    }
    if (!/^claude-[a-z0-9.-]+(?:\[1m\])?$/i.test(model)) return '';
    return (await this.claudeMetadata(cwd, profileId, model)).level ?? '';
  }

  /** Initialize without a prompt. Keep only the applied default model and its effort. */
  private async claudeMetadata(cwd: string, profileId?: string, model?: string): Promise<{ models?: ModelChoice[]; defaults?: CodexDefaults; level?: string }> {
    const { executable, env } = await this.launch('claude', profileId);
    if (this.closing) return {};
    return new Promise(resolve => {
      const child = (this.dependencies.spawn ?? spawn)(executable.file, [...executable.prefixArgs, '-p', '--verbose',
        '--input-format', 'stream-json', '--output-format', 'stream-json', ...(model ? ['--model', model] : []), '--no-session-persistence',
        '--tools', '', '--strict-mcp-config', '--permission-mode', 'dontAsk', '--disable-slash-commands',
        '--settings', JSON.stringify({ disableAllHooks: true })], { cwd, env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
      this.children.add(child);
      let settled = false; let partial = ''; let bytes = 0; let initialized = false;
      let models: ModelChoice[] | undefined;
      let defaultId: string | undefined;
      const finish = (result: { models?: ModelChoice[]; defaults?: CodexDefaults; level?: string } = { models }) => {
        if (settled) return;
        settled = true; clearTimeout(timer); this.stop(child); resolve(result);
      };
      const timer = setTimeout(() => finish(), this.dependencies.timeout ?? 8000);
      const ask = (id: string, subtype: string) => child.stdin?.write(JSON.stringify({
        type: 'control_request', request_id: id, request: { subtype, ...(subtype === 'initialize' ? { hooks: null } : {}) },
      }) + '\n');
      child.on('error', () => finish()); child.stdin?.on('error', () => finish());
      child.on('close', () => { this.children.delete(child); finish(); });
      child.stderr?.resume();
      child.stdout?.setEncoding('utf8').on('data', (data: string) => {
        if (settled) return;
        bytes += Buffer.byteLength(data); if (bytes > 4 * 1024 * 1024) { finish(); return; }
        const lines = (partial + data).split('\n'); partial = lines.pop()!;
        for (const line of lines) {
          try {
            const msg = JSON.parse(line); const r = msg?.response;
            if (msg?.type !== 'control_response' || r?.request_id !== (initialized ? 'default' : 'hello')) continue;
            if (r.subtype !== 'success') { finish(); return; }
            if (!model && !initialized) {
              const rows = r.response?.models;
              models = parseClaudeModels(rows);
              const row = claudeEntry.safeParse(models.length && rows.find((item: { value?: string } | null) => item?.value === 'default'));
              if (!row.success || !row.data.resolvedModel) { finish(); return; }
              defaultId = row.data.resolvedModel;
            }
            if (!initialized) { initialized = true; ask('default', 'get_settings'); continue; }
            const applied = r.response?.applied;
            if (!model) {
              const level = applied?.model === defaultId && isClaudeEffort(applied?.effort) ? applied.effort : undefined;
              finish({ models, defaults: { model: defaultId, ...(level ? { effort: level } : {}) } }); return;
            }
            const level = effort.safeParse(applied?.effort);
            finish({ level: level.success && (!applied.model || applied.model === model) ? effortLabel(level.data) : '' }); return;
          } catch { finish(); return; }
        }
      });
      ask('hello', 'initialize');
    });
  }
  close() { this.closing = true; for (const child of this.children) this.stop(child); }
}

/** `agy models` output: one `id<TAB>name` line per model, after a "Fetching available models..." line. */
export function parseGeminiModels(output: string): GeminiModelCatalog['models'] {
  const models = new Map<string, string>();
  for (const line of output.split(/\r?\n/)) { const [id, name] = line.split('\t'); const model = id?.trim() ?? ''; if (name !== undefined && identifier.safeParse(model).success && !models.has(model)) models.set(model, name.trim().slice(0, 300) || model); }
  // Named from the ID, as the chat's button and a phone name it (agy leaves the 4 out: "Gemini Carbon (XHigh)"); one Trace cannot name keeps agy's name.
  return [...models].slice(0, 1000).map(([model, name]) => ({ model, displayName: modelLabel(model) === model ? name : modelLabel(model) }));
}
