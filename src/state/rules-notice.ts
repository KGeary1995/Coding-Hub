import { create } from 'zustand';
import type { RulesApplied } from '../../shared/ipc';
import type { SharedRules } from '../../shared/hub';
import { folderName } from '../../shared/channel-name';

/**
 * The folders Trace applied the shared rules to by itself as their channels started (rules.ts launchRules), oldest
 * first, each once, said in one notice until it is dismissed (Toasts.tsx RulesNotice).
 */
export const useRulesNotice = create<{ applied: RulesApplied[] }>(() => ({ applied: [] }));
export function rulesApplied(applied: RulesApplied) { useRulesNotice.setState((state) => ({ applied: [...state.applied.filter((item) => item.directory !== applied.directory), applied] })); }
export function dismissRulesNotice() { useRulesNotice.setState({ applied: [] }); }
/**
 * Rules synced from another computer that wait for approval: as they arrive (announceSyncedRules), or a start refused for
 * them (RULES_PENDING), with its words. One notice, until dismissed or approved.
 */
export const useRulesPending = create<{ title: string; message: string | null }>(() => ({ title: '', message: null }));
export function rulesPending(message: string, title = 'New shared rules are waiting') { useRulesPending.setState({ title, message }); }
export function dismissRulesPending() { useRulesPending.setState({ title: '', message: null }); }
/** Where the window keeps the last arrival it announced, so a restart or the next sync does not announce it again. */
export const ANNOUNCED_KEY = 'trace-shared-rules-announced';
/**
 * Announces rules synced from another computer once per arrival (its computer and time): read at start and with each
 * minute's sync (use-native-host). Returns whether it announced.
 */
export async function announceSyncedRules(read: () => Promise<SharedRules>, store: Pick<Storage, 'getItem' | 'setItem'> = localStorage): Promise<boolean> {
  // Only an arrival names where it came from; rules that wait for another reason are told on the Shared rules page.
  const { pending } = await read(); if (!pending?.from) return false;
  const key = `${pending.from}\n${pending.at}`; if (store.getItem(ANNOUNCED_KEY) === key) return false;
  store.setItem(ANNOUNCED_KEY, key);
  rulesPending('They wait for you before Trace applies them to your projects. Until then, a channel in a project without them does not start.', `New shared rules arrived from ${pending.from}`);
  return true;
}
/** What a failed start says about the shared rules: applied before it failed, or waiting for approval. */
export function rulesOfFailure(error: { code: string; message: string; rulesApplied?: RulesApplied }) { if (error.rulesApplied) rulesApplied(error.rulesApplied); if (error.code === 'RULES_PENDING') rulesPending(error.message); }
/** One line a folder: "Applied your shared rules to Coding-Hub (CLAUDE.md and AGENTS.md)." */
export const rulesAppliedText = ({ directory, removed }: RulesApplied) => removed ? `Took the cleared shared rules out of ${folderName(directory)} (CLAUDE.md and AGENTS.md).` : `Applied your shared rules to ${folderName(directory)} (CLAUDE.md and AGENTS.md).`;
