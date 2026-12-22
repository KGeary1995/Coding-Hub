import { memo, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type FocusEvent as ReactFocusEvent } from 'react';
import { Bell, BookOpen, Bot, Check, ChevronDown, CircleUserRound, Database, Info, ListChecks, MessagesSquare, Plug, Power, RefreshCw, Search, Smartphone, TriangleAlert, Type, Zap, type LucideIcon } from 'lucide-react';
import { BUILT_IN_ENGINES, ENGINE_TITLE } from '../../../shared/engine-use';
import { useWorkspaceStore } from '../../state/workspace-store';
import { useAdvanced } from '../../state/simple-mode';
import { useAgentStore } from '../../state/agent-store';
import { answerLeaving, findSettings, openSettings, settingsPlace, SETTINGS_GROUPS, SETTINGS_SECTIONS, useSettingChanges, useSettingsDraft, useSettingsSection, type SettingChange, type SettingsSectionId } from '../../state/settings-section';
import { refreshAccountStatus, useAccountStatus } from './AgentsSection';
import { SectionContent } from './Sections';
import { findTools, useToolSearch } from '../../state/tool-search';
import { savePreferences, undoChange } from './SettingRows';

/** Each section's mark in the list, and on the menu button that stands for the list in a narrow window. */
const ICONS: Record<SettingsSectionId, LucideIcon> = { agents: Bot, accounts: CircleUserRound, memory: BookOpen, tools: Plug, extend: Zap, tasks: ListChecks, devices: Smartphone, alerts: Bell, discord: MessagesSquare, appearance: Type, starting: Power, about: RefreshCw, data: Database };
const sectionOf = (id: SettingsSectionId) => SETTINGS_SECTIONS.find((item) => item.id === id)!;
/** What the panel beside the section says: the section, or the setting pointed at or focused. */
type About = { label: string; help: string; applies: string } | null;
/** A group's id in the list. Ids hold no spaces: aria-labelledby reads a space as two ids, so "This computer" named nothing. */
export const groupId = (group: string) => `settings-group-${group.toLowerCase().replace(/\s+/g, '-')}`;
/** Pointing at another setting draws the panel again; pointing at the same one again, or while the panel is hidden, does not. */
/** What the panel says about a setting's row. */
const aboutRow = (row: HTMLElement): About => ({ label: row.dataset.setting!, help: row.dataset.help || row.querySelector('.tr-setting-hint')?.textContent || '', applies: row.dataset.applies ?? 'At once' });
/**
 * The setting in hand as the panel comes into view (the window widened): the one in focus in the section, else the one under
 * the pointer (the innermost), else none. Hovers while it was hidden are not kept, so it showed the last one from when it was wide.
 */
export function settingInHand(content: Pick<ParentNode, 'querySelectorAll'> & { contains(node: unknown): boolean } | null, active: { closest(selector: string): HTMLElement | null } | null): HTMLElement | null {
  if (!content) return null; const focused = active && content.contains(active) ? active.closest('[data-setting]') : null;
  return focused ?? [...content.querySelectorAll<HTMLElement>('[data-setting]:hover')].at(-1) ?? null;
}
export const nextAbout = (now: About, next: About, panelShown: boolean): About => !panelShown || (now && next && now.label === next.label && now.help === next.help && now.applies === next.applies) ? now : next;
/**
 * What Escape does in the dock: with "Leave without saving?" asked, it answers Keep editing; with the list of changes open,
 * it closes the list (until 2026-12-13 it did neither).
 */
export const dockEscape = (key: string, open: { leaving: boolean; list: boolean }): 'keep' | 'close-list' | null => key !== 'Escape' ? null : open.leaving ? 'keep' : open.list ? 'close-list' : null;
/** A section's settings, drawn again only when the section or its page changes (not when the panel beside changes). */
const Section = memo(SectionContent);
/**
 * What the panel says about saving in a section, where that is not only settings that save themselves (until 2026-12-12
 * every section said "Every setting here saves as soon as you change it", Shared rules' Save and apply included).
 */
