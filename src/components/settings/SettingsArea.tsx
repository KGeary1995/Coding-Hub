import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type FocusEvent as ReactFocusEvent } from 'react';
import { Bell, BookOpen, Bot, Check, ChevronDown, CircleUserRound, Database, Info, ListChecks, MessagesSquare, Plug, Power, RefreshCw, Search, Smartphone, Type, Zap, type LucideIcon } from 'lucide-react';
import { BUILT_IN_ENGINES, ENGINE_TITLE } from '../../../shared/engine-use';
import { useWorkspaceStore } from '../../state/workspace-store';
import { useAdvanced } from '../../state/simple-mode';
import { useAgentStore } from '../../state/agent-store';
import { findSettings, forgetChange, openSettings, settingsPlace, SETTINGS_GROUPS, SETTINGS_SECTIONS, useSettingChanges, useSettingsSection, type SettingsSectionId } from '../../state/settings-section';
import { refreshAccountStatus, useAccountStatus } from './AgentsSection';
import { SectionContent } from './Sections';
import { findTools, useToolSearch } from '../../state/tool-search';
import { savePreferences } from './SettingRows';

/** Each section's mark in the list, and on the menu button that stands for the list in a narrow window. */
const ICONS: Record<SettingsSectionId, LucideIcon> = { agents: Bot, accounts: CircleUserRound, memory: BookOpen, tools: Plug, extend: Zap, tasks: ListChecks, devices: Smartphone, alerts: Bell, discord: MessagesSquare, appearance: Type, starting: Power, about: RefreshCw, data: Database };
const sectionOf = (id: SettingsSectionId) => SETTINGS_SECTIONS.find((item) => item.id === id)!;
/** What the panel beside the section says: the section, or the setting pointed at or focused. */
type About = { label: string; help: string; applies: string } | null;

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
  useEffect(() => { setAbout(null); setMenuOpen(false); if (!searching) body.current?.scrollTo({ top: 0 }); }, [shown, shownPage]); // eslint-disable-line react-hooks/exhaustive-deps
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
  const point = (event: ReactMouseEvent | ReactFocusEvent) => { const row = (event.target as HTMLElement).closest<HTMLElement>('[data-setting]'); if (!row) return; const help = row.dataset.help || row.querySelector('.tr-setting-hint')?.textContent || ''; setAbout({ label: row.dataset.setting!, help, applies: row.dataset.applies ?? 'At once' }); };
  const agentName = shownPage?.startsWith('agent:') ? (BUILT_IN_ENGINES as readonly string[]).includes(shownPage.slice(6)) ? ENGINE_TITLE[shownPage.slice(6) as 'claude'] : agents.find((item) => item.id === shownPage.slice(6))?.look.name ?? 'Agent' : null;
  const Icon = ICONS[shown];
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
          return <div key={group} className="tr-settings-group"><p id={`settings-group-${group}`}>{group}</p><ul aria-labelledby={`settings-group-${group}`}>{items.map((item) => { const ItemIcon = ICONS[item.id]; const status = item.id === 'accounts' && accounts ? `${signedIn} of ${accounts.length} signed in` : undefined;
            return <li key={item.id}><button type="button" className="tr-settings-link" aria-current={item.id === shown ? 'page' : undefined} title={status} onClick={() => go(item.id)}><span className="tr-settings-mark"><ItemIcon aria-hidden="true" />{status && <span className={`tr-settings-dot ${accountsOk ? 'success' : 'warning'}`} aria-hidden="true" />}</span><span className="tr-settings-name">{item.title}</span>{status && <span className="tr-sr">, {status}</span>}{searching && <span className="ui-count accent">{counts.get(item.id)}</span>}</button></li>; })}</ul></div>; })}
        <footer>{version && <span>Trace {version}</span>}{dataPath && <code title={dataPath}>{dataPath}</code>}</footer>
      </nav>
      <div className="tr-settings-body" ref={body}>
        <div className="tr-settings-page">
          <div className="tr-settings-content" onMouseOver={point} onFocus={point} onMouseLeave={() => setAbout(null)}>
            {searching && !found.length ? <div className="ui-empty"><Search aria-hidden="true" /><h3>Nothing matches “{query.trim()}”</h3><p>Try another word for it, such as phone, update, budget or backup.</p></div>
              : !shownPage && <header className="tr-section-head"><h2 id="settings-section-title" tabIndex={-1}>{current.title}</h2><p>{current.about}</p></header>}
            {/* The section (or page) you were on stays mounted, hidden, while the search shows another: what is being written
                there (shared rules, an agent's definition) is still there when the search is cleared. */}
            <div className={`tr-settings-section${page?.startsWith('agent:') ? ' agent-page' : ''}`} hidden={away}><div className="tr-settings-cards"><SectionContent key={`${section}:${page ?? ''}`} section={section} page={page} asked={view === 'rules' || view === 'connectors' ? view : null} /></div></div>
            {away && found.length > 0 && <div className="tr-settings-section"><div className="tr-settings-cards"><SectionContent key={`found:${shown}`} section={shown} page={null} /></div></div>}
          </div>
          <aside className="tr-settings-aside" aria-label="About this setting">
            <article className="ui-card">{about ? <><p className="tr-aside-title"><Info aria-hidden="true" />About this setting</p><h3>{about.label}</h3><span className="ui-badge accent">{about.applies}</span>{about.help && <p>{about.help}</p>}</>
              : <><p className="tr-aside-title"><Info aria-hidden="true" />About this {agentName ? 'agent' : 'section'}</p><h3>{agentName ?? current.title}</h3><p>{agentName ? 'Its account, what it is doing now, and what it may do. Settings every agent shares are changed once, in the Agents section.' : current.about}</p><p>Every setting here saves as soon as you change it and says Saved beside itself. One that needs Trace to restart says so.</p><p>Point at a setting, or move to it with Tab, to read more about it here.</p></>}</article>
            <article className="ui-card"><p className="tr-aside-title"><Check aria-hidden="true" />Changed while Trace is open</p>
              {changes.length ? <ul className="tr-change-list">{changes.map((change) => <li key={change.id}><span><b>{change.label}</b> · {change.value}</span><button type="button" className="quiet-button small" aria-label={`Undo ${change.label}`} onClick={() => { setUndoError(''); void change.undo().then(() => forgetChange(change.id), (e: Error) => setUndoError(e.message)); }}>Undo</button></li>)}</ul>
                : <p className="ui-hint">Nothing yet. Every change saves at once; you can undo it here.</p>}{undoError && <p className="error-message" role="alert">{undoError}</p>}</article>
          </aside>
        </div>
      </div>
    </div>
  </div>;
}
