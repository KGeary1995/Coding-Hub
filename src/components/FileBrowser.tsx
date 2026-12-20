import { useEffect, useRef, useState } from 'react';
import { CircleAlert, FileCode2, FileBox, FileSearch, Info, LoaderCircle } from 'lucide-react';
import type { FilePreview, RepositoryContext } from '../../shared/types';
import { FileTree } from './FileTree';
import { useWorkspaceStore } from '../state/workspace-store';
import { repositoryRelative } from '../runtime/command-search';

const MAX_SOURCE_LINES = 4000;
/** A source line's height (--tr-t-term's 20 px; lines never wrap) and the lines drawn past each edge of the view. */
const LINE_HEIGHT = 20; const OVERSCAN = 40;
/**
 * The lines in view, with some to spare: [first, end). A long file drew all its lines (4,000 rows, some 12,000 nodes);
 * now only what can be seen (audit F19). A short file is drawn whole.
 */
export function lineWindow(scrollTop: number, viewHeight: number, count: number, lineHeight = LINE_HEIGHT, overscan = OVERSCAN): [number, number] {
  if (count <= overscan * 4) return [0, count];
  const first = Math.max(0, Math.floor(scrollTop / lineHeight) - overscan);
  return [first, Math.min(count, Math.ceil((scrollTop + Math.max(viewHeight, lineHeight)) / lineHeight) + overscan)];
}
/** A place in the file: a line (0-based) and the characters before it on that line, or null for the whole line (a line number, the row's edge). */
export interface SourcePoint { line: number; offset: number | null }
/**
 * The file's text from one place to another, in either order. Only the lines in view are drawn, so the browser's own
 * copy held just those (audit C7): this is read from the file's lines instead.
 */
