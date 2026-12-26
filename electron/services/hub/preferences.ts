import { z } from 'zod';
import { DEFAULT_PREFERENCES, MAX_HIDDEN_PROJECTS, MAX_OPENED_AT } from '../../../shared/hub';
import { tablePresetSchema } from '../../../shared/schemas';

/**
 * The Drive folder of a computer with no saved preferences: Google Drive for desktop's usual Windows folder, and none
 * elsewhere (a drive letter is no path on a Mac, and the folder differs per account). CODING_HUB_DEFAULT_DRIVE_DIR
 * replaces it (empty for none): unit tests and smokes set it, because where G:\My Drive\Coding Hub exists their fixture
 * notes and session summaries were mirrored into the person's real Drive.
 */
export function defaultDriveDirectory(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const chosen = env.CODING_HUB_DEFAULT_DRIVE_DIR; if (chosen !== undefined) return chosen;
  return platform === 'win32' ? DEFAULT_PREFERENCES.driveDirectory : '';
}

export const preferencesSchema = z.object({ folderId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/), driveDirectory: z.string().max(4096), terminalFontSize: z.number().int().min(10).max(22), terminalWebGL: z.boolean().optional(), terminalFontFit: z.boolean().optional(), automaticMemory: z.boolean().optional(), autoApplyRules: z.boolean().optional(), resumeOnStart: z.boolean().optional(), channelTools: z.boolean().optional(), autoChecks: z.boolean().optional(), worktreeSetup: z.boolean().optional(), advancedTools: z.boolean().optional(), safeActions: z.boolean().optional(), suggestReplies: z.boolean().optional(), suggestRepliesOthers: z.boolean().optional(), useClaude: z.boolean().optional(), useCodex: z.boolean().optional(), useGemini: z.boolean().optional(), updateAgents: z.boolean().optional(), guideSeen: z.boolean().optional(), recentProjects: z.array(z.string().min(1).max(4096)).max(10).optional(),
  /** The Projects page (this computer only): when each project was last opened, and the ones removed from its list. */
  projectOpenedAt: z.record(z.string().min(1).max(4096), z.iso.datetime()).refine((value) => Object.keys(value).length <= MAX_OPENED_AT).optional(), hiddenProjects: z.array(z.string().min(1).max(4096)).max(MAX_HIDDEN_PROJECTS).optional(),taskPullRequests: z.boolean().optional(), watchPullRequests: z.boolean().optional(), autoCleanup: z.boolean().optional(), taskTools: z.boolean().optional(), watchVideos: z.boolean().optional(), closeToTray: z.boolean().optional(), openAtLogin: z.boolean().optional(), keepAwake: z.boolean().optional(), quitWarning: z.boolean().optional(), backgroundRunner: z.boolean().optional(), chatsInRunner: z.boolean().optional(), syncDevices: z.boolean().optional(), alerts: z.boolean().optional(), dailyTokens: z.number().int().min(1).max(1e12).nullable().optional(), dailyCost: z.number().finite().min(0.01).max(1e6).nullable().optional(), limitWarning: z.number().int().min(50).max(99).optional(),
  /** The person's own Round Table presets (shared/table-seats.ts MAX_TABLE_PRESETS); kept per computer, not synced (device-sync picks its fields). */
  tablePresets: z.array(tablePresetSchema).max(20).optional(), prices: z.array(z.object({ model: z.string().min(1).max(120), input: z.number().finite().min(0).max(10000), output: z.number().finite().min(0).max(10000), cacheRead: z.number().finite().min(0).max(10000), cacheWrite: z.number().finite().min(0).max(10000) }).strict()).max(100) }).strict();
