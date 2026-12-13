import { describe, expect, it } from 'vitest';
import { claudeAttentionKind } from './terminal-approval';

describe('what Claude Code’s notification waits for', () => {
  it('is a permission, a plan or a question by its type, never by the words alone', () => {
    expect(claudeAttentionKind('permission_prompt', 'Claude needs your permission to use Bash')).toBe('permission');
    expect(claudeAttentionKind('permission_prompt', 'Claude needs your approval for the plan')).toBe('plan');
    expect(claudeAttentionKind('elicitation_dialog', 'Approve this? Permission needed')).toBe('question');
    expect(claudeAttentionKind('idle_prompt', 'Claude needs your permission')).toBeNull(); expect(claudeAttentionKind(undefined, '')).toBeNull();
  });
});
