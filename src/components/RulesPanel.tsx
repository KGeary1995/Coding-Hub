import { useShallow } from 'zustand/react/shallow';
import { HelpTip } from './HelpTip';
import { useEffect, useRef, useState } from 'react';
import { ProjectValidation } from './ProjectValidation';
import { Check, CircleAlert, Clock, FileText, FolderCheck, FolderOpen, RefreshCw, Save, ShieldCheck, TriangleAlert } from 'lucide-react';
import type { DeviceSyncStatus, RulesTarget, SharedRules } from '../../shared/hub';
import { useWorkspaceStore } from '../state/workspace-store';
import { hubCall, useHubStore } from '../state/hub-store';
import { PrefSwitch } from './settings/SettingRows';
import { dismissRulesPending } from '../state/rules-notice';
import { channelDirectory } from '../state/channel-names';
import { holdDraft } from '../state/settings-section';
import { NO_DRAFT, useRulesDraft, type KeptRulesDraft } from '../state/rules-draft';

const EXAMPLE = 'Preserve public APIs unless I explicitly request a breaking change.\nInspect existing code before adding a dependency.\nRun relevant tests after meaningful changes; report checks you could not run.\nDo not commit, push, deploy, or modify credentials unless I ask.\nBefore finishing, save a handoff with decisions, changed files, validation, and remaining work.';

/**
 * A project registered for shared rules that cannot be read (its folder was deleted, most often) can be removed from the
 * list; the host refuses while the folder still exists, and never touches a file in it.
 */
export const forgettable = (target: RulesTarget, rules: SharedRules) => Boolean(target.error) && rules.directories.includes(target.directory);
/**
 * What the panel holds after a Remove. The host's write changes the revision, so saved rules that changed meanwhile (from
 * another computer) would otherwise pass Save's RULES_CHANGED check: an untouched editor takes the new text, and a draft
 * keeps the old revision, so Save is refused until the person reloads.
 */
export function afterForget(snapshot: SharedRules, next: SharedRules, draft: string): { snapshot: SharedRules; content: string; stale: boolean } {
  if (next.content === snapshot.content) return { snapshot: next, content: draft, stale: false };
  return draft === snapshot.content ? { snapshot: next, content: next.content, stale: false } : { snapshot: { ...next, revision: snapshot.revision }, content: draft, stale: true };
}

/** Settings → Memory and rules: shared rules applied by themselves as a channel starts (rules.ts launchRules). */
export function AutoApplyRules() {
  return <PrefSwitch field="autoApplyRules" label="Apply shared rules automatically when a channel starts" hint="A project without your current rules gets them in its CLAUDE.md and AGENTS.md as its channel starts, and Trace tells you." applies="New channels use this." help="Off: a channel in a project without the current rules does not start until you press Apply shared rules. Either way, Trace never changes a file that Shared rules would refuse to change (a link in the path, a damaged rules section, a file over 1 MiB): that channel still asks you." />;
}
export const STALE_DRAFT = 'Saved rules changed since you wrote this draft. Reload saved rules to see them; your draft is still in the editor, and Save will not replace the newer rules with it.';
/**
 * What the panel opens with: the saved rules, or a kept draft over them. When the saved rules changed meanwhile (another
 * computer, a Remove), the draft keeps its old revision, as after a Remove (afterForget), so Save is refused, never
 * saved over the newer rules.
 */
