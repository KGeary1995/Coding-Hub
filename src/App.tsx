import { useShallow } from 'zustand/react/shallow';
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useAccessibility } from './components/AccessibilityControls';
import { EmptyWorkspace, useProjectSetup } from './components/workspace/EmptyWorkspace';
import { SessionGrid } from './components/SessionGrid';
import { useBotWindow } from './state/bot-window';
import { BotsSurface, FeaturePanel, preloadScreens } from './components/FeaturePanel';
import { useWorkspaceStore } from './state/workspace-store';
import { NARROW, sidebarDrawn, sidebarOver, useSidebar } from './state/sidebar';
import { restoreLayout, useNativeHost } from './runtime/use-native-host';
import { useViewShortcuts } from './runtime/view-shortcuts';
import { guardUnsavedRules } from './state/rules-draft';
// Views a step from the workspace load when first opened, as FeaturePanel's screens do, and are fetched in the background
// once the window settles (preloadScreens): the start-up bundle was 926 kB with them (audit P2).
const LinkedComputerView = lazy(() => import('./components/screens/LinkedComputerView').then((module) => ({ default: module.LinkedComputerView })));
const SessionHistory = lazy(() => import('./components/SessionHistory').then((module) => ({ default: module.SessionHistory })));
const RepositoryPanel = lazy(() => import('./components/RepositoryPanel').then((module) => ({ default: module.RepositoryPanel })));
const WorkspaceExplorer = lazy(() => import('./components/WorkspaceExplorer').then((module) => ({ default: module.WorkspaceExplorer })));
import { AppPreviewPanel } from './components/AppPreviewPanel';
import { CommandMenu } from './components/CommandMenu';
import { Sidebar, useNewChannelKey } from './components/shell/Sidebar';
import { useBotNews } from './components/shell/NeedsYou';
import { useLinkedBotNews } from './runtime/linked-bots';
import { StatusBar } from './components/shell/StatusBar';
import { Toasts } from './components/shell/Toasts';
import { ErrorBoundary } from './components/ErrorBoundary';
import { GettingStarted } from './components/GettingStarted';
import { TERMINAL_KEYS_ID } from './runtime/terminals';
import { CHANNEL_KEYS_ID } from './components/SessionTile';
import { LEAVE_KEY } from './components/shell/pane-keys';

/** Channels, or the empty screen until a project is chosen. Mounted per visit, so setup state is re-read each time. */
function WorkspaceView({ explorer, onCloseExplorer }: { explorer: boolean; onCloseExplorer: () => void }) {
  const { needsProject, skip } = useProjectSetup();
  if (needsProject) return <EmptyWorkspace onSkip={skip} />;
  return <section className="workspace-page">
    <div className="workspace-canvas">
      {explorer && <Suspense fallback={null}><WorkspaceExplorer onClose={onCloseExplorer} /></Suspense>}
      <SessionGrid />
      <AppPreviewPanel />
      {/* Beside the channels, in the layout, so it never covers a tile or a notice (audit 1.72 A2). */}
      <GettingStarted />
    </div>
  </section>;
}

/** While the saved workspace cannot be read: the newest automatic layout backup that reads, restored only once the host has asked. */
function RestoreLayout() {
  const backup = useWorkspaceStore((s) => s.layoutBackup); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  if (!backup) return null;
  const restore = () => { setBusy(true); setError(''); void restoreLayout().then((problem) => { setBusy(false); if (problem) setError(problem); }); };
  return <span className="restore-layout"><button className="quiet-button" disabled={busy} onClick={restore}>Restore the layout saved {new Date(backup.savedAt).toLocaleString()} ({backup.channels === 1 ? '1 channel' : `${backup.channels} channels`})</button>{error && <span className="error-message">{error}</span>}</span>;
}

