import { describe, expect, it } from 'vitest';
import { agentChoices } from './ChannelMenu';

describe('the other ways to start a channel', () => {
  it('names each of an agent’s two ways with the word it shows, so speech input finds it (WCAG 2.5.3; audit 1.72 A4)', () => {
    const [terminal, chat] = agentChoices('Claude Code', 'Claude Code chat', () => {}, () => {});
    expect(terminal.label).toBe('Terminal'); expect(terminal.name.toLowerCase()).toContain(terminal.label.toLowerCase());
    expect(chat.label).toBe('Chat'); expect(chat.name.toLowerCase()).toContain(chat.label.toLowerCase());
  });
});
