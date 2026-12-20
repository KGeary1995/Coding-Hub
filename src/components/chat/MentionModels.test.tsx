import { describe, expect, it, vi } from 'vitest';
import { mentionList } from './MentionModels';
import type { AgentEntry } from '../../../shared/agents';

vi.mock('../../runtime/terminals', () => ({ focusTerminal: () => {}, routeTerminalEvent: () => {}, terminalDimensions: () => ({ cols: 100, rows: 24 }), releaseRemovedTerminals: () => {} }));

const hermes = { id: 'hermes', look: { id: 'hermes', name: 'Hermes Agent', color: '#d4a64a', initials: 'HA', chat: true as const }, active: true, definition: { acp: { args: ['acp'] }, models: {} } } as unknown as AgentEntry;
const plain = { ...hermes, id: 'plain', look: { ...hermes.look, id: 'plain', name: 'Plain' }, definition: { acp: { args: ['acp'] } } } as unknown as AgentEntry;
const lists = { hermes: ['nous:anthropic/claude-opus-5.5', 'nous:openai/gpt-5.5', 'anthropic:claude-opus-5-5'], plain: ['x'] };

describe('the model list after @Hermes- (docs/hermes.md)', () => {
  it('lists the models the typed name narrows to, all of them right after the dash, none while they are not known', () => {
    expect(mentionList('@Hermes-opus', [hermes], lists)).toMatchObject({ partial: 'opus', options: ['nous:anthropic/claude-opus-5.5', 'anthropic:claude-opus-5-5'], key: '1:Hermes-opus' });
    expect(mentionList('@Codex @Hermes-', [hermes], lists)).toMatchObject({ partial: '', options: lists.hermes });
    expect(mentionList('@HermesAgent-gpt', [hermes], lists)).toMatchObject({ partial: 'gpt', options: ['nous:openai/gpt-5.5'] });
    expect(mentionList('@Hermes-opus', [hermes], {})).toMatchObject({ offered: undefined, options: [] });
  });
  it('is not shown for plain text, an @name later in the text, a finished @name, or an agent whose chat takes no model', () => {
    for (const text of ['hello', 'ask @Hermes-gpt', '@Hermes', '@Hermes-gpt ', '@Plain-x']) expect(mentionList(text, [hermes, plain], lists)).toBeNull();
    expect(mentionList('@Hermes-gpt', [{ ...hermes, active: false } as AgentEntry], lists)).toBeNull();
  });
});
