import { create } from 'zustand';
import type { RulesApplied } from '../../shared/ipc';
import { folderName } from '../../shared/channel-name';

/**
 * The folders Trace applied the shared rules to by itself as their channels started (rules.ts launchRules), oldest
 * first, each once, said in one notice until it is dismissed (Toasts.tsx RulesNotice).
 */
export const useRulesNotice = create<{ applied: RulesApplied[] }>(() => ({ applied: [] }));
export function rulesApplied(applied: RulesApplied) { useRulesNotice.setState((state) => ({ applied: [...state.applied.filter((item) => item.directory !== applied.directory), applied] })); }
export function dismissRulesNotice() { useRulesNotice.setState({ applied: [] }); }
/** A start refused because rules synced from another computer wait for approval (RULES_PENDING): its words, until dismissed or approved. */
export const useRulesPending = create<{ message: string | null }>(() => ({ message: null }));
export function rulesPending(message: string) { useRulesPending.setState({ message }); }
export function dismissRulesPending() { useRulesPending.setState({ message: null }); }
/** What a failed start says about the shared rules: applied before it failed, or waiting for approval. */
export function rulesOfFailure(error: { code: string; message: string; rulesApplied?: RulesApplied }) { if (error.rulesApplied) rulesApplied(error.rulesApplied); if (error.code === 'RULES_PENDING') rulesPending(error.message); }
/** One line a folder: "Applied your shared rules to Coding-Hub (CLAUDE.md and AGENTS.md)." */
export const rulesAppliedText = ({ directory, removed }: RulesApplied) => removed ? `Took the cleared shared rules out of ${folderName(directory)} (CLAUDE.md and AGENTS.md).` : `Applied your shared rules to ${folderName(directory)} (CLAUDE.md and AGENTS.md).`;
