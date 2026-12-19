import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Confirm, DiffView, ProjectWork } from './ProjectWork';

const ask = { token: 'a'.repeat(64), title: 'Review Git delivery', detail: 'C:\\code\\app\n\nPush current HEAD to origin/main. No force push.', confirm: 'Push', expiresAt: '2099-01-01T00:00:00.000Z' };

describe('a question the computer would have asked in a pop-up', () => {
  it('shows what it would do in the computer’s words, with the button named for the action and a way to say no', () => {
    const html = renderToStaticMarkup(<Confirm ask={ask} go={async () => null} cancel={() => {}} done={() => {}} />);
    expect(html).toContain('Review Git delivery'); expect(html).toContain('No force push.'); expect(html).toContain('>Push</button>'); expect(html).toContain('>Cancel</button>');
  });
  it('shows a computer’s text as text, never as markup', () => {
    const html = renderToStaticMarkup(<Confirm ask={{ ...ask, detail: '<img src=x onerror=alert(1)>' }} go={async () => null} cancel={() => {}} done={() => {}} />);
    expect(html).not.toContain('<img'); expect(html).toContain('&lt;img');
  });
});
describe('a diff from another computer', () => {
  it('draws additions and deletions with their counts, and says when it is binary, empty or cut', () => {
    const html = renderToStaticMarkup(<DiffView patch={'@@ -1 +1 @@\n-<b>old</b>\n+new\n'} binary={false} />);
    expect(html).toContain('rw-line deletion'); expect(html).toContain('rw-line addition'); expect(html).toContain('+1'); expect(html).toContain('&lt;b&gt;old&lt;/b&gt;');
    expect(renderToStaticMarkup(<DiffView patch="" binary={true} />)).toContain('Binary file'); expect(renderToStaticMarkup(<DiffView patch="" binary={false} />)).toContain('No text differences');
    expect(renderToStaticMarkup(<DiffView patch={'@@ -1 +1 @@\n+x\n'} binary={false} truncated />)).toContain('Only the start of this file');
  });
});
describe('the project screen on a device that may only watch', () => {
  it('asks the computer for nothing, and says where to turn the right on', () => {
    const call = vi.fn(); const projects = vi.fn();
    const html = renderToStaticMarkup(<ProjectWork surface={{ call, projects, canRun: false, computer: 'MacBook', watchOnly: 'Needs Can start and stop agents.' }} />);
    expect(html).toContain('Needs Can start and stop agents.'); expect(call).not.toHaveBeenCalled(); expect(projects).not.toHaveBeenCalled();
  });
});
