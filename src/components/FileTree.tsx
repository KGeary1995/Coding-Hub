import { createContext, useContext, useEffect, useMemo, useState, type CSSProperties, type Dispatch, type KeyboardEvent, type SetStateAction } from 'react';
import { CircleAlert, ChevronDown, ChevronRight, File, Folder, FolderOpen, Link2, LoaderCircle } from 'lucide-react';
import type { DirectoryEntry, DirectoryListing, RepositoryContext } from '../../shared/types';

interface TreeProps { repository: RepositoryContext; selected: string | null; onSelect: (path: string) => void; revision: number }

/** What a key does in the tree: focus another item, or open or close a folder (the ARIA tree pattern; audit F6). */
export type TreeMove = { focus: number } | { toggle: number } | null;
/** `items`: the items drawn, in order, with their level (1 at the top) and, for a folder, whether it is open. */
export function treeMove(key: string, items: readonly { level: number; expanded?: boolean }[], index: number): TreeMove {
  const last = items.length - 1; const item = items[index]; if (!item) return null;
  if (key === 'ArrowDown') return { focus: Math.min(last, index + 1) }; if (key === 'ArrowUp') return { focus: Math.max(0, index - 1) };
  if (key === 'Home') return { focus: 0 }; if (key === 'End') return { focus: last };
  if (key === 'ArrowRight') return item.expanded === false ? { toggle: index } : item.expanded && (items[index + 1]?.level ?? 0) > item.level ? { focus: index + 1 } : null;
  if (key === 'ArrowLeft') { if (item.expanded) return { toggle: index }; for (let i = index - 1; i >= 0; i--) if (items[i].level < item.level) return { focus: i }; }
  return null;
}
const treeItems = (tree: HTMLElement) => [...tree.querySelectorAll<HTMLButtonElement>('[role="treeitem"]')];
/**
 * The tree is one Tab stop, kept in React state (setting tabIndex on the DOM was undone by the next render): the item
 * last focused holds it, or the first item when none is (`active` null). Items that cannot open stay focusable
 * (aria-disabled), so the stop never lands on an item focus cannot reach.
 */
const TreeFocus = createContext<{ active: string | null; setActive: Dispatch<SetStateAction<string | null>> }>({ active: null, setActive: () => {} });
const slash = (path: string) => path.replace(/\\/g, '/');
/** Whether `path` is `folder` or inside it ('' is the top of the tree). */
const within = (path: string, folder: string) => !folder || slash(path) === slash(folder) || slash(path).startsWith(slash(folder) + '/');
export const tabStop = (path: string, active: string | null, first: boolean) => (active === null ? first : path === active) ? 0 : -1;
/** Where the stop goes when a folder closes: to the folder, if the item holding it was inside. */
export const activeAfterClose = (active: string | null, folder: string) => active !== null && active !== folder && within(active, folder) ? folder : active;
/** Where it goes when a folder's listing comes back (`paths`) or fails (null): to the folder (or the first item at the top) if the item holding it, or the folder on its way, is gone. */
export function activeAfterListing(active: string | null, folder: string, paths: readonly string[] | null): string | null {
  if (active === null || active === folder || !within(active, folder)) return active;
  const rest = slash(active).slice(folder ? slash(folder).length + 1 : 0).split('/')[0]; const child = folder ? `${slash(folder)}/${rest}` : rest;
  return paths && paths.some((path) => slash(path) === child) ? active : folder || null;
}
/** Arrow keys move through the tree, which is one Tab stop: the item last focused (or the first) holds the tab index. */
function onTreeKey(event: KeyboardEvent<HTMLUListElement>) {
  const items = treeItems(event.currentTarget); const index = items.indexOf(event.target as HTMLButtonElement);
  const move = treeMove(event.key, items.map((item) => ({ level: Number(item.getAttribute('aria-level')) || 1, expanded: item.hasAttribute('aria-expanded') ? item.getAttribute('aria-expanded') === 'true' : undefined })), index);
  if (!move) return; event.preventDefault();
  if ('focus' in move) items[move.focus]?.focus(); else items[move.toggle]?.click();
}

