import { describe, expect, it } from 'vitest';
import { HERMES_MODEL_ARG, hermesTerminalNote, isHermesChat, isHermesConfig, matchModel, mentionName, modelMatchProblem, modelOptions, modelProvider, modelSeatName, terminalModelArg, typedMention } from './hermes';
import { builtInRate, modelCore } from './model-prices';

/** Part of the list Hermes Agent 0.23.6 offered over ACP on 2026-12-06 (96 models). */
const OFFERED = ['auto:anthropic/claude-opus-4.6', 'nous:anthropic/claude-opus-5.5', 'nous:anthropic/claude-sonnet-5.5', 'nous:openai/gpt-5.5', 'nous:openai/gpt-5.5-pro', 'nous:google/gemini-4-neon', 'nous:upstage/solar-mini-4-5:free',
  'anthropic:claude-opus-5-5', 'anthropic:claude-opus-5', 'anthropic:claude-sonnet-5-5', 'anthropic:claude-sonnet-5', 'anthropic:claude-opus-4-5-20251101', 'bedrock:us.anthropic.claude-opus-5-5', 'bedrock:us.anthropic.claude-opus-4-6-v1', 'bedrock:openai.gpt-5.5'];

describe('Hermes model names', () => {
  it('reduces a provider-qualified ID to the model, and prices it at that model’s published rate', () => {
    expect(modelCore('nous:openai/gpt-5.5')).toBe('gpt-5.5'); expect(modelCore('bedrock:us.anthropic.claude-opus-4-6-v1')).toBe('claude-opus-4-6'); expect(modelCore('anthropic:claude-haiku-4-5-20251001')).toBe('claude-haiku-4-5-20251001');
    expect(modelCore('claude-opus-5-5')).toBe('claude-opus-5-5'); expect(modelCore('gpt-5.5')).toBe('gpt-5.5');
    expect(builtInRate('nous:anthropic/claude-opus-5.5')).toMatchObject({ model: 'claude-opus-5-5', input: 4 }); expect(builtInRate('bedrock:us.anthropic.claude-haiku-4-5-20251001-v1:0')).toMatchObject({ model: 'claude-haiku-4-5' });
    // A free variant and a model Trace has no price for stay unpriced.
    expect(builtInRate('nous:upstage/solar-mini-4-5:free')).toBeUndefined(); expect(builtInRate('nous:deepseek/deepseek-v4.1-flash')).toBeUndefined();
    expect(modelProvider('nous:openai/gpt-5.5')).toBe('nous'); expect(modelProvider('gpt-5.5')).toBe('');
  });
  it('matches a name typed after @Hermes- whatever its case and punctuation, preferring Nous Portal when providers share the model', () => {
    expect(matchModel('Opus-5.5', OFFERED)).toEqual({ model: 'nous:anthropic/claude-opus-5.5' });
    expect(matchModel('OPUS 5.5', OFFERED, ['anthropic'])).toEqual({ model: 'anthropic:claude-opus-5-5' });
    expect(matchModel('bedrock-opus-5.5', OFFERED)).toEqual({ model: 'bedrock:us.anthropic.claude-opus-5-5' });
    expect(matchModel('gpt-5.5', OFFERED)).toEqual({ model: 'nous:openai/gpt-5.5' });
    expect(matchModel('gpt-5.5-pro', OFFERED)).toEqual({ model: 'nous:openai/gpt-5.5-pro' });
    // "sonnet-5" is claude-sonnet-5 itself, not the 5.5 that only contains it.
    expect(matchModel('sonnet-5', OFFERED)).toEqual({ model: 'anthropic:claude-sonnet-5' });
    expect(matchModel('nous:openai/gpt-5.5', OFFERED)).toEqual({ model: 'nous:openai/gpt-5.5' });
  });
  it('refuses a name that could be several models, and names the closest for an unknown one', () => {
    const opus = matchModel('opus', OFFERED); expect('ambiguous' in opus && opus.ambiguous.length).toBeGreaterThan(2);
    expect(modelMatchProblem('Hermes', 'opus', opus as { ambiguous: string[] })).toMatch(/^@Hermes-opus could be .*claude-opus-5\.5.*Add more of the name/);
    const unknown = matchModel('Opus-9', OFFERED); expect('unknown' in unknown && unknown.unknown[0]).toMatch(/opus/);
    expect(modelMatchProblem('Hermes', 'Opus-9', unknown as { unknown: string[] })).toMatch(/^Hermes offers no model called Opus-9\. The closest: /);
    expect(matchModel('zzz', OFFERED)).toEqual({ unknown: [] });
  });
  it('finds the @name being typed at a message’s start, offers the models it narrows to, and writes one back so it reads as that model', () => {
    expect(typedMention('@Hermes-op')).toEqual({ token: 'Hermes-op', start: 1 }); expect(typedMention('@Codex @Hermes-')).toEqual({ token: 'Hermes-', start: 8 }); expect(typedMention('@Reviewer 2, @Hermes-')).toEqual({ token: 'Hermes-', start: 14 });
    expect(typedMention('ask @Hermes-op')).toBeNull(); expect(typedMention('@Hermes-opus and')).toBeNull();
    expect(modelOptions('opus 5.5', OFFERED)).toEqual(['nous:anthropic/claude-opus-5.5', 'anthropic:claude-opus-5-5', 'bedrock:us.anthropic.claude-opus-5-5']);
    expect(modelOptions('', OFFERED, 3)).toEqual(OFFERED.slice(0, 3));
    for (const model of OFFERED) { const name = mentionName(model, OFFERED); expect(name).toMatch(/^[\p{L}\p{N}_.-]+$/u); expect(matchModel(name, OFFERED)).toEqual({ model }); }
    expect(mentionName('nous:anthropic/claude-opus-5.5', OFFERED)).toBe('claude-opus-5.5'); expect(mentionName('anthropic:claude-opus-5-5', OFFERED)).toBe('anthropic-claude-opus-5-5');
  });
  it('knows Hermes’ channels by the ready-made agent’s id, and says its terminal cannot ask before edits at Ask or Allow edits', () => {
    const terminal = { engine: 'custom' as const, agentId: 'hermes', model: '' }; expect(isHermesConfig(terminal)).toBe(true); expect(isHermesChat(terminal)).toBe(false); expect(isHermesChat({ ...terminal, chat: true })).toBe(true);
    expect(isHermesConfig({ ...terminal, agentId: 'hermes-2' })).toBe(false); expect(isHermesConfig({ engine: 'shell' })).toBe(false);
    expect(hermesTerminalNote(undefined)).toMatch(/^Hermes edits files without asking in a terminal, at Ask too.*Hermes chat/); expect(hermesTerminalNote('edits')).toMatch(/at Allow edits too/); expect(hermesTerminalNote('full')).toBeNull();
  });
  it('names a seat by the model as typed', () => { expect(modelSeatName('Hermes', 'Opus-5.5')).toBe('Hermes · Opus 5.5'); });
});

describe('Hermes terminal model', () => {
  it('takes a model with -m for the ready-made id, a definition’s own models.arg first, and none for other agents', () => {
    expect(terminalModelArg({ id: 'hermes', models: {}, acp: { args: ['acp'] } })).toEqual(['-m', '{model}']); expect(HERMES_MODEL_ARG).toEqual(['-m', '{model}']);
    expect(terminalModelArg({ id: 'hermes', models: { arg: ['--model', '{model}'] }, acp: { args: ['acp'] } })).toEqual(['--model', '{model}']);
    expect(terminalModelArg({ id: 'hermes', models: {} })).toBeNull(); expect(terminalModelArg({ id: 'aider', models: {}, acp: { args: ['acp'] } })).toBeNull();
  });
});
