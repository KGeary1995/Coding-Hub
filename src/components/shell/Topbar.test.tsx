import { describe, expect, it } from 'vitest';
import type { Session } from '../../../shared/types';
import { agentChoices, waitingItems } from './Topbar';

const channel = (id: string, engine: 'claude' | 'codex', attention: Session['attention'] = null) => ({ id, title: id, config: { engine }, binding: { mode: 'workspace' }, status: 'running', attention }) as unknown as Session;

describe('+ Channel', () => {
  it('names each of an agent’s two ways with the word it shows, so speech input finds it (WCAG 2.5.3; audit 1.72 A4)', () => {
    const [terminal, chat] = agentChoices('Claude Code', 'Claude Code chat', () => {}, () => {});
    expect(terminal.label).toBe('Terminal'); expect(terminal.name.toLowerCase()).toContain(terminal.label.toLowerCase());
    expect(chat.label).toBe('Chat'); expect(chat.name.toLowerCase()).toContain(chat.label.toLowerCase());
  });
  it('answers the channels that need you first, since the open menu lies over their tiles (audit 1.72 A6)', () => {
    const items = waitingItems([channel('a', 'claude'), channel('b', 'codex', { message: 'Approval requested: npm test', at: '' })]);
    expect(items).toHaveLength(1); expect(items[0].label).toMatch(/^Answer .* · CH2$/); expect(items[0].detail).toBe('Approval requested: npm test');
    const many = waitingItems(['a', 'b', 'c'].map((id) => channel(id, 'codex', { message: 'Allow?', at: '' })));
    expect(many).toHaveLength(2);
    expect(waitingItems([channel('a', 'claude')])).toEqual([]);
  });
});