export function App() {
  useAccessibility();
  const bots = useBotWindow((state) => state.child);
  useNativeHost();
  useViewShortcuts(); useNewChannelKey();
  useBotNews(); useLinkedBotNews();
  const [explorer, setExplorer] = useState(false);
  // Beside the page, or over it in a narrow window or while another computer's screen has it all; hidden, the status bar says what its foot does and holds its button.
  const side = useSidebar(sidebarDrawn); const over = useSidebar(sidebarOver); const shell = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = shell.current; if (!element) return;
    // offsetWidth is the page's own pixels, so the display scale counts as a narrower window does.
    const measure = () => { const next = element.offsetWidth <= NARROW; if (next !== useSidebar.getState().narrow) useSidebar.setState({ narrow: next, drawer: false }); };
    measure(); const observer = new ResizeObserver(measure); observer.observe(element); return () => observer.disconnect();
  }, []);
  const drawer = over && side;
  useEffect(() => {
    if (!drawer) return; const close = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) useSidebar.setState({ drawer: false }); };
    window.addEventListener('keydown', close); return () => window.removeEventListener('keydown', close);
  }, [drawer]);
  // The button that hid or showed it went with it: the other one takes the focus.
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } if (!document.activeElement || document.activeElement === document.body) document.querySelector<HTMLElement>(side ? '.tr-sidebar [aria-label="Hide the sidebar"]' : '.tr-sb-show')?.focus(); }, [side]);
  const { activeView, persistenceReady, persistenceError, logError } = useWorkspaceStore(useShallow((s) => ({ activeView: s.activeView, persistenceReady: s.persistenceReady, persistenceError: s.persistenceError, logError: s.logError })));
  // Once the workspace is up, fetch the other screens in the background so they open instantly.
  // A Shared rules draft kept outside its panel: a reload, closing the window or quitting asks first.
  useEffect(() => guardUnsavedRules(), []);
  useEffect(() => { if (!persistenceReady) return; const timer = setTimeout(preloadScreens, 1500); return () => clearTimeout(timer); }, [persistenceReady]);
  return (
    <div ref={shell} className={`app-shell ${drawer ? 'drawer' : ''}`} data-view={activeView}>
      <a className="skip-link" href="#main-content">Skip to workspace content</a>
      {/* Read out with a terminal (its input's description) and a channel's tile: how the keys work there (shell/pane-keys.ts). Hidden: a description is read from hidden text too. */}
      <div hidden><p id={TERMINAL_KEYS_ID}>Keys go to the program, Tab too. F6 leaves the terminal for its channel; F6 again goes to the next channel. In a shell or program channel F6 is the program's: {LEAVE_KEY} leaves any terminal.</p>
        <p id={CHANNEL_KEYS_ID}>Enter types in this channel. Tab goes through its buttons, then to the next channel. F6 goes to the next part of the window.</p></div>
      {side && <Sidebar explorer={explorer} onToggleExplorer={() => setExplorer(!explorer)} />}
      {drawer && <div className="tr-side-scrim" onClick={() => useSidebar.setState({ drawer: false })} />}
      <div className="app-main">
      <main id="main-content" tabIndex={-1} className="main-shell">
        {/* A saving problem stays until a save works; a recording problem can be dismissed, as nothing else clears it. */}
        {(persistenceError || logError) && <div className="persistence-alert" role="alert"><span>{persistenceError || logError}</span>{persistenceError && <RestoreLayout />}{!persistenceError && <button className="quiet-button" aria-label="Dismiss this notice" onClick={() => useWorkspaceStore.setState({ logError: null })}><X size={14} /></button>}</div>}
        <ErrorBoundary label="This view" resetKey={activeView}>
        {!persistenceReady ? <div className="history-empty">Restoring local workspace…</div>
          : activeView === 'bots' ? null
          : activeView === 'workspace' ? <WorkspaceView explorer={explorer} onCloseExplorer={() => setExplorer(false)} />
          : activeView === 'computer' ? <Suspense fallback={<div className="history-empty">Loading…</div>}><LinkedComputerView /></Suspense>
          : activeView === 'history' ? <Suspense fallback={<div className="history-empty">Loading…</div>}><SessionHistory /></Suspense>
            : activeView === 'files' || activeView === 'diff' ? <Suspense fallback={<div className="history-empty">Loading…</div>}><RepositoryPanel mode={activeView} /></Suspense>
              : <FeaturePanel />}
        </ErrorBoundary>
        {persistenceReady && (bots || activeView === 'bots') && <ErrorBoundary label="Bots"><BotsSurface child={bots} /></ErrorBoundary>}
      </main>
      {(!side || over) && <StatusBar />}
      <Toasts />
      </div>
      <CommandMenu />
    </div>
  );
}
