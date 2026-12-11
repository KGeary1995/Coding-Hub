import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// No terminal is drawn here: starting a channel only routes its event and sizes it.
vi.mock('../runtime/terminals', async (original) => ({ ...(await original<typeof import('../runtime/terminals')>()), focusTerminal: () => {}, routeTerminalEvent: () => {}, terminalDimensions: () => ({ cols: 80, rows: 24 }) }));

const { startSession } = await import('../runtime/use-native-host');
const { createSession, useWorkspaceStore } = await import('./workspace-store');
const { dismissRulesNotice, dismissRulesPending, rulesApplied, rulesAppliedText, useRulesNotice, useRulesPending } = await import('./rules-notice');
const { RulesNoticeCard, RulesPendingCard } = await import('../components/shell/Toasts');

describe('the notice of shared rules Trace applied by itself as a channel started', () => {
  beforeEach(() => { dismissRulesNotice(); dismissRulesPending(); });
  it('says which folder got them, and which had the cleared rules taken out', () => {
    expect(rulesAppliedText({ directory: 'C:\\Users\\me\\Coding-Hub' })).toBe('Applied your shared rules to Coding-Hub (CLAUDE.md and AGENTS.md).');
    expect(rulesAppliedText({ directory: '/home/me/site/', removed: true })).toBe('Took the cleared shared rules out of site (CLAUDE.md and AGENTS.md).');
  });
  it('names each folder once, the latest last, in one notice until dismissed', () => {
    rulesApplied({ directory: '/a' }); rulesApplied({ directory: '/b' }); rulesApplied({ directory: '/a' });
    expect(useRulesNotice.getState().applied.map((item) => item.directory)).toEqual(['/b', '/a']);
    const html = renderToStaticMarkup(<RulesNoticeCard applied={useRulesNotice.getState().applied} onDismiss={dismissRulesNotice} />);
    expect(html).toContain('Shared rules applied'); expect(html).toContain('Applied your shared rules to b (CLAUDE.md and AGENTS.md).'); expect(html).toContain('aria-label="Dismiss the shared rules notice"');
    dismissRulesNotice(); expect(useRulesNotice.getState().applied).toEqual([]);
  });
  it('is told from the start\'s reply, which the channel does not keep', async () => {
    const session = createSession('codex');
    (globalThis as { window?: unknown }).window = { codingHub: { startSession: vi.fn(async (request: { sessionId: string; cwd: string }) => ({ ok: true, value: { sessionId: request.sessionId, runId: 'run-1', engine: 'codex', pid: 1, cwd: request.cwd, rulesApplied: { directory: request.cwd } } })) } };
    useWorkspaceStore.setState({ sessions: [session], persistenceReady: true, rootDirectory: '/project' } as never);
    await startSession(session.id);
    expect(useRulesNotice.getState().applied).toEqual([{ directory: '/project' }]);
    const after = useWorkspaceStore.getState().sessions.find((item) => item.id === session.id)!;
    expect(after.status).toBe('running'); expect(after).not.toHaveProperty('rulesApplied');
  });
  it('is told when the start failed after the rules were applied, since the files did change', async () => {
    const session = createSession('codex');
    (globalThis as { window?: unknown }).window = { codingHub: { startSession: vi.fn(async (request: { cwd: string }) => ({ ok: false, error: { code: 'RESUME_BUSY', message: 'This conversation is still active in another tile.', rulesApplied: { directory: request.cwd } } })) } };
    useWorkspaceStore.setState({ sessions: [session], persistenceReady: true, rootDirectory: '/project' } as never);
    await startSession(session.id);
    expect(useRulesNotice.getState().applied).toEqual([{ directory: '/project' }]);
    expect(useWorkspaceStore.getState().sessions.find((item) => item.id === session.id)!.error).toContain('still active');
  });
  it('says new rules from another computer are waiting when a start is refused for them, with the way to them', async () => {
    const session = createSession('codex'); const message = 'New shared rules arrived from Laptop and wait for you on this computer. Open Shared rules and choose Use the new rules, then start the channel again.';
    (globalThis as { window?: unknown }).window = { codingHub: { startSession: vi.fn(async () => ({ ok: false, error: { code: 'RULES_PENDING', message } })) } };
    useWorkspaceStore.setState({ sessions: [session], persistenceReady: true, rootDirectory: '/project' } as never);
    await startSession(session.id);
    expect(useRulesPending.getState().message).toBe(message); expect(useRulesNotice.getState().applied).toEqual([]);
    const html = renderToStaticMarkup(<RulesPendingCard message={message} onReview={() => {}} onDismiss={() => {}} />);
    expect(html).toContain('New shared rules are waiting'); expect(html).toContain('arrived from Laptop'); expect(html).toContain('Review the new rules');
  });
});