export function FileTree(props: TreeProps) {
  const [active, setActive] = useState<string | null>(null); const focus = useMemo(() => ({ active, setActive }), [active]);
  // Another repository's tree starts with the stop on its first item: a path kept from the last one may name a closed folder's file here.
  useEffect(() => setActive(null), [props.repository.id]);
  return <TreeFocus.Provider value={focus}><DirectoryContents {...props} relative="" depth={0} /></TreeFocus.Provider>;
}

function DirectoryContents({ relative, depth, ...props }: TreeProps & { relative: string; depth: number }) {
  const [listing, setListing] = useState<DirectoryListing | null>(null);
  const [error, setError] = useState<string | null>(null); const { setActive } = useContext(TreeFocus);
  useEffect(() => {
    let cancelled = false; setError(null);
    void window.codingHub!.listDirectory({ repositoryId: props.repository.id, path: relative }).then((result) => {
      if (cancelled) return;
      if (result.ok) setListing(result.value); else setError(result.error.message);
      setActive((active) => activeAfterListing(active, relative, result.ok ? result.value.entries.map((entry) => entry.path) : null));
    }).catch(() => { if (!cancelled) { setError('This folder could not be loaded.'); setActive((active) => activeAfterListing(active, relative, null)); } });
    return () => { cancelled = true; };
  }, [props.repository.id, props.revision, relative]);
  if (error) return <p className="tree-message error-message" role="alert"><CircleAlert size={12} aria-hidden="true" />{error}</p>;
  if (!listing) return <div className="tree-message"><LoaderCircle size={12} className="spin" aria-hidden="true" />Loading folder…</div>;
  return <ul role={depth === 0 ? 'tree' : 'group'} aria-label={depth === 0 ? 'Project files' : undefined} className="file-tree" onKeyDown={depth === 0 ? onTreeKey : undefined}>{listing.entries.map((entry, index) => <TreeEntry key={entry.path} {...props} entry={entry} depth={depth} position={index + 1} size={listing.entries.length} />)}{!listing.entries.length && <li className="tree-message">Empty folder</li>}{listing.limited && <li className="tree-message">Showing the first 500 entries in this folder.</li>}</ul>;
}

function TreeEntry({ entry, depth, position, size, ...props }: TreeProps & { entry: DirectoryEntry; depth: number; position: number; size: number }) {
  const folder = entry.kind === 'directory';
  // A file opened from elsewhere (the command menu, Search) shows in the tree: each folder on its way opens (before
  // 1.31.1 the tree stayed closed and the file was nowhere to be seen in it).
  const holdsSelected = folder && !!props.selected && props.selected.replace(/\\/g, '/').startsWith(entry.path.replace(/\\/g, '/') + '/');
  const [expanded, setExpanded] = useState(holdsSelected);
  useEffect(() => { if (holdsSelected) setExpanded(true); }, [holdsSelected, props.selected]);
  const available = folder || entry.kind === 'file'; const { active, setActive } = useContext(TreeFocus);
  const Icon = folder ? expanded ? FolderOpen : Folder : entry.kind === 'symlink' ? Link2 : File;
  // The depth only: the indent per level is in styles/changes.css.
  return <li role="none"><button role="treeitem" className={`file-tree-entry ${props.selected === entry.path ? 'selected' : ''}`} style={{ '--depth': Math.min(depth, 16) } as CSSProperties}
    aria-label={`${folder ? 'Folder' : 'File'} ${entry.path}`} aria-level={depth + 1} aria-posinset={position} aria-setsize={size} tabIndex={tabStop(entry.path, active, depth === 0 && position === 1)} onFocus={() => setActive(entry.path)} aria-expanded={folder ? expanded : undefined} aria-selected={!folder ? props.selected === entry.path : undefined}
    aria-disabled={available ? undefined : true} title={available ? entry.path : 'Symbolic links and special files are not opened.'}
    onClick={() => { if (!available) return; if (!folder) { props.onSelect(entry.path); return; } if (expanded) setActive((current) => activeAfterClose(current, entry.path)); setExpanded(!expanded); }}>
    {folder ? expanded ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" /> : <span className="tree-spacer" />}<Icon size={14} className={folder ? 'folder-icon' : ''} /><span>{entry.name}</span>{entry.kind === 'symlink' && <small>link</small>}
  </button>{folder && expanded && <DirectoryContents {...props} relative={entry.path} depth={depth + 1} />}</li>;
}
