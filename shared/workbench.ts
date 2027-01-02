export interface RuntimeInfo { version: string; rendererVersion: string; edition: 'source' | 'installed' | 'portable'; executable: string; applicationPath: string; storagePath: string; platform: string; restartRequired: boolean }
export interface DiagnosticStep { name: string; state: 'passed' | 'failed' | 'unverified'; message: string; recovery: string }
export interface DiagnosticReport { engine: 'claude' | 'codex'; checkedAt: string; steps: DiagnosticStep[] }
export interface CodexModel { model: string; displayName: string; description: string; hidden: boolean; isDefault: boolean; reasoningEfforts: string[]; defaultEffort?: string }
export interface CodexDefaults { model?: string; effort?: string }
export interface CodexModelCatalog { defaults?: CodexDefaults; models: CodexModel[]; checkedAt: string; source: 'codex-app-server'; directory: string }
/** The models `agy models` lists for the signed-in account: each ID names its effort too (gemini-4-neon-high). */
export interface ClaudeModelCatalog { defaults?: CodexDefaults; models: import('./model-name').ModelChoice[]; source: 'claude-cli' | 'catalog' }
export interface GeminiModelCatalog { models: { model: string; displayName: string }[]; checkedAt: string; source: 'agy-models' }
/** `stalls` (StallRecord in host-health.ts) is optional so an older host's report still matches. */
export interface HostHealthReport { previousShutdown: 'clean' | 'unclean' | 'unknown'; events: { time: string; event: string; reason: string | null; exitCode: number | null }[]; stalls?: { time: string; side: 'main' | 'window' | 'gpu'; kind: string; ms: number | null; job: string | null }[] }
/** `hermes`: one of Hermes Agent's sessions (its state.db, docs/hermes.md), resumed as its chat; listed while its agent is turned on here. */
export interface NativeConversation { key: string; id: string; engine: 'claude' | 'codex' | 'gemini' | 'hermes'; profileId?: string; directory: string | null; title: string; modifiedAt: string }
export interface NativeResume { conversation: NativeConversation; directory: string }
/** Where a search inside past conversations found its words: the text on each side of the hit, on one line. */
export interface NativeSnippet { role: 'user' | 'assistant'; before: string; match: string; after: string }
/** A search inside past conversations (native-search). `partial`: it stopped at its time or result limit, so more may match; `skipped`: files too large to read. */
export interface NativeSearch { query: string; results: (NativeConversation & { matches: number; snippets: NativeSnippet[] })[]; partial: boolean; skipped: number }
export interface Experiment { id: string; name: string; hypothesis: string; criterion: string; promptA: string; promptB: string; createdAt: string }
export interface Trial { id: string; experimentId: string; variant: 'A' | 'B'; runId: string | null; minutes: number; rework: number; outcome: 'successful' | 'partial' | 'failed'; evidence: string; createdAt: string }
export interface ExperimentsData { experiments: Experiment[]; trials: Trial[] }
export interface BackupRecord { id: string; createdAt: string; appVersion: string; files: number; bytes: number; includesLogs: boolean }
export interface BackupResult { record: BackupRecord; restoredPath?: string; restartRequired?: boolean }
/** `sentAt` and `baseline` (the project's changed files then) are set when the task is sent to its channel. `designRef` linked a task to an annotation in the removed Design workspace; older saved tasks may still carry it. */
export interface Task { designRef?: { snapshotId: string; annotationId: string }; id: string; title: string; details?: string; directory: string; sessionId: string | null; scope: string[]; status: 'queued' | 'active' | 'review' | 'done'; notes: string; verificationId: string | null; createdAt: string; sentAt?: string; baseline?: Record<string, string>; /** Why Trace moved or flagged it on its own; cleared when it is sent again or moved by hand. */ outcome?: TaskOutcome; /** What a blocked agent said it needs (TASK BLOCKED: …). */ outcomeNote?: string; /** This send's id (t-xxxxxxxx), in its prompt: replies after it are this send's. */ sendId?: string; /** The pull request Trace opened from this task's folder while it was open (Changes → Delivery). */ pullRequest?: string }
/** A task's folder as Git has it now: branch and commit (task-detail). */
export interface TaskDetail { branch: string | null; head: string | null }
/** finished: the agent ended its turn. quiet: a CLI that does not report turns drew nothing for 45 s. stopped / failed: the channel ended while the task was being worked on. */
export type TaskOutcome = 'finished' | 'quiet' | 'stopped' | 'failed' | 'blocked' | 'unconfirmed';
export interface TaskSent { task: Task; prompt: string }
export interface TaskWarning { taskIds: string[]; text: string }
/** Each open task's changed files since it was sent, and what needs the person. */
export interface TaskWatch { changed: Record<string, string[]>; warnings: TaskWarning[] }
export type VerificationTool = 'npm' | 'pnpm' | 'yarn' | 'python' | 'cargo' | 'go' | 'dotnet';
export interface VerificationStep { label: string; tool: VerificationTool; args: string[] }
export interface VerificationProfile { id: string; name: string; directory: string; steps: VerificationStep[]; timeoutSeconds: number; createdAt: string }
export interface VerificationResult { id: string; profileId: string; directory: string; profileName: string; startedAt: string; endedAt: string; passed: boolean; cancelled: boolean; steps: { label: string; exitCode: number | null; output: string; timedOut: boolean; truncated: boolean }[]; /** The files the check ran on (repositoryState), and whether they changed while it ran. Missing for results recorded before 1.17 and outside Git. */ tested?: { state: string; changedDuring: boolean } }
/** Whether each recorded result still describes the project's files: current, changed since, or unknown (no record, or not a Git repository). */
export type VerificationFreshness = Record<string, 'current' | 'changed' | 'unknown'>
/** A program of the person's own that Trace runs on an event (1.33.1, electron/services/workbench/event-hooks.ts). */
export type EventHookEvent = 'needs-you' | 'turn-ended' | 'failed';
export interface EventHook { id: string; event: EventHookEvent; program: string; args: string[]; createdAt: string; lastRun?: { at: string; ok: boolean; note: string } }
export interface EventHookData { hooks: EventHook[] }
export interface VerificationData { profiles: VerificationProfile[]; results: VerificationResult[]; running: boolean }
export type WorkbenchRequest = import('./cloud-sessions').CloudRequest | import('./team-ops').TeamOpsRequest | import('./bots').BotRequest | import('./bot-chat').BotChatRequestOf | import('./bot-discord').DiscordRequest | import('./remote').RemoteRequest | import('./remote').LinkedComputerRequest | import('./connector').ConnectorRequest | { action: 'plan-limits'; force?: boolean } | { action: 'usage-today' } | { action: 'usage-days' }
  /** A channel's whole conversation across restarts (ChannelTranscript). */
  | { action: 'channel-transcript'; sessionId: string }
  /** Undo last turn (UndoStatus, UndoPreview, UndoResult): `redo` previews Redo instead of Undo; Undo and Redo send back the preview's `token`. */
  | { action: 'undo-status'; sessionId: string } | { action: 'undo-preview'; sessionId: string; redo?: boolean } | { action: 'undo-turn'; sessionId: string; token: string } | { action: 'redo-turn'; sessionId: string; token: string } | { action: 'undo-forget'; sessionId: string; directory: string | null }
  /** One task's part of a channel's conversation, from the prompt carrying `mark` (its send mark) to the end, however long (ChannelTranscript). */
  | { action: 'channel-task-transcript'; sessionId: string; mark: string }
 | import('./productivity').WorkflowRequest
 | { action: 'runtime' } | { action: 'restart' }
 | { action: 'codex-models'; directory: string | null; profileId?: string }
 | { action: 'claude-models'; profileId?: string; refresh?: boolean }
 | { action: 'gemini-models'; profileId?: string }
 /** Agent updates (AgentUpdateStatus): their lines, and Update now. Neither names a program: the host finds each CLI itself. */
 | { action: 'cli-updates' } | { action: 'cli-updates-run' }
 | { action: 'host-health' }
 /** What the computer is using (SystemHealth); without `range` only its level, for the word in the sidebar, which measures nothing. */
 | { action: 'system-health'; range?: import('./system-health').HealthRange }
 /** What another computer did to Trace here before this start ({ message }, once; trace-control-note.ts), or null. */
 | { action: 'control-notice' }
 | { action: 'diagnose'; engine: 'claude' | 'codex'; directory: string | null; profileId?: string }
 | { action: 'native-list' } | { action: 'native-resume'; key: string; directory?: string } | { action: 'native-search'; query: string }
 | { action: 'experiment-list' } | { action: 'experiment-save'; name: string; hypothesis: string; criterion: string; promptA: string; promptB: string }
 | { action: 'trial-add'; experimentId: string; variant: 'A' | 'B'; runId: string | null; minutes: number; rework: number; outcome: Trial['outcome']; evidence: string }
 /** Both answer with what experiment-list answers; deleting an experiment deletes its trials. */
 | { action: 'experiment-delete'; id: string } | { action: 'trial-delete'; id: string }
 | { action: 'backup-list' } | { action: 'backup-create'; includeLogs: boolean } | { action: 'backup-export'; id: string } | { action: 'backup-restore'; id: string } | { action: 'backup-import' } | { action: 'backup-delete'; id: string }
 | { action: 'task-list' } | { action: 'task-save'; id?: string; title: string; details?: string; directory: string; sessionId: string | null; scope: string[]; status: Task['status']; notes: string; verificationId: string | null } | { action: 'task-watch' } | { action: 'task-send'; id: string } | { action: 'task-remove'; id: string } | { action: 'task-status'; id: string; status: Task['status']; outcome?: TaskOutcome; outcomeNote?: string } | { action: 'task-detail'; id: string } | { action: 'task-pr'; id: string; url: string }
 | import('./plugins').PluginRequest
 | import('./app-preview').PreviewRequest
 | { action: 'editor-status' } | { action: 'editor-connect' }
 | { action: 'hook-list' } | { action: 'hook-save'; event: EventHookEvent; program: string; args: string[] } | { action: 'hook-delete'; id: string } | { action: 'hook-test'; id: string }
 | import('./agents').AgentRequest
 | { action: 'verification-list' } | { action: 'verification-save'; id?: string; name: string; directory: string; steps: VerificationStep[]; timeoutSeconds: number } | { action: 'verification-run'; id: string } | { action: 'verification-delete'; id: string } | { action: 'verification-cancel' } | { action: 'verification-fresh' };
