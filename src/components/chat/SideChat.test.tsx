import { afterEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { useChatStore } from '../../state/chat-store';
import { useSideChats } from '../../state/side-chats';
import { SideChat, SidePanel } from './SideChat';
import type { ChatThread } from '../../state/chat-store';

afterEach(() => { useChatStore.setState({ threads: {} }); useSideChats.setState({ sides: {} }); });
const thread = (busy: boolean): ChatThread => ({ runId: 'r', busy, model: null, results: {}, items: [{ kind: 'user', id: 'u', text: 'why?', images: [], at: '' }, { kind: 'assistant', id: 'a', blocks: [{ type: 'text', text: 'Because.' }], streaming: '' }] });
const panel = (busy = false, engine: 'claude' | 'codex' = 'claude') => renderToStaticMarkup(<SidePanel leadId="lead" side={{ id: 'side-1', engine, runId: 'r', status: 'running', leadRunId: 'l', error: null }} thread={thread(busy)} onAdd={() => {}} />);

describe('the side question panel', () => {
  it('shows nothing for a chat without a side chat', () => { expect(renderToStaticMarkup(<SideChat leadId="lead" onAdd={() => {}} />)).toBe(''); });
  it('shows the side conversation, says the chat does not see it, and offers Add to chat for an answer that has ended', () => {
    const html = panel();
    expect(html).toContain('Side question'); expect(html).toContain('The chat does not see this unless you add it.'); expect(html).toContain('Because.'); expect(html).toContain('Add to chat');
  });
  it('offers no Add to chat while Claude still answers, and Stop instead of Ask', () => {
    const html = panel(true);
    expect(html).not.toContain('Add to chat'); expect(html).toContain('Stop the side answer');
  });
  it('names the agent answering: Codex for a side chat on a Codex chat', () => {
    expect(panel()).toContain('Claude reads this conversation');
    const html = panel(true, 'codex'); expect(html).toContain('Codex reads this conversation and the project, and does not edit files.'); expect(html).toContain('Codex is answering'); expect(html).not.toContain('Claude');
  });
  it('says what a Hermes copy can still run: it has no read-only mode an ACP session can choose (docs/hermes.md)', () => {
    const html = renderToStaticMarkup(<SidePanel leadId="lead" side={{ id: 'side-1', engine: 'custom', agent: 'Hermes Agent', runId: 'r', status: 'running', leadRunId: 'l', error: null }} thread={thread(false)} onAdd={() => {}} />);
    expect(html).not.toContain('does not edit files'); expect(html).toContain('Hermes Agent reads this conversation and the project. Trace declines every edit and command it asks about, but it still runs, without asking, the shell commands it does not find dangerous.');
  });
  it('says a Hermes copy waits for the chat’s reply, as Hermes copies only between turns', () => {
    const html = renderToStaticMarkup(<SidePanel leadId="lead" side={{ id: 'side-1', engine: 'custom', agent: 'Hermes Agent', runId: null, status: 'starting', leadRunId: 'l', error: null, waiting: true }} thread={{ ...thread(false), items: [] }} onAdd={() => {}} />);
    expect(html).toContain('Waiting for Hermes Agent to finish its reply in the chat: it copies the conversation only between turns.'); expect(html).not.toContain('Copying the conversation');
  });
});