export function savingNote(section: SettingsSectionId, page: string | null, advanced: boolean): string {
  if (section === 'memory' && page === 'notes') return 'Decisions, open items and handoffs are kept when you press Pin, Add or Save handoff.';
  if (section === 'memory' && advanced) return 'Switches save at once. Shared rules are a draft until you press Save and apply; leaving them unsaved asks first.';
  if (section === 'agents' && page?.startsWith('agent:')) return 'Its switch saves at once. What every agent may do is changed once, in the Agents section.';
  if (section === 'agents') return 'Switches save at once. Adding an agent takes its own steps, in Add an agent.';
  if (section === 'accounts') return 'Signing in runs each CLI’s own sign-in here. A Claude profile is added with Add Claude profile.';
  if (section === 'devices') return 'Switches and the Drive folder save at once. A phone or a computer is linked with a code.';
  if (section === 'tools' || section === 'extend') return 'Each item is added, changed or removed with its own buttons.';
  if (section === 'discord') return 'Each step is kept when you press its button.';
  if (section === 'about' || section === 'data') return 'These are actions more than settings: each runs when you press it.';
  return 'Every setting here saves as soon as you change it and says Saved beside itself.';
}

/**
 * Settings (1.65, the owner's choice of option A+B in docs/design/proposals-settings-2026-12): every setting, Agent
 * setup's pages included, in one grouped list with Find a setting on top; one section at a time at a reading width, two
 * columns of cards and a panel about the setting in hand where the window has room (styles/settings.css), the list folded
 * into a menu button in a narrow one. Every setting saves when changed, says Saved, and can be undone from the panel.
 */
