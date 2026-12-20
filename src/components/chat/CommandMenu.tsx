import { useEffect, useId, useState, type KeyboardEvent, type RefObject } from 'react';
import { matchCommands, typedCommand, type MenuCommand } from './command-menu-model';

/**
 * What a key does while the list is open: `move` the choice, `pick` it (write `/name ` in the box), `say` why a
 * terminal-only one is not run here, `close` the list, or `pass` it to the box (Enter on a command already typed in full
 * sends it, as Claude Code's terminal does). Null: not a key for the list.
 */
export type MenuKey = { do: 'move'; to: number } | { do: 'pick' | 'say'; command: MenuCommand } | { do: 'close' } | { do: 'pass' } | null;
export function menuKey(key: { key: string; shiftKey?: boolean; composing?: boolean }, shown: MenuCommand[], active: number, typed: string): MenuKey {
  if (!shown.length) return null; const at = Math.min(active, shown.length - 1); const command = shown[at];
  if (key.key === 'ArrowDown' || key.key === 'ArrowUp') return { do: 'move', to: (at + (key.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length };
  if (key.key === 'Escape') return { do: 'close' };
  if ((key.key === 'Enter' && !key.shiftKey && !key.composing) || key.key === 'Tab') {
    if (command.use === 'terminal') return { do: 'say', command };
    const exact = typed.toLowerCase(); if (key.key === 'Enter' && exact && (command.name.toLowerCase() === exact || command.aliases?.some((alias) => alias.toLowerCase() === exact))) return { do: 'pass' };
    return { do: 'pick', command };
  }
  return null;
}

/**
 * The command list under a chat's message box while its whole message is a `/` command being typed: each command's
 * name, what it takes, a line on what it does and where it comes from, narrowed as the name is typed. Up and Down move,
 * Enter or Tab writes the one chosen as `/name ` (nothing is sent until the message is), Escape closes it until the
 * message no longer starts with a command. A terminal-only command is greyed and says why when chosen (`say`). The box
 * stays a textbox that controls the listbox (`combo`), as the @-mention list does (MentionModels.tsx).
 */
export function useCommandMenu(text: string, setText: (text: string) => void, input: RefObject<HTMLTextAreaElement | null>, commands: MenuCommand[], say: (note: string) => void) {
  const typed = typedCommand(text); const [active, setActive] = useState(0); const [closed, setClosed] = useState(false); const id = useId();
  const shown = typed === null || closed ? [] : matchCommands(commands, typed); const open = shown.length > 0; const at = Math.min(active, Math.max(0, shown.length - 1));
  useEffect(() => { if (typed === null) setClosed(false); setActive(0); }, [typed]);
  const optionId = (index: number) => `${id}-command-${index}`; const listId = `${id}-commands`;
  useEffect(() => { if (open) document.getElementById(optionId(at))?.scrollIntoView?.({ block: 'nearest' }); }, [open, at]);
  const pick = (command: MenuCommand) => {
    if (command.use === 'terminal') { say(command.note ?? ''); return; }
    const written = `/${command.name} `; setText(written);
    requestAnimationFrame(() => { const box = input.current; if (box) { box.focus(); box.setSelectionRange(written.length, written.length); } });
  };
  /** Handles the list's keys; true when the key was for the list (the box then does nothing else with it). */
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!open) return false;
    const step = menuKey({ key: event.key, shiftKey: event.shiftKey, composing: event.nativeEvent.isComposing }, shown, at, typed ?? '');
    if (!step || step.do === 'pass') return false;
    event.preventDefault();
    if (step.do === 'move') setActive(step.to); else if (step.do === 'close') setClosed(true); else pick(step.command);
    return true;
  };
  const combo = { 'aria-autocomplete': 'list' as const, ...(open ? { 'aria-controls': listId, 'aria-activedescendant': optionId(at) } : {}) };
  const list = open ? <ul id={listId} className="chat-commands" role="listbox" aria-label="Commands">
    {shown.map((command, index) => <li key={`${command.source}:${command.name}`} id={optionId(index)} role="option" aria-selected={index === at} aria-disabled={command.use === 'terminal' || undefined} className={command.use === 'terminal' ? 'terminal-only' : command.source === 'trace' ? 'trace-command' : undefined}
      onMouseDown={(event) => { event.preventDefault(); pick(command); }} onMouseEnter={() => setActive(index)}>
      <span className="chat-command-name">/{command.name}{command.hint && <span className="chat-command-hint"> {command.hint}</span>}</span>
      <span className="chat-command-text">{command.description}</span>
      <span className="chat-command-from">{command.from}</span>
    </li>)}
  </ul> : null;
  return { combo, list, onKey };
}
