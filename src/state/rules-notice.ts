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
/** One line a folder: "Applied your shared rules to Coding-Hub (CLAUDE.md and AGENTS.md)." */
export const rulesAppliedText = ({ directory, removed }: RulesApplied) => removed ? `Took the cleared shared rules out of ${folderName(directory)} (CLAUDE.md and AGENTS.md).` : `Applied your shared rules to ${folderName(directory)} (CLAUDE.md and AGENTS.md).`;
