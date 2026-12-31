import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, Sparkles } from 'lucide-react';
import { effortLabel, modelLabel, DEFAULT_MODEL } from '../../../shared/model-name';
import type { ModelChange } from '../../../shared/chat';
import type { AgentConfig } from '../../../shared/types';
import { changeModel, useChatModels } from '../../runtime/chat-model';
import { Popup } from '../shell/RowMenu';
import type { MenuItem } from '../shell/MenuButton';
import { geminiModel, modelMenu } from './model-menu-model';

/**
 * A chat's model and effort, beside its permissions: the ones in use, and a menu to change either while it runs (Claude
 * Code's model from its next step; its effort, Codex and Gemini from the next message) or for its next start. `live`: what the running chat reports.
 */
export function ModelMenu({ sessionId, config, directory, live, running, busy, disabled, onError, own }: { sessionId: string; config: Extract<AgentConfig, { engine: 'claude' | 'codex' | 'gemini' }>; directory: string | null; live: { model: string | null; effort?: string; later?: boolean }; running: boolean; busy: boolean; disabled: boolean; onError: (message: string) => void; /** A chat that is asked in its own way (one in the cloud, or one not started yet): what it was asked for and has not taken yet, and when a change applies. `fresh`: nothing is started, so the agent's default can be chosen again. `defaults`: this computer's settings say what that is. `away`: the computer that lists its models. */ own?: { asked: ModelChange | null; choose: (change: ModelChange) => void; when: string; fresh?: true; defaults?: true; away?: Parameters<typeof useChatModels>[3] } }) {
  const when = useId(); const button = useRef<HTMLButtonElement>(null); const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  /** Chosen and not yet taken: Claude answers between two steps of a reply, Gemini at its end. Shown dimmed until then, or until nothing came of it (the thread says why). */
  const [waits, setAsked] = useState<ModelChange | null>(null); const asked = own ? own.asked : waits;
  useEffect(() => setAsked(null), [live.model, live.effort, running]);
  useEffect(() => { if (!asked || busy) return; const timer = setTimeout(() => setAsked(null), 5000); return () => clearTimeout(timer); }, [asked, busy]);
  const { engine } = config; const { models, defaults: here, error } = useChatModels(config, directory, at !== null, own?.away);
  // What this computer's settings start with says nothing of the cloud.
  const defaults = own && !own.defaults ? undefined : here;
  const model = (running && live.model) || config.model || defaults?.model || '';
  const saved = config.engine === 'codex' ? config.reasoningEffort : config.engine === 'claude' ? config.effort ?? null : null;
  const effort = (running && live.effort) || saved || (config.model ? null : defaults?.effort ?? null);
  const shown = asked?.model ?? model; const wanted = asked?.effort !== undefined ? asked.effort : effort;
  const gemini = engine === 'gemini' ? geminiModel(shown) : null; const level = effortLabel(gemini ? gemini.level : wanted) || (gemini ? '' : wanted ?? '');
  const name = shown ? modelLabel(gemini?.base ?? shown) : DEFAULT_MODEL;
  const view = modelMenu(engine, models ?? [], model, effort);
  const choose = (change: ModelChange) => { if (own) { own.choose(change); return; } if (running) setAsked(change); void changeModel(sessionId, change).then((failure) => { if (failure) setAsked(null); onError(failure ?? ''); }); };
  /** Offered whether or not the models could be listed: a model chosen before can always be let go. */
  const unset: MenuItem[] = own?.fresh ? [{ label: DEFAULT_MODEL, ...(defaults?.model ? { detail: modelLabel(defaults.model) } : {}), role: 'menuitemradio', checked: !config.model, onSelect: () => { if (config.model || saved) choose({ model: '', effort: null }); } }] : [];
  const items: MenuItem[] = !models ? [...unset, { label: error ? 'The models could not be listed' : 'Loading models…', ...(error ? { detail: error } : {}), disabled: true, onSelect: () => {} }] : [
    ...unset,
    ...view.models.map((item): MenuItem => { const checked = item.checked && !(own?.fresh && !config.model); return { label: item.name, role: 'menuitemradio', checked, onSelect: () => { if (!checked) choose(item.change); } }; }),
    ...(view.efforts.length ? [{ label: 'Effort', onSelect: () => {}, choices: view.efforts.map((item) => ({ label: item.name, name: `${item.name} effort`, checked: item.checked, onSelect: () => { if (!item.checked) choose(item.change); } })) }] : []),
  ];
  // Gemini's is asked for only once the reply ends, so until then it is `asked`; the others say themselves that theirs waits.
  const later = running && busy && (live.later === true || (engine === 'gemini' && asked !== null));
  const open = () => { const rect = button.current!.getBoundingClientRect(); setAt({ x: rect.left, y: rect.top > window.innerHeight / 2 ? rect.top - 8 : rect.bottom + 8 }); };
  const close = () => setAt(null);
  return <>
    <button ref={button} type="button" className={`chat-model${asked ? ' asked' : ''}`} aria-label={`Model: ${name}${level ? `, ${level} effort` : ''}`} title={`${name}${level ? ` · ${level}` : ''}. ${own ? own.when : running ? engine === 'claude' ? 'Another model applies from its next step, another effort from your next message.' : 'A change applies from your next message.' : 'A change applies when the chat starts.'}`} aria-haspopup="menu" aria-expanded={at !== null} disabled={disabled} onClick={() => at ? close() : open()} aria-describedby={later ? when : undefined}>
      <Sparkles size={14} aria-hidden="true" /><span className="chat-model-words"><span>{name}</span>{level && <small>{level}</small>}</span><ChevronDown size={14} aria-hidden="true" /></button>
    {later && <small id={when} className="chat-model-when" role="status">from your next message</small>}
    {at && <Popup at={at} row={button} dots={button} label="Model and effort" className="chat-model-menu" items={items} asking={null} close={close} done={() => { button.current?.focus(); close(); }} />}
  </>;
}