export type WorkbenchResponse = import('./cloud-sessions').CloudSessions | { path?: string } | import('./system-health').SystemHealth | { level: import('./system-health').HealthLevel } | import('./remote').RemoteCopy | import('./remote-tables').RemoteTables | import('./remote').RemoteStartModels | import('./connector').ConnectorStatus | import('./team-ops').TeamOpsView | import('./remote-repository').LinkedWorkAnswer | import('./bots').BotData | import('./bots').BotTeamCopies | import('./bots').BotCost | import('./bot-room').BotRoomView | import('./remote').LinkedBots | import('./remote').RemoteBotAsk[] | import('./remote').LinkedBotTeams | import('./remote').LinkedBotSkills | import('./remote').RemoteBotManaged | import('./remote').RemoteRoom | import('./bot-chat').BotChatView[] | { queued?: true } | boolean | import('./agent-updates').AgentUpdateStatus | (import('./bot-discord').DiscordView & { test?: { ok: boolean; text: string } }) | import('./bots').BotSaved | import('./bots').BotRun[] | import('./bot-learning').BotLearningView | { found: boolean; installed: boolean } | import('./agents').AgentList | import('./agents').AgentTestResult | import('./agents').AgentDraft | import('./agents').AgentConversation[] | import('./agent-look').AgentLook[] | import('./remote').RemoteProject[] | import('./remote').RemoteHistoryItem[] | string[] | import('./app-preview').PreviewResponse | import('./undo').UndoStatus | import('./undo').UndoPreview | import('./undo').UndoResult | import('./plugins').PluginData | import('./plugins').PluginRun[] | import('./plugins').PluginPreview | import('./plugins').PluginBrowseItem[] | EventHookData | EventHook | import('./remote').ChatReplay | import('./remote').RemoteStatus | import('./remote').LinkedComputer[] | import('./remote').LinkedScreenState | import('./remote').LinkedTraceStatus | import('./remote').LinkedUpdateAnswer | import('./remote').ChannelTranscript | import('./remote').RunContext | import('./remote').RemoteChannelSettings | import('./remote').RemoteUsage | import('./remote').RemoteTask[] | import('./remote').RemoteMemory[] | import('./remote').LinkedBotChatOpen | import('./remote').LinkedPreview | import('./phone-settings').PhoneSettings | { said?: string } | import('./plan-limits').PlanLimits[] | import('./hub').DayUsage | TaskSent | TaskWatch | TaskDetail | { message: string } | import('./hub').LogUsage | import('./productivity').WorkflowResponse | RuntimeInfo | DiagnosticReport | CodexModelCatalog | ClaudeModelCatalog | GeminiModelCatalog | HostHealthReport | NativeConversation[] | NativeResume | NativeSearch | ExperimentsData | Experiment | Trial | BackupRecord[] | BackupResult | Task[] | Task | VerificationFreshness | VerificationData | VerificationProfile | VerificationResult | null;