export function resumeDraft(saved: SharedRules, kept: KeptRulesDraft): { snapshot: SharedRules; content: string; stale: boolean } {
  if (kept.text === null || kept.revision === null) return { snapshot: saved, content: saved.content, stale: false };
  if (kept.revision === saved.revision) return { snapshot: saved, content: kept.text, stale: false };
  return afterForget({ ...saved, content: kept.base, revision: kept.revision }, saved, kept.text);
}
/** The draft to keep for the editor now. Nothing changes while the rules are loading (an empty editor is not a draft). */
export function keptDraft(previous: KeptRulesDraft, snapshot: SharedRules | null, content: string): KeptRulesDraft {
  if (!snapshot) return previous;
  if (content === snapshot.content) return NO_DRAFT;
  // A stale draft's snapshot has the newer text under the old revision: its base stays the text it was written over.
  return { text: content, revision: snapshot.revision, base: previous.text !== null && previous.revision === snapshot.revision ? previous.base : snapshot.content };
}
export function RulesPanel() {
  const { rootDirectory, sessions } = useWorkspaceStore(useShallow((s) => ({ rootDirectory: s.rootDirectory, sessions: s.sessions })));
  const workspaceDirectories = [...new Set([rootDirectory, ...sessions.map((s) => channelDirectory(s, rootDirectory))].filter((d): d is string => !!d))];
  const [snapshot, setSnapshot] = useState<SharedRules | null>(null);
  const [content, setContent] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  // Rules that arrived from another computer are saved but not yet applied to this computer's projects.
  const [syncedFrom, setSyncedFrom] = useState<DeviceSyncStatus['rulesFrom']>(null);
  useEffect(() => { void hubCall<DeviceSyncStatus>({ action: 'device-sync-status' }).then((status) => setSyncedFrom(status.enabled ? status.rulesFrom : null)).catch(() => {}); }, [snapshot?.revision]);
  const [confirmReload, setConfirmReload] = useState(false);
  const dirty = snapshot !== null && content !== snapshot.content;
  // While the editor differs from the saved rules, the draft is kept outside the panel and Settings holds it: its bar under
  // the section saves or discards it, and moving to another place in Settings asks first (settings-section.ts holdDraft).
  const saveRef = useRef<() => Promise<void>>(async () => {}); const savedText = useRef('');
  useEffect(() => { useRulesDraft.setState((previous) => keptDraft(previous, snapshot, content)); }, [snapshot, content]);
  useEffect(() => { savedText.current = snapshot?.content ?? ''; }, [snapshot]);
  useEffect(() => { holdDraft(dirty ? { name: 'Shared rules', saveLabel: 'Save and apply', busy, save: () => saveRef.current(), discard: () => { useRulesDraft.setState(NO_DRAFT); setContent(savedText.current); } } : null); }, [dirty, busy]);
  useEffect(() => () => holdDraft(null), []);

  async function fetchRules(directories: string[]) {
    const saved = await hubCall<SharedRules>({ action: 'rules-read', directories });
    const all = [...new Set([...directories, ...saved.directories])];
    return all.length === directories.length ? saved : hubCall<SharedRules>({ action: 'rules-read', directories: all });
  }
  useEffect(() => {
    let cancelled = false;
    setBusy(true);
    fetchRules(workspaceDirectories).then((value) => {
      if (cancelled) return; const kept = resumeDraft(value, useRulesDraft.getState());
      setSnapshot(kept.snapshot); setContent(kept.content); setSelected(value.targets.filter((t) => !t.error).map((t) => t.directory)); if (kept.stale) setError(STALE_DRAFT);
    }).catch((e) => { if (!cancelled) setError(e.message); }).finally(() => { if (!cancelled) setBusy(false); });
    return () => { cancelled = true; };
  }, []);

  async function reload() {
    setBusy(true); setError(''); setNotice('');
    try { const next = await fetchRules([...new Set([...workspaceDirectories, ...(snapshot?.targets.map((t) => t.directory) ?? [])])]); setSnapshot(next); setContent(next.content); setSelected(next.targets.filter((t) => !t.error).map((t) => t.directory)); setConfirmReload(false); }
    catch (e) { setError(e instanceof Error ? e.message : 'Rules could not be loaded.'); }
    finally { setBusy(false); }
  }
  async function addProject() {
    setBusy(true); setError(''); setNotice('');
    try {
      const directory = await window.codingHub?.pickDirectory();
      if (directory) { const next = await fetchRules([...new Set([...(snapshot?.targets.map((t) => t.directory) ?? []), directory])]); if (snapshot && next.revision !== snapshot.revision) throw new Error('Saved rules changed. Reload before selecting another project. Your draft is still in the editor.'); setSnapshot(next); setSelected([...new Set([...selected, ...next.targets.filter((t) => !t.error && !snapshot?.targets.some((old) => old.directory === t.directory)).map((t) => t.directory)])]); }
    } catch (e) { setError(e instanceof Error ? e.message : 'The project could not be added.'); }
    finally { setBusy(false); }
  }
  /** Takes a missing project off the list, keeping the draft and the other selections as they are. */
  async function forget(directory: string) {
    setBusy(true); setError(''); setNotice('');
    try {
      await hubCall({ action: 'rules-forget', directory }); const next = await fetchRules([...new Set([...workspaceDirectories, ...(snapshot?.targets.map((t) => t.directory) ?? [])])].filter((d) => d !== directory));
      const kept = snapshot ? afterForget(snapshot, next, content) : { snapshot: next, content: next.content, stale: false };
      setSnapshot(kept.snapshot); setContent(kept.content); setSelected(selected.filter((d) => d !== directory)); setNotice('Removed the missing project from shared rules.');
      if (kept.stale) setError('Saved rules changed. Reload before saving. Your draft is still in the editor.');
    }
    catch (e) { setError(e instanceof Error ? e.message : 'The project could not be removed.'); }
    finally { setBusy(false); }
  }
  /** Settings → Memory and rules: a project gets the rules as its next channel starts (on unless off). */
  const automatic = useHubStore((state) => state.preferences.autoApplyRules !== false);
  /** Use the new rules: rules synced from another computer, approved here so channels' starts apply them. A draft is kept. */
  async function approve() {
    if (!snapshot) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await hubCall<SharedRules>({ action: 'rules-approve', revision: snapshot.revision });
      const next = await fetchRules([...new Set([...workspaceDirectories, ...snapshot.targets.map((t) => t.directory)])]); setSnapshot(next); if (!dirty) setContent(next.content); dismissRulesPending();
      setNotice(automatic ? 'Using the new rules. Each project gets them when its next channel starts.' : 'Using the new rules. Apply them to a project in Apply to projects before starting its channels.');
    } catch (e) { setError(e instanceof Error ? e.message : 'The new rules could not be approved.'); }
    finally { setBusy(false); }
  }
  saveRef.current = save;
  async function save() {
    if (!snapshot) return;
    setBusy(true); setError(''); setNotice('');
    try {
      // Saved here by the person: this also approves rules synced from another computer (approve).
      const applied = await hubCall<SharedRules>({ action: 'rules-save', approve: true, content, revision: snapshot.revision, targets: snapshot.targets.filter((t) => selected.includes(t.directory) && !t.error).map(({ directory, claudeHash, codexHash }) => ({ directory, claudeHash, codexHash })) });
      setSnapshot({ ...applied, targets: [...applied.targets, ...snapshot.targets.filter((t) => !selected.includes(t.directory)).map((t) => ({ ...t, applied: false }))] });
      setNotice(selected.length ? `Shared rules saved and applied to both engines in ${selected.length} project${selected.length === 1 ? '' : 's'}. Restart running channels to load them.` : automatic ? 'Shared rules saved locally. Each project gets them when its next channel starts.' : 'Shared rules saved locally. Apply them to a project before starting its channels.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Rules could not be saved.'); }
    finally { setBusy(false); }
  }

  return <section className="feature-panel hub-panel rules-panel">
    <header className="ui-page-head"><span className="ui-page-icon"><ShieldCheck aria-hidden="true" /></span><div><h3>Shared rules</h3><p>One set of project instructions for Claude Code and Codex.</p></div><div className="ui-page-actions"><span className={`ui-badge dot rules-state ${dirty ? 'warning' : snapshot ? 'success' : 'neutral'}`}>{dirty ? 'Unsaved changes' : snapshot ? 'Saved rules loaded' : 'Loading rules…'}</span>{/* With a draft, Save and apply is in the bar under the section, beside Discard. */}{!dirty && <button className="button primary" disabled={busy || !snapshot} onClick={() => void save()}><Save size={14} />Save and apply</button>}</div></header>
    {confirmReload && <div className="ui-banner warning rules-confirm"><TriangleAlert aria-hidden="true" /><span>Reloading replaces your unsaved draft.</span><button className="button danger small" onClick={() => void reload()} disabled={busy}>Discard draft and reload</button><button className="quiet-button small" onClick={() => setConfirmReload(false)}>Keep editing</button></div>}
    {error && <div className="hub-feedback error-message" role="alert">{error}</div>}{notice && <div className="hub-feedback success" role="status"><Check size={15} />{notice}</div>}
    {snapshot?.pending ? <div className="ui-banner warning rules-synced" role="status"><TriangleAlert aria-hidden="true" /><span>{snapshot.pending.from ? `New rules arrived from ${snapshot.pending.from}${snapshot.pending.at ? ` (${new Date(snapshot.pending.at).toLocaleString()})` : ''} and are waiting for you.` : 'These rules are waiting for you.'} Until you use them, a channel in a project without them does not start, and Trace applies nothing by itself.</span><button className="button primary small" disabled={busy} onClick={() => void approve()}>Use the new rules</button></div>
      : syncedFrom && snapshot?.targets.some((target) => !target.applied) && <div className="ui-banner warning rules-synced" role="status"><TriangleAlert aria-hidden="true" /><span>These rules came from {syncedFrom.name} ({new Date(syncedFrom.at).toLocaleString()}). {automatic ? 'Each project gets them when its next channel starts.' : 'Apply them to this computer’s projects in Apply to projects; until then those projects’ channels do not start.'}</span></div>}
    <div className="rules-columns"><article className="hub-form"><div className="ui-card-head"><FileText aria-hidden="true" /><h3>Your shared instructions</h3><div className="ui-card-actions"><button className="quiet-button small" disabled={busy || !!content.trim()} onClick={() => setContent(EXAMPLE)}>Use example rules</button><button className="button secondary small" disabled={busy} onClick={() => dirty ? setConfirmReload(true) : void reload()}><RefreshCw size={14} />Reload saved rules</button></div></div><label htmlFor="shared-rules-editor">Rules for both engines</label><textarea id="shared-rules-editor" className="rules-editor" rows={18} maxLength={60000} value={content} disabled={busy || !snapshot} onChange={(e) => setContent(e.target.value)} placeholder={'Describe coding conventions, test requirements, approval boundaries, and handoff expectations.\n\nExample: Run relevant tests and report anything you could not verify.'} /><span className="ui-hint tnum">{content.length.toLocaleString()} / 60,000 characters · Markdown text</span><p className="ui-hint">Replaces only Trace’s marked section; an empty editor removes it from selected projects.</p></article>
      <div><article className="hub-form rules-targets"><div className="ui-card-head"><FolderCheck aria-hidden="true" /><h3>Apply to projects</h3><div className="ui-card-actions"><button className="button secondary small" disabled={busy || !snapshot} onClick={() => void addProject()}><FolderOpen size={14} />Add project</button></div></div><p className="ui-hint">The same rules go into each project’s <code>CLAUDE.md</code> and <code>AGENTS.md</code>; their other text stays intact.</p>{snapshot?.targets.length ? <div className="ui-list">{snapshot.targets.map((target) => <label className="ui-row rules-target" key={target.directory}><input type="checkbox" checked={selected.includes(target.directory)} disabled={busy || !!target.error} onChange={(e) => setSelected(e.target.checked ? [...selected, target.directory] : selected.filter((d) => d !== target.directory))} /><span><code>{target.directory}</code><small className={target.error ? 'error-message' : ''}>{target.error ?? (target.applied && !dirty ? 'Current rules applied to both engines' : 'Needs current rules applied')}</small>{forgettable(target, snapshot) && <button type="button" className="quiet-button" disabled={busy} onClick={(e) => { e.preventDefault(); void forget(target.directory); }}>Remove</button>}</span></label>)}</div> : snapshot ? <div className="ui-empty"><FolderCheck aria-hidden="true" /><h4>No projects yet</h4><p>Open a workspace or add a project. You can save a rule draft first.</p></div> : error ? <div className="ui-empty danger" role="alert"><CircleAlert aria-hidden="true" /><h4>Rules could not be loaded</h4><p>Reload saved rules to try again.</p></div> : <div className="ui-empty" role="status"><RefreshCw className="spin" aria-hidden="true" /><h4>Loading projects…</h4><p>Reading each project’s instruction files.</p></div>}</article>
      <article className="hub-form"><div className="ui-card-head"><Clock aria-hidden="true" /><h3>When they take effect</h3><HelpTip label="Help: when rules take effect" text="Before starting a channel, Trace checks that both instruction files hold the current rules. Higher-priority and more specific engine instructions still apply." /></div><p className="ui-hint">Restart running channels after applying changes.</p><AutoApplyRules /><p className="ui-hint">Rules guide the agents; only tests, permissions, hooks and CI enforce anything.</p><button className="button secondary" onClick={() => { useWorkspaceStore.setState({ helpTopicId: 'rules' }); useWorkspaceStore.getState().setView('help'); }}>Read the rules guide</button></article></div></div>
  <ProjectValidation directories={[...new Set([...workspaceDirectories, ...(snapshot?.directories ?? [])])]} /></section>;
}