export function SettingsArea() {
  const view = useWorkspaceStore((state) => state.activeView); const stored = useSettingsSection(); const { section, page } = settingsPlace(view, stored);
  const advanced = useAdvanced(); const changes = useSettingChanges((state) => state.changes); const agents = useAgentStore((state) => state.agents);
  const [query, setQuery] = useState(''); const [menuOpen, setMenuOpen] = useState(false); const [about, setAbout] = useState<About>(null); const [undoError, setUndoError] = useState(''); const [findError, setFindError] = useState('');
  const [version, setVersion] = useState<string | null>(null); const dataPath = useWorkspaceStore((state) => state.storageInfo?.databasePath.replace(/[\\/][^\\/]+$/, ''));
  const body = useRef<HTMLDivElement>(null); const menu = useRef<HTMLButtonElement>(null);
  // Find a setting: the list keeps the sections that hold a match, with how many; the section in view stays if it holds
  // one, otherwise the first that does shows; the matches in it are marked. Advanced ones count once they are shown.
  // Settings → Tools' items are found by name too (tool-search.ts): read when a search starts, then as Tools reads them.
  const root = useWorkspaceStore((state) => state.rootDirectory); useToolSearch((state) => state.items); useEffect(() => { useToolSearch.setState({ query }); return () => useToolSearch.setState({ query: '' }); }, [query]);
  const searching = query.trim() !== ''; const all = [...findSettings(query), ...findTools(query, root)]; const found = advanced ? all : all.filter((entry) => !entry.advanced); const hidden = all.length - found.length;
  const counts = new Map<SettingsSectionId, number>(); for (const entry of found) counts.set(entry.section, (counts.get(entry.section) ?? 0) + 1);
  const shown = searching && found.length && !counts.has(section) ? SETTINGS_SECTIONS.find((item) => counts.has(item.id))!.id : section; const shownPage = searching ? null : page;
  /** Searching shows something other than the place you were on (another section, the section over its page, or nothing). */
  const away = searching && (!found.length || shown !== section || page !== null);
  const current = sectionOf(shown);
  const accounts = useAccountStatus((state) => state.accounts);
  const signedIn = accounts?.filter((item) => item.state === 'authenticated').length ?? 0;
  // GitHub is optional, and so is Gemini until it is installed: neither alone makes Accounts need you.
  const accountsOk = accounts?.every((item) => item.provider === 'github' || (item.provider === 'gemini' && !item.installed) || item.state === 'authenticated');

  useEffect(() => { refreshAccountStatus(); void window.codingHub?.updates({ action: 'status' }).then((result) => { if (result.ok) setVersion(result.value.version); }).catch(() => {}); }, []);
  // Sign-ins change on Accounts, so they are read again on leaving it.
  const last = useRef(section); useEffect(() => { if (last.current === 'accounts' && section !== 'accounts') refreshAccountStatus(); last.current = section; }, [section]);
  useEffect(() => { setAbout(null); setMenuOpen(false); setListOpen(false); if (!searching) body.current?.scrollTo({ top: 0 }); }, [shown, shownPage]); // eslint-disable-line react-hooks/exhaustive-deps
  // The matches in the section shown are marked (again after each drawing), the first brought into view when the search
  // or the section changes, not on every drawing, which would pull the page back while it is scrolled.
  const scrolledFor = useRef('');
  useLayoutEffect(() => {
    const root = body.current; if (!root) return; root.querySelectorAll('.tr-hit').forEach((element) => element.classList.remove('tr-hit')); if (!searching) return;
    let first: Element | null = null;
    for (const entry of found.filter((item) => item.section === shown)) {
      const words = entry.at ?? entry.name;
      const target = [...root.querySelectorAll<HTMLElement>('[data-setting]')].filter((element) => !element.closest('[hidden]')).find((element) => element.dataset.setting!.startsWith(words))
        // A switch named only by its aria-label (Use Claude Code on an agent's card), then a heading or a label.
        ?? [...root.querySelectorAll<HTMLElement>('[aria-label]')].filter((element) => !element.closest('[hidden]')).find((element) => element.getAttribute('aria-label')!.startsWith(words))?.closest<HTMLElement>('.tr-setting, .tr-agent-card, .ui-card, .storage-card, .tr-embed, details, section')
        ?? [...root.querySelectorAll<HTMLElement>(':is(h1, h2, h3, h4, summary, label)')].filter((element) => !element.closest('[hidden]')).find((element) => element.textContent?.trim().startsWith(words))?.closest('.tr-setting, .tr-agent-card, .ui-card, .storage-card, .tr-embed, details, section');
      if (target) { target.classList.add('tr-hit'); first ??= target; }
    }
    const key = `${query}|${shown}`; if (first && scrolledFor.current !== key) { scrolledFor.current = key; first.scrollIntoView({ block: 'center' }); }
  });
  // The menu (a narrow window's list) takes the focus at the section in view, and closes on a click outside it.
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!menuOpen) return; nav.current?.querySelector<HTMLElement>('[aria-current="page"]')?.focus();
    const outside = (event: MouseEvent) => { if (!nav.current?.contains(event.target as Node) && !menu.current?.contains(event.target as Node)) setMenuOpen(false); };
    document.addEventListener('mousedown', outside); return () => document.removeEventListener('mousedown', outside);
  }, [menuOpen]);
  const go = (id: SettingsSectionId) => { openSettings(id); setMenuOpen(false); };
  const aside = useRef<HTMLElement>(null); const content = useRef<HTMLDivElement>(null);
  const point = (event: ReactMouseEvent | ReactFocusEvent) => { const row = (event.target as HTMLElement).closest<HTMLElement>('[data-setting]'); if (!row) return; const next = aboutRow(row); const shownNow = Boolean(aside.current?.offsetParent); setAbout((now) => nextAbout(now, next, shownNow)); };
  // The panel coming into view (display none to shown, so its size changes) says the setting in hand now (settingInHand).
  useEffect(() => {
    const panel = aside.current; if (!panel || typeof ResizeObserver === 'undefined') return; let shown = Boolean(panel.offsetParent);
    const watch = new ResizeObserver(() => { const now = Boolean(panel.offsetParent); if (now && !shown) { const row = settingInHand(content.current, document.activeElement as HTMLElement | null); setAbout(row ? aboutRow(row) : null); } shown = now; });
    watch.observe(panel); return () => watch.disconnect();
  }, []);
  const agentName = shownPage?.startsWith('agent:') ? (BUILT_IN_ENGINES as readonly string[]).includes(shownPage.slice(6)) ? ENGINE_TITLE[shownPage.slice(6) as 'claude'] : agents.find((item) => item.id === shownPage.slice(6))?.look.name ?? 'Agent' : null;
  const Icon = ICONS[shown];
  const draft = useSettingsDraft((state) => state.draft); const leaving = useSettingsDraft((state) => state.leaving); const [listOpen, setListOpen] = useState(false);
  const keep = useRef<HTMLButtonElement>(null); const changesButton = useRef<HTMLButtonElement>(null); useEffect(() => { if (leaving) keep.current?.focus(); }, [leaving]);
  useEffect(() => { if (!changes.length) setListOpen(false); }, [changes.length]);
  const undo = (change: SettingChange) => { setUndoError(''); void undoChange(change).then(setUndoError); };
  const changeList = changes.length ? <ul className="tr-change-list">{changes.map((change) => <li key={change.id}><span><b>{change.label}</b> · {change.value}</span><button type="button" className="quiet-button small" aria-label={`Undo ${change.label}`} onClick={() => undo(change)}>Undo</button></li>)}</ul>
    : <p className="ui-hint">Nothing yet. Every change saves at once; you can undo it here.</p>;
  const searchBox = <div className="tr-settings-find"><div className="help-search"><Search aria-hidden="true" /><input type="search" aria-label="Find a setting" placeholder="Find a setting" value={query} onChange={(e) => setQuery(e.target.value)}
    onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.preventDefault(); e.stopPropagation(); setQuery(''); } else if (e.key === 'Enter') { e.preventDefault(); body.current?.querySelector('.tr-hit')?.querySelector<HTMLElement>('button, input, select, textarea, summary')?.focus(); } }} /></div>
    <p className="tr-settings-found" aria-live="polite">{searching ? found.length ? `${found.length} ${found.length === 1 ? 'setting' : 'settings'} in ${counts.size} ${counts.size === 1 ? 'section' : 'sections'}` : 'No setting found' : ''}
      {searching && hidden > 0 && <button type="button" className="quiet-button small" onClick={() => { setFindError(''); void savePreferences({ advancedTools: true }, 'Show advanced tools', 'On').catch((e: Error) => setFindError(e.message)); }}>{hidden} more with advanced tools: show them</button>}</p>{findError && <p className="error-message" role="alert">{findError}</p>}</div>;
  return <div className={`tr-settings${menuOpen ? ' menu-open' : ''}${searching ? ' searching' : ''}`} onKeyDown={(e) => { if (e.key === 'Escape' && menuOpen) { setMenuOpen(false); menu.current?.focus(); } }}>
    <h1 className="tr-sr-only">Settings</h1>
    <div className="tr-settings-frame">
      <button ref={menu} type="button" className="tr-settings-menu" aria-expanded={menuOpen} aria-controls="settings-sections" onClick={() => setMenuOpen(!menuOpen)}><Icon aria-hidden="true" />{current.title}{agentName && ` › ${agentName}`}<ChevronDown aria-hidden="true" /></button>
      {searchBox}
      <nav ref={nav} className="tr-settings-nav" id="settings-sections" aria-label="Settings sections">
        {SETTINGS_GROUPS.map((group) => { const items = SETTINGS_SECTIONS.filter((item) => item.group === group && (!searching || counts.has(item.id))); if (!items.length) return null;
          return <div key={group} className="tr-settings-group"><p id={groupId(group)}>{group}</p><ul aria-labelledby={groupId(group)}>{items.map((item) => { const ItemIcon = ICONS[item.id]; const status = item.id === 'accounts' && accounts ? `${signedIn} of ${accounts.length} signed in` : undefined;
            return <li key={item.id}><button type="button" className="tr-settings-link" aria-current={item.id === shown ? 'page' : undefined} title={status} onClick={() => go(item.id)}><span className="tr-settings-mark"><ItemIcon aria-hidden="true" />{status && <span className={`tr-settings-dot ${accountsOk ? 'success' : 'warning'}`} aria-hidden="true" />}</span><span className="tr-settings-name">{item.title}</span>{status && <span className="tr-sr-only">, {status}</span>}{searching && <span className="ui-count accent">{counts.get(item.id)}</span>}</button></li>; })}</ul></div>; })}
        {/* Where Trace keeps its data is the technical layer (Backup and data says it too): with advanced tools. */}
        <footer>{version && <span>Trace {version}</span>}{advanced && dataPath && <code title={dataPath}>{dataPath}</code>}</footer>
      </nav>
      <div className="tr-settings-body" ref={body}>
        <div className="tr-settings-page">
          <div ref={content} className="tr-settings-content" onMouseOver={point} onFocus={point} onMouseLeave={() => setAbout(null)}>
            {searching && !found.length ? <div className="ui-empty"><Search aria-hidden="true" /><h3>Nothing matches “{query.trim()}”</h3><p>Try another word for it, such as phone, update, budget or backup.</p></div>
              : !shownPage && <header className="tr-section-head"><h2 id="settings-section-title" tabIndex={-1}>{current.title}</h2><p>{current.about}</p></header>}
            {/* How this section saves, which the panel says from 1600 px: narrower, it is a line under the heading. */}
            {!(searching && !found.length) && <p className="tr-section-saving">{savingNote(shown, shownPage, advanced)}</p>}
            {/* The section (or page) you were on stays mounted, hidden, while the search shows another: what is being written
                there (shared rules, an agent's definition) is still there when the search is cleared. */}
            <div className={`tr-settings-section${page?.startsWith('agent:') ? ' agent-page' : ''}`} hidden={away}><div className="tr-settings-cards"><Section key={`${section}:${page ?? ''}`} section={section} page={page} asked={view === 'rules' || view === 'connectors' ? view : null} /></div></div>
            {away && found.length > 0 && <div className="tr-settings-section"><div className="tr-settings-cards"><Section key={`found:${shown}`} section={shown} page={null} /></div></div>}
          </div>
          {/* From 1600 px of Settings: the setting pointed at or focused, what saving means here, and the changes with Undo.
              Narrower, the changes are a chip in the dock under the section (styles/settings.css). */}
          <aside ref={aside} className="tr-settings-aside" aria-label="About this setting">
            <article className="ui-card">{about ? <><p className="tr-aside-title"><Info aria-hidden="true" />About this setting</p><h3>{about.label}</h3><span className="ui-badge accent">{about.applies}</span>{about.help && <p>{about.help}</p>}</>
              : <><p className="tr-aside-title"><Info aria-hidden="true" />About this {agentName ? 'agent' : 'section'}</p><h3>{agentName ?? current.title}</h3><p>{savingNote(shown, shownPage, advanced)}</p><p className="ui-hint">Point at a setting, or move to it with Tab, to read more about it here.</p></>}</article>
            <article className="ui-card"><p className="tr-aside-title"><Check aria-hidden="true" />Changed while Trace is open</p>{changeList}{undoError && <p className="error-message" role="alert">{undoError}</p>}</article>
          </aside>
        </div>
        {/* The dock stays at the foot of the section as it scrolls: unsaved work (Shared rules' draft) with Save and Discard,
            the question asked before leaving it, and, without the panel, the changes as a chip with Undo. */}
        <div className="tr-settings-dock">
          {draft && leaving ? <div className="tr-dock-bar" role="alertdialog" aria-labelledby="settings-leaving" onKeyDown={(e) => { if (dockEscape(e.key, { leaving: true, list: listOpen }) === 'keep') { e.preventDefault(); e.stopPropagation(); answerLeaving(false); } }}><TriangleAlert aria-hidden="true" /><span id="settings-leaving"><b>{draft.name}</b> has changes that are not saved. Leave without saving them?</span><span className="tr-dock-actions"><button type="button" className="button danger small" onClick={() => answerLeaving(true)}>Leave without saving</button><button ref={keep} type="button" className="button secondary small" onClick={() => answerLeaving(false)}>Keep editing</button></span></div>
            : draft && <div className="tr-dock-bar" role="group" aria-label="Unsaved changes"><span className="ui-badge dot warning">Unsaved changes</span><span><b>{draft.name}</b></span><span className="tr-dock-actions"><button type="button" className="button primary small" disabled={draft.busy} onClick={() => void draft.save()}>{draft.saveLabel}</button><button type="button" className="button secondary small" disabled={draft.busy} onClick={draft.discard}>Discard</button></span></div>}
          {changes.length > 0 && <div className="tr-dock-changes" onKeyDown={(e) => { if (dockEscape(e.key, { leaving: false, list: listOpen }) === 'close-list') { e.preventDefault(); e.stopPropagation(); setListOpen(false); changesButton.current?.focus(); } }}>
            {listOpen && <div className="tr-dock-list" id="settings-change-list"><p className="tr-aside-title"><Check aria-hidden="true" />Changed while Trace is open</p>{changeList}</div>}
            <button ref={changesButton} type="button" className="quiet-button small" aria-expanded={listOpen} aria-controls="settings-change-list" onClick={() => setListOpen(!listOpen)}>Changes ({changes.length})</button><span aria-hidden="true">·</span>
            <button type="button" className="quiet-button small" aria-label={`Undo ${changes[0].label}`} title={`Undo ${changes[0].label}: ${changes[0].value}`} onClick={() => undo(changes[0])}>Undo</button>
            {undoError && <p className="error-message" role="alert">{undoError}</p>}
          </div>}
          {/* The last change was undone, but not what it sets going: there is no chip left to say it beside. */}
          {!changes.length && undoError && <div className="tr-dock-changes"><p className="error-message" role="alert">{undoError}</p></div>}
        </div>
      </div>
    </div>
  </div>;
}