export function selectedText(lines: readonly string[], a: SourcePoint, b: SourcePoint): string {
  const [from, to] = a.line < b.line || a.line === b.line && (a.offset ?? 0) <= (b.offset ?? Infinity) ? [a, b] : [b, a];
  const clamp = (line: number, offset: number | null, start: boolean) => Math.min(lines[line]?.length ?? 0, offset ?? (start ? 0 : Infinity));
  if (from.line === to.line) return (lines[from.line] ?? '').slice(clamp(from.line, from.offset, true), clamp(to.line, to.offset, false));
  return [(lines[from.line] ?? '').slice(clamp(from.line, from.offset, true)), ...lines.slice(from.line + 1, to.line), (lines[to.line] ?? '').slice(0, clamp(to.line, to.offset, false))].join('\n');
}
/** Ctrl+A (Cmd+A on a Mac) in the file view: the whole file, not the page. */
export const isSelectAll = (event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }) => (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'a';
/** The file's lines, drawn only where they can be seen: spacers stand in for the rest, so the scroll bar is the file's. `text` is the whole file, copied after Ctrl+A. */
function SourceLines({ lines, text }: { lines: string[]; text: string }) {
  const box = useRef<HTMLDivElement>(null); const [view, setView] = useState({ top: 0, height: 800 });
  useEffect(() => { const element = box.current; if (!element) return; const read = () => setView({ top: element.scrollTop, height: element.clientHeight }); read(); const observer = new ResizeObserver(read); observer.observe(element); return () => observer.disconnect(); }, []);
  /** Ctrl+A was the last selection made here; and where the selection began, kept because its line may scroll out of the drawn ones. */
  const all = useRef(false); const start = useRef<SourcePoint | null>(null);
  const point = (node: Node | null, offset: number): SourcePoint | null => {
    const row = (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>('.source-line'); if (!node || !row || !box.current?.contains(row)) return null;
    const code = row.querySelector('code'); if (!code?.contains(node)) return { line: Number(row.dataset.line), offset: null };
    const range = document.createRange(); range.setStart(code, 0); range.setEnd(node, offset); return { line: Number(row.dataset.line), offset: range.toString().length };
  };
  useEffect(() => { const read = () => { const selection = document.getSelection(); const at = selection && point(selection.anchorNode, selection.anchorOffset); if (at) start.current = at; }; document.addEventListener('selectionchange', read); return () => document.removeEventListener('selectionchange', read); }, []);
  useEffect(() => { all.current = false; start.current = null; }, [text]);
  const [first, end] = lineWindow(view.top, view.height, lines.length);
  return <div ref={box} className="source-code" role="region" aria-label="File contents" tabIndex={0} /* It scrolls: the keyboard reaches it (audit F9). */ onScroll={(event) => setView({ top: event.currentTarget.scrollTop, height: event.currentTarget.clientHeight })}
    onMouseDown={() => { all.current = false; }}
    onKeyDown={(event) => { if (isSelectAll(event)) { event.preventDefault(); all.current = true; document.getSelection()?.selectAllChildren(event.currentTarget); } else if (!['Control', 'Meta', 'Shift', 'Alt'].includes(event.key) && !((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c')) all.current = false; }}
    onCopy={(event) => {
      const selection = document.getSelection(); if (!selection || selection.isCollapsed) return;
      const to = point(selection.focusNode, selection.focusOffset); const from = point(selection.anchorNode, selection.anchorOffset) ?? start.current;
      const copied = all.current ? text : from && to ? selectedText(lines, from, to) : null; if (copied === null) return;
      event.preventDefault(); event.clipboardData.setData('text/plain', copied);
    }}>
    {first > 0 && <div style={{ height: first * LINE_HEIGHT }} aria-hidden="true" />}
    {lines.slice(first, end).map((line, index) => <div className="source-line" key={first + index} data-line={first + index}><span className="line-number">{first + index + 1}</span><code>{line || ' '}</code></div>)}
    {end < lines.length && <div style={{ height: (lines.length - end) * LINE_HEIGHT }} aria-hidden="true" />}
  </div>;
}

export function FileBrowser({ repository, revision }: { repository: RepositoryContext; revision: number }) {
  const [selected, setSelected] = useState<string | null>(null);
  // A file picked in the command menu opens here, whether Files was already open or not.
  const openFilePath = useWorkspaceStore((state) => state.openFilePath);
  useEffect(() => {
    if (!openFilePath) return;
    const relative = repositoryRelative(openFilePath, repository.directory);
    if (relative) setSelected(relative);
    useWorkspaceStore.setState({ openFilePath: null });
  }, [openFilePath, repository.directory]);
  const [preview, setPreview] = useState<FilePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!selected) return;
    let cancelled = false; setError(null); setPreview(null);
    void window.codingHub!.readFile({ repositoryId: repository.id, path: selected }).then((result) => {
      if (cancelled) return;
      if (result.ok) setPreview(result.value); else setError(result.error.message);
    }).catch(() => { if (!cancelled) setError('The file preview could not be loaded.'); });
    return () => { cancelled = true; };
  }, [repository.id, selected, revision]);
  const lines = preview?.text?.split(/\r?\n/) ?? [];
  return <div className="repository-workbench ui-card"><aside className="repository-sidebar"><header><h2>Explorer</h2><small title={repository.directory}>{repository.directory.split(/[\\/]/).filter(Boolean).at(-1) || repository.directory}</small></header><div className="repository-list-scroll"><FileTree repository={repository} selected={selected} onSelect={setSelected} revision={revision} /></div></aside><article className="file-preview"><header className="code-heading"><h2 title={selected ?? undefined}><FileCode2 size={16} aria-hidden="true" />{selected ?? 'File preview'}</h2><span className="review-badge ui-badge neutral">Read only</span></header>{preview && <div className="code-metadata"><span>{(preview.size / 1024).toFixed(1)} KiB</span><span>{preview.encoding ?? 'Binary / unsupported encoding'}</span></div>}{error ? <div className="repository-empty ui-empty danger" role="alert"><CircleAlert size={34} aria-hidden="true" /><h2>Preview unavailable</h2><p className="error-message">{error}</p></div> : !selected ? <div className="repository-empty ui-empty"><FileSearch size={34} aria-hidden="true" /><h2>Explore your project</h2><p>Select a file to preview its contents.</p></div> : !preview ? <div className="repository-empty ui-empty" role="status"><LoaderCircle size={34} className="spin" aria-hidden="true" /><p>Loading file…</p></div> : preview.binary ? <div className="repository-empty ui-empty"><FileBox size={34} aria-hidden="true" /><h2>Text preview unavailable</h2><p>This is a binary file or uses an unsupported text encoding.</p></div> : <>{(preview.truncated || lines.length > MAX_SOURCE_LINES) && <div className="ui-banner info"><Info size={16} aria-hidden="true" /><span>{preview.truncated && 'Preview limited to the first 1 MiB. '}{lines.length > MAX_SOURCE_LINES && `Showing the first ${MAX_SOURCE_LINES.toLocaleString()} lines.`}</span></div>}<SourceLines lines={lines.slice(0, MAX_SOURCE_LINES)} text={preview.text ?? ''} /></>}</article></div>;
}
