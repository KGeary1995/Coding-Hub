import { create } from 'zustand';
import type { ConfigInventory } from '../../shared/hub';
import { matchesWords } from '../../shared/tool-sources';
import type { SettingEntry } from '../../shared/settings-index';
import { hubCall } from './hub-store';

/**
 * Settings → Tools' items for "Find a setting": each server, skill, plugin and connector name the inventory listed last,
 * found by its name, and what is typed in Find a setting, which opens the groups that hold a match. Read once when a
 * search starts before Tools was opened; Tools sets it again on each read.
 */
interface ToolItem { name: string; words: string; server: boolean }
export const useToolSearch = create<{ query: string; items: ToolItem[] | null }>(() => ({ query: '', items: null }));
export function toolItems(inventory: ConfigInventory): ToolItem[] {
  return [
    ...inventory.servers.map((item) => ({ name: item.name, words: '', server: true })),
    ...inventory.extensions.filter((item) => item.kind !== 'memory').map((item) => ({ name: item.name, words: '', server: false })),
    ...(inventory.notes ?? []).flatMap((note) => (note.names ?? []).map((name) => ({ name, words: '', server: false }))),
  ];
}
export const setToolInventory = (inventory: ConfigInventory) => useToolSearch.setState({ items: toolItems(inventory) });
let reading = false;
/** The Tools items matching what is typed, as Find a setting lists them (servers are on the advanced MCP servers card). */
export function findTools(query: string, directory: string | null): SettingEntry[] {
  const { items } = useToolSearch.getState();
  if (!items) { if (query.trim() && !reading) { reading = true; void hubCall<ConfigInventory>({ action: 'inventory', directory }).then(setToolInventory, () => {}).finally(() => { reading = false; }); } return []; }
  if (!query.trim()) return [];
  const seen = new Set<string>();
  return items.filter((item) => matchesWords(`${item.name} ${item.words}`, query) && !seen.has(item.name) && Boolean(seen.add(item.name))).slice(0, 50).map((item) => ({ section: 'tools', name: item.name, ...(item.server ? { advanced: true as const } : {}) }));
}
