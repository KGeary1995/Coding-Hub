import { useEffect, useId, useState, type KeyboardEvent, type RefObject } from 'react';
import { mentionName, modelOptions, typedMention } from '../../../shared/hermes';
import { agentModels, choosesModels, useAgentModels, useAgentStore } from '../../state/agent-store';
import { mentionedAgent } from '../../runtime/round-table';
import type { AgentEntry } from '../../../shared/agents';

/**
 * What the list shows for the box's text up to the caret: the agent an `@Name-` at the message's start calls (one whose
 * chat takes models), what follows its dash, the models that narrows to (empty while its models are not known), and a
 * key naming this @name, so Escape closes the list for it alone. Null when no such @name is being typed.
 */
export function mentionList(before: string, agents: readonly AgentEntry[], lists: Record<string, string[]>) {
  const typed = typedMention(before); if (!typed || !typed.token.includes('-')) return null;
  // "@Hermes-" has no model yet: the agent is read with a stand-in, and what follows the dash is what narrows the list.
  const called = mentionedAgent(typed.token.replace(/-$/, '-x'), agents); if (!called || !choosesModels(called.entry)) return null;
  const partial = typed.token.slice(typed.token.indexOf('-', called.agent.length) + 1); const offered = lists[called.entry.id];
  return { agent: called.entry, typed, partial, offered, options: offered ? modelOptions(partial, offered) : [], key: `${typed.start}:${typed.token}` };
}

/**
 * The model list under the message box while an `@Hermes-` is typed at a message's start (docs/hermes.md): the models
 * that agent offers, narrowed by what follows the dash. Up and Down move, Enter or Tab writes the one chosen (as
 * mentionName writes it, so it is read back as that model), Escape closes it. The box stays a textbox and controls the
 * listbox (`combo`: aria-autocomplete, aria-activedescendant); the agent's models are asked for once, when the list first opens.
 */
export function useModelMention(text: string, setText: (text: string) => void, input: RefObject<HTMLTextAreaElement | null>) {
  const agents = useAgentStore((state) => state.agents); const lists = useAgentModels((state) => state);
  const [caret, setCaret] = useState(text.length); const [active, setActive] = useState(0); const [closed, setClosed] = useState<string | null>(null); const id = useId();
  const found = mentionList(text.slice(0, caret), agents, lists); const agent = found?.agent ?? null; const typed = found?.typed ?? null; const partial = found?.partial ?? '';
  const offered = found?.offered; const options = found?.options ?? []; const key = found?.key ?? null; const open = Boolean(key && options.length && closed !== key);
  useEffect(() => { if (agent && !offered) void agentModels(agent.id).catch(() => {}); }, [agent, offered]);
  useEffect(() => { setActive(0); }, [key]);
  const choose = (model: string) => {
    if (!typed || !agent || !offered) return; const before = text.slice(0, typed.start); const head = typed.token.slice(0, typed.token.length - partial.length);
    const written = `${before}${head}${mentionName(model, offered)} `; setText(written + text.slice(caret).replace(/^\s+/, '')); setCaret(written.length);
    requestAnimationFrame(() => { const box = input.current; if (box) { box.focus(); box.setSelectionRange(written.length, written.length); } });
  };
  /** Handles the list's keys; true when the key was for the list (the box then does nothing else with it). */
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!open) return false;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setActive((index) => (index + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length); return true; }
    if ((event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) || event.key === 'Tab') { event.preventDefault(); choose(options[Math.min(active, options.length - 1)]); return true; }
    if (event.key === 'Escape') { event.preventDefault(); setClosed(key); return true; }
    return false;
  };
  const listId = `${id}-models`; const optionId = (index: number) => `${id}-model-${index}`;
  // The box stays a textbox (its name and role are what people and tests find it by): a textbox takes aria-autocomplete and aria-activedescendant.
  const combo = { 'aria-autocomplete': 'list' as const, ...(open ? { 'aria-controls': listId, 'aria-activedescendant': optionId(Math.min(active, options.length - 1)) } : {}),
    onSelect: (event: React.SyntheticEvent<HTMLTextAreaElement>) => setCaret(event.currentTarget.selectionStart ?? event.currentTarget.value.length) };
  const list = open ? <ul id={listId} className="chat-mention-models" role="listbox" aria-label={`${agent!.look.name}'s models`}>
    {options.map((model, index) => <li key={model} id={optionId(index)} role="option" aria-selected={index === Math.min(active, options.length - 1)} onMouseDown={(event) => { event.preventDefault(); choose(model); }} onMouseEnter={() => setActive(index)}>{model}</li>)}
  </ul> : null;
  return { combo, list, onKey, setCaret };
}
