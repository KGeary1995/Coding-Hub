import { createPortal } from 'react-dom';
import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react';
const SearchPage = lazy(() => import('./WorkflowCenter').then((module) => ({ default: module.SearchPage })));
import { useWorkspaceStore } from '../state/workspace-store';
// Screens load when first opened, keeping the window's start-up bundle to the workspace itself. Once the window has
// settled they are fetched in the background (preloadScreens), so opening one is still instant.
const screens = [() => import('./screens/LinkedComputerView'), () => import('./SessionHistory'), () => import('./RepositoryPanel'), () => import('./WorkspaceExplorer'), () => import('./TasksPanel'), () => import('./VerificationPanel'), () => import('./CoachingPanel'),() => import('./ProjectsPanel'), () => import('./settings/SettingsArea'), () => import('./HelpPanel'), () => import('./HubPanels'), () => import('./screens/HealthScreen'), () => import('./screens/UsageScreen'), () => import('./WorkflowCenter'), () => import('./bots/BotsPage')];
export function preloadScreens() { for (const load of screens) void load().catch(() => {}); }
const TasksPanel = lazy(() => import('./TasksPanel').then((module) => ({ default: module.TasksPanel })));
const VerificationPanel = lazy(() => import('./VerificationPanel').then((module) => ({ default: module.VerificationPanel })));
const CoachingPanel = lazy(() => import('./CoachingPanel').then((module) => ({ default: module.CoachingPanel })));
const ProjectsPanel = lazy(() => import('./ProjectsPanel').then((module) => ({ default: module.ProjectsPanel })));
const HelpPanel = lazy(() => import('./HelpPanel').then((module) => ({ default: module.HelpPanel })));
const SettingsArea = lazy(() => import('./settings/SettingsArea').then((module) => ({ default: module.SettingsArea })));
const BotsPage = lazy(() => import('./bots/BotsPage').then((module) => ({ default: module.BotsPage })));
const UsageScreen = lazy(() => import('./screens/UsageScreen').then((module) => ({ default: module.UsageScreen })));
const HealthScreen = lazy(() => import('./screens/HealthScreen').then((module) => ({ default: module.HealthScreen })));
import { isSettingsView } from '../state/settings-section';
/** Move one portal container between documents so drafts, scroll position and ongoing requests stay mounted. */
export function BotsSurface({ child }: { child: Window | null }) {
  const slot = useRef<HTMLDivElement>(null);
  const [container] = useState(() => { const node = document.createElement('div'); node.className = 'bot-host'; return node; });
  useLayoutEffect(() => {
    const target = child?.document.querySelector('main') ?? slot.current;
    target?.append(container);
    return () => container.remove();
  }, [child, container]);
  return <>{!child && <div ref={slot} className="bot-slot" />}{createPortal(<Suspense fallback={<p className="control-note">Opening…</p>}><BotsPage /></Suspense>, container)}</>;
}

export function FeaturePanel() {
  return <Suspense fallback={<p className="control-note">Opening…</p>}><Panel /></Suspense>;
}

function Panel() {
  const view = useWorkspaceStore((s) => s.activeView);
  if (view === 'search') return <SearchPage />;
  if (view === 'tasks') return <TasksPanel />;
  if (view === 'verification') return <VerificationPanel />;
  if (view === 'coaching') return <CoachingPanel />;
  if (view === 'projects') return <ProjectsPanel />;
  if (view === 'usage') return <UsageScreen />;
  if (view === 'health') return <HealthScreen />;
  if (view === 'help') return <HelpPanel />;
  // Settings, and Agent setup's views kept as names for links (state/settings-section.ts).
  if (isSettingsView(view)) return <SettingsArea />;
  return null;
}
