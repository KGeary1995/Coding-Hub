import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { closeOnEscape, focusSoon, returnTarget } from './focus-return';
import { changeLabel, nextLine, ROW_PAGE } from './DiffViewer';
import { visibleOutput } from './SessionHistory';
import { filterConversations } from './NativeHistory';
import { CommentButton } from './ReviewComments';
import { MenuButton } from './shell/MenuButton';
import { limitTone } from './screens/PlanLimitsCard';
import { nextDaysRead, DAYS_EVERY_MS } from '../state/day-usage-store';
import { USAGE_WINDOWS } from '../state/usage-summary';
import type { ConversationLabel } from '../../shared/productivity';
import type { NativeConversation } from '../../shared/workbench';

/** The tool pages' fixes from the 2026-12 audit (A1-A18, F10, F14, F16): each test names the finding it keeps fixed. */
const css = (file: string) => readFileSync(path.join(__dirname, '..', 'styles', file), 'utf8');
const source = (file: string) => readFileSync(path.join(__dirname, file), 'utf8');

describe('focus on the tool pages (A2, A3, A16)', () => {
  it('goes back to the opener while it is on the page, else to the fallback, never to the body', () => {
    const opener = { isConnected: true, focus: () => {}, tagName: 'BUTTON' }; const fallback = { isConnected: true, focus: () => {}, tagName: 'BUTTON' };
    expect(returnTarget(opener, fallback)).toBe(opener);
    expect(returnTarget({ ...opener, isConnected: false }, fallback)).toBe(fallback);
    expect(returnTarget({ isConnected: true, focus: () => {}, tagName: 'BODY' }, fallback)).toBe(fallback);
    expect(returnTarget(null, null)).toBeNull();
  });
  it('focuses once drawn, and only what is on the page', () => {
    vi.useFakeTimers();
    const focus = vi.fn(); focusSoon(() => ({ isConnected: true, focus })); expect(focus).not.toHaveBeenCalled(); vi.runAllTimers(); expect(focus).toHaveBeenCalledOnce();
    const gone = vi.fn(); focusSoon(() => ({ isConnected: false, focus: gone })); vi.runAllTimers(); expect(gone).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
  it('closes an inline panel on Escape, unless a menu or confirmation inside took the key first', () => {
    const close = vi.fn(); const key = (name: string, taken = false) => ({ key: name, defaultPrevented: taken, preventDefault: vi.fn(), stopPropagation: vi.fn() });
    closeOnEscape(close)(key('Enter')); closeOnEscape(close)(key('Escape', true)); expect(close).not.toHaveBeenCalled();
    const escape = key('Escape'); closeOnEscape(close)(escape); expect(close).toHaveBeenCalledOnce(); expect(escape.preventDefault).toHaveBeenCalled();
  });
  it('wires the forms: New task, Use template and Add project take Escape and give focus back', () => {
    const tasks = source('TasksPanel.tsx'); expect(tasks).toContain('usePanelFocus(open, { first: () => title.current, fallback: () => newTask.current })'); expect(tasks).toContain('onKeyDown={closeOnEscape(cancel)}');
    // Keep after Remove: ConfirmStep gives focus back itself (focusBack), so no caller does it a second time.
    for (const file of ['TasksPanel.tsx', 'WorkflowCenter.tsx', 'ProjectsPanel.tsx']) expect(source(file)).not.toMatch(/onCancel=\{\(\) ?=> ?\{[^}]*focusSoon/);
    const templates = source('WorkflowCenter.tsx'); expect(templates).toContain('usePanelFocus(Boolean(selected)'); expect(templates).toContain('onKeyDown={closeOnEscape(cancel)}');
    const projects = source('ProjectsPanel.tsx'); expect(projects).toContain('onKeyDown={showAdd ? closeOnEscape(closeAdd) : undefined}');
  });
});

describe('names that start with the words shown (A6, A17)', () => {
  it('names a changed file by its path and status, then its group when the status does not say it', () => {
    expect(changeLabel('src/app.ts', 'Modified', 'Not included')).toBe('src/app.ts, Modified, Not included');
    expect(changeLabel('notes.md', 'New file', 'New file')).toBe('notes.md, New file');
    // The status letter is drawn by CSS from data-letter, so it is not a word the name must hold.
    expect(source('DiffViewer.tsx')).toContain('data-letter={letter} aria-hidden="true"'); expect(source('DiffViewer.tsx')).toContain("<strong>{item.path}</strong>{' '}<small>"); expect(css('changes.css')).toContain('.change-letter::before { content: attr(data-letter); }');
  });
  it('names Move to…, the folder buttons and New channel here with their visible words first', () => {
    expect(source('TasksPanel.tsx')).toContain('ariaLabel={`Move to…, ${task.title}`}');
    expect(source('WorkflowCenter.tsx')).toContain('aria-label="Choose folder: the target project"');
    expect(source('ProjectsPanel.tsx')).toContain('ariaLabel={`New channel here, in ${card.name}`}');
    expect(source('CommitHistory.tsx')).not.toContain('aria-label={`Show the changes to');
  });
  it('says the shown view is the current page on its menu button', () => {
    const html = renderToStaticMarkup(<MenuButton label="Usage" ariaLabel="Usage, Activity views" current items={[]} />);
    expect(html).toContain('aria-label="Usage, Activity views"'); expect(html).toContain('aria-current="page"');
    expect(renderToStaticMarkup(<MenuButton label="Activity" ariaLabel="Activity views" items={[]} />)).not.toContain('aria-current');
  });
  it('gives Ship\'s fields visible labels, and names them by those words (A7)', () => {
    const ship = source('GitDeliveryPanel.tsx');
    for (const [label, name] of [['Commit message', 'Commit message'], ['Title', 'Pull request title'], ['Description', 'Pull request description']]) { expect(ship).toContain(`<label className="ui-field">${label}<`); expect(ship).toContain(`aria-label="${name}"`); }
    expect(ship).toContain('aria-label="Into branch"'); expect(ship).not.toContain('Delivery PR');
  });
});

describe('Session history (A4, A5)', () => {
  it('lists runs as list items, and its saved output can take focus to scroll', () => {
    const history = source('SessionHistory.tsx');
    expect(history).toContain('<ul className="ui-list history-list" aria-label="Recorded CLI runs">'); expect(history).toContain('return <li key={item.runId}>'); expect(history).not.toContain('role="list"');
    expect(history).toContain('<pre aria-label="Saved terminal output" tabIndex={0}>');
  });
  it('opens saved output on its first words, not on the blank rows before them', () => {
    expect(visibleOutput('\n\n   \r\n\tREADY\nline two\n\n\n')).toBe('\tREADY\nline two');
    expect(visibleOutput('\n\n')).toBe('');
    expect(visibleOutput('  indented\n')).toBe('  indented');
  });
});

describe('the diff (A9, A11)', () => {
  it('moves between lines with the arrow keys, one Tab stop for the lot', () => {
    expect(nextLine(0, 5, 'ArrowDown')).toBe(1); expect(nextLine(4, 5, 'ArrowDown')).toBe(4); expect(nextLine(0, 5, 'ArrowUp')).toBe(0);
    expect(nextLine(2, 5, 'Home')).toBe(0); expect(nextLine(2, 5, 'End')).toBe(4); expect(nextLine(2, 5, 'Tab')).toBeNull(); expect(nextLine(0, 0, 'ArrowDown')).toBeNull();
    const html = renderToStaticMarkup(<CommentButton label="a.ts line 2" tabIndex={-1} line="a.ts:+2" describedBy="diff-line-keys" onClick={() => {}} />);
    expect(html).toContain('tabindex="-1"'); expect(html).toContain('data-line="a.ts:+2"'); expect(html).toContain('aria-describedby="diff-line-keys"');
  });
  it('draws a long diff a page at a time', () => { expect(ROW_PAGE).toBe(500); expect(source('DiffViewer.tsx')).toContain('more lines ('); });
  it('keeps the file name in the heading at Interface 125%: cut in its own span, the controls wrapping under it', () => {
    const changes = css('changes.css');
    expect(changes).toMatch(/\.code-heading \{[^}]*flex-wrap: wrap/); expect(changes).toMatch(/\.code-heading h2 \{[^}]*min-width: min\(12ch, 100%\)/); expect(changes).toMatch(/\.code-heading h2 > span \{[^}]*text-overflow: ellipsis/);
  });
});

describe('the tool pages\' styles (A1, A8, A13, A14, A15, A18)', () => {
  it('gives Filter files the shared focus ring, not a border colour alone', () => {
    expect(css('changes.css')).toMatch(/\.change-filter:focus-within \{[^}]*outline: var\(--tr-focus\)/);
  });
  it('marks what is chosen with a Highlight outline in a Windows contrast theme', () => {
    for (const file of ['changes.css', 'usage.css', 'projects.css']) expect(css(file)).toMatch(/@media \(forced-colors: active\)[^@]*outline: 2px solid Highlight/);
  });
  it('uses the type tokens for the chart labels, not a raw 11 px', () => { expect(css('usage.css')).not.toMatch(/11px/); });
  it('makes disclosure lines 24 px targets', () => { for (const file of ['projects.css', 'tasks.css', 'changes.css', 'usage.css']) expect(css(file)).toMatch(/summary \{ min-height: 24px; \}/); });
  it('keeps template form lines to 72 characters', () => { expect(css('projects.css')).toMatch(/\.tr-template-save \.ui-field[^{]*\{ max-width: 72ch; \}/); });
  it('pins the branch line with its Commit link in a narrow window (A18, F14)', () => { expect(css('changes.css')).toMatch(/\.tr-changes \.git-context \{ position: sticky; top: 0;/); });
});

describe('Usage (A10, F10, F16)', () => {
  it('reads every day\'s logs at most every 15 s as usage changes', () => {
    expect(DAYS_EVERY_MS).toBe(15_000);
    expect(nextDaysRead(0, 100_000, false)).toBe(0); expect(nextDaysRead(95_000, 100_000, false)).toBe(10_000); expect(nextDaysRead(95_000, 100_000, true)).toBeNull();
  });
  it('says windows in words', () => { expect(USAGE_WINDOWS.map((item) => item.label)).toEqual(['Today', '7 days', '14 days', '30 days']); expect(source('screens/UsageScreen.tsx')).not.toMatch(/All engines|By engine|CLI logs/); });
  it('shows a failed limit check as a warning, a fact as information', () => { expect(limitTone(true)).toBe('warning'); expect(limitTone(false)).toBe('info');
    // The phone's one line for it is the same amber (it was left red).
    expect(readFileSync(path.join(__dirname, '..', '..', 'phone', 'phone.css'), 'utf8')).toContain('.limit-failed { color: var(--tr-warning); }'); });
});

describe('Saved conversations (A12)', () => {
  it('filters with the labels by key, the pinned first', () => {
    const conversation = (key: string, title: string): NativeConversation => ({ key, title, id: key, engine: 'codex', directory: 'C:/code', modifiedAt: '2026-12-01T00:00:00Z' } as NativeConversation);
    const labels = new Map<string, ConversationLabel>([['b', { key: 'b', name: 'Pinned one', pinned: true } as ConversationLabel]]);
    expect(filterConversations([conversation('a', 'First'), conversation('b', 'Second')], labels, '').map((item) => item.key)).toEqual(['b', 'a']);
    expect(filterConversations([conversation('a', 'First'), conversation('b', 'Second')], labels, 'pinned').map((item) => item.key)).toEqual(['b']);
  });
});
