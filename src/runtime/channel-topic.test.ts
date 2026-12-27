import { beforeEach, describe, expect, it } from 'vitest';
import type { Session } from '../../shared/types';
import { useTitleStore } from '../state/channel-names';
import { useChatStore } from '../state/chat-store';
import { nameChannel, readSidebar, useSidebar } from '../state/sidebar';
import { useWorkspaceStore } from '../state/workspace-store';
import { channelTopic } from './channel-topic';

const channel = (title: string, said: string[] = []) => {
  useWorkspaceStore.setState({ sessions: [{ id: 'a', title, config: { engine: 'claude', chat: true }, binding: { mode: 'workspace' }, status: 'running' } as unknown as Session], persistenceReady: true });
  useChatStore.setState({ threads: { a: { items: said.map((text, index) => ({ kind: 'user', id: String(index), text })) } } } as never);
};
const title = () => useWorkspaceStore.getState().sessions[0].title;
beforeEach(() => { useSidebar.setState(readSidebar(null)); useTitleStore.setState({ titles: {} }); });

describe('a chat’s name from what it is about', () => {
  it('takes the place of its first message, and later of the name before it', () => {
    channel('Proceed', ['Proceed', 'and the tests']); channelTopic('a', 'Picture upload retries'); expect(title()).toBe('Picture upload retries');
    channelTopic('a', 'Calendar time zones'); expect(title()).toBe('Calendar time zones'); expect(useSidebar.getState().named).toEqual({ a: 'Calendar time zones' });
  });
  it('never takes the place of a name the person typed, before or after one of its own', () => {
    channel('My release work', ['Proceed']); channelTopic('a', 'Picture upload retries'); expect(title()).toBe('My release work');
    channel('Proceed', ['Proceed']); channelTopic('a', 'First'); useWorkspaceStore.setState((state) => ({ sessions: state.sessions.map((session) => ({ ...session, title: 'Mine' })) })); channelTopic('a', 'Second'); expect(title()).toBe('Mine');
  });
  it('never takes the place of a typed name that reads like a message, or only answers', () => {
    for (const typed of ['Retry the build', 'Proceed']) { channel('Claude Code', ['Retry the build']); nameChannel('a', typed); channelTopic('a', 'Picture upload retries'); expect(title()).toBe(typed); useSidebar.setState({ typed: [] }); }
  });
  it('takes the place of a message cut short, or one that only answers, when that message is no longer loaded', () => {
    for (const old of ['updated. Chat messages that are midwork get interr…', 'Proceed']) { channel(old); channelTopic('a', 'Sidebar names'); expect(title()).toBe('Sidebar names'); }
  });
  it('leaves a plain agent name, whose tile says its project, and is its topic instead', () => {
    channel('Claude Code', ['Proceed']); channelTopic('a', 'Picture upload retries'); expect(title()).toBe('Claude Code'); expect(useTitleStore.getState().titles.a).toBe('Picture upload retries');
  });
  it('does nothing for a channel that is gone', () => { channel('Proceed'); channelTopic('gone', 'x'); expect(useTitleStore.getState().titles).toEqual({}); });
});
