import { createPortal } from 'react-dom';
import { createContext, Fragment, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ArrowLeftRight, Asterisk, Bot, ChevronDown, ChevronRight, FileText, RotateCcw, Settings2, Sparkle, Square, TerminalSquare, TriangleAlert, User, X } from 'lucide-react';
import type { Finding } from '../../../shared/findings';
import { fileName, splitFiles } from '../../../shared/attached-files';
import { askedQuestions, isTracePrompt, late, MAX_ANSWER_TEXT, MAX_FINAL_ROUNDS, toolRequest, toolSummary, waitingImageCount, type ChatBlock, type ChatImage, type ChatQuestion, type PlanChallenge, type RoundTableState, type SubagentStep } from '../../../shared/chat';
import type { ChatItem, ChatSuggestion, ChatThread, SubagentActivity, ToolResult } from '../../state/chat-store';
import type { SeatEngine, Session } from '../../../shared/types';
import { Markdown } from './Markdown';
import { protocolMarker } from './protocol-marker';
import { ConfirmStep } from '../ConfirmStep';
import { HelpTip } from '../HelpTip';
import type { SeatDuty } from '../../../shared/table-seats';
import { joinNames, seatViews, type SeatColour, type SeatView } from './seat-view';
import { SIGNAL_INSTRUCTION } from '../../../shared/task-signal';
import { useDraft } from '../../state/drafts';
import { HERMES_ID } from '../../../shared/hermes';

/**
 * The parts of a chat thread shared by the desktop's chat channels and the phone: messages, tool cards, approvals and
 * a Round Table's bar. They draw what they are given and report what the person does; sending it is the caller's.
 */
export const EMPTY: ChatThread = { runId: null, items: [], results: {}, busy: false, model: null };
/** What an edit is given, all of which toolChanges and the file's name show. */
const EDIT_KEYS = ['file_path', 'old_string', 'new_string', 'replace_all', 'edits', 'content'];
/**
 * What a file tool will change, in full: an edit as the text removed and the text added (each edit of a MultiEdit), a
 * new file as its content. Read from the input's shape, as a tool may be shown under another name (Claude's display
 * name, Gemini CLI's own tools). Null for any other input, or one without the text (Codex names only the files).
 */
export function toolChanges(input: Record<string, unknown>) {
  const text = (value: unknown) => typeof value === 'string' ? value : null;
  const change = (key: number, before: string | null, after: string, all = false) => <div key={key} className="chat-diff">{before !== null && <pre className="removed">{before}</pre>}<pre className="added">{after}</pre>{all && <p>Every match is replaced, not only the first.</p>}</div>;
  if (text(input.old_string) !== null) return change(0, text(input.old_string), text(input.new_string) ?? '', input.replace_all === true);
  if (Array.isArray(input.edits)) { const edits = input.edits.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && text((item as Record<string, unknown>).old_string) !== null); return edits.length ? <>{edits.map((item, index) => change(index, text(item.old_string), text(item.new_string) ?? '', item.replace_all === true))}</> : null; }
  if (text(input.file_path) !== null && text(input.content) !== null) return change(0, null, text(input.content)!);
  return null;
}

/** `decided`: the person's answer to the request this call asked (requestLinks), shown here instead of a second card, with the request's own words (`request`). */
export function ToolCard({ block, result, decided, request }: { block: Extract<ChatBlock, { type: 'tool' }>; result?: ToolResult; decided?: 'allowed' | 'denied'; request?: string }) {
  // A block from a linked computer on another version may come without its input: shown as none rather than failing.
  const input = block.input && typeof block.input === 'object' ? block.input : {};
  const summary = toolSummary(block.name, input);
  const changes = toolChanges(input);
  return <details className={`chat-tool ${result?.isError ? 'error' : ''} ${result?.ended ? 'ended' : result ? 'done' : 'running'}`}>
    <summary><ChevronRight size={13} className="chat-chevron" aria-hidden="true" /><strong>{block.name}</strong><span className="chat-tool-summary" title={summary}>{summary}</span>{decided && <span className="chat-tool-decided">{decided === 'allowed' ? 'Allowed by you' : 'Denied by you'}</span>}<span className="chat-tool-state">{!result ? 'running…' : result.ended ? 'no result' : result.isError ? 'failed' : 'done'}</span>{decided && request && <span className="chat-tool-request">{request}</span>}</summary>
    {/* A command in full, as the summary line cuts it short; a file change as removed and added text; else the input. */}
    {changes ?? (block.name === 'Bash' ? summary && <pre className="chat-tool-input">{summary}</pre> : <pre className="chat-tool-input">{JSON.stringify(input, null, 2).slice(0, 4000)}</pre>)}
    {result && (result.text || result.image) && <pre className="chat-tool-output">{result.text || '(an image)'}</pre>}
  </details>;
}

/**
 * A question the agent asked (AskUserQuestion) with no question card in this thread (a resumed transcript): its questions,
 * and the answer its result recorded, so a resumed conversation does not lose what was asked and answered.
 */
export function QuestionRecord({ block, result }: { block: Extract<ChatBlock, { type: 'tool' }>; result?: ToolResult }) {
  const questions = askedQuestions(block.name, block.input) ?? [];
  return <div className="chat-tool chat-question-record done" role="group" aria-label="Question">
    <p className="chat-question-head"><strong>Question</strong></p>
    {questions.map((item, index) => <p key={index} className="chat-question-text">{item.question}</p>)}
    <p className="chat-question-answer">{result?.text ? <>Answer: {result.text}</> : result ? 'No answer was recorded.' : 'Waiting for the answer.'}</p>
  </div>;
}

/** What a subagent's tool call is doing, as a person says it: "Reading src/app.ts". */
const DOING: Record<string, string> = { Read: 'Reading', Edit: 'Editing', MultiEdit: 'Editing', NotebookEdit: 'Editing', Write: 'Writing', Bash: 'Running', Grep: 'Searching for', Glob: 'Looking for', WebFetch: 'Fetching', WebSearch: 'Searching the web for', Task: 'Starting a subagent:', Agent: 'Starting a subagent:', TodoWrite: 'Updating its task list' };
/** A subagent's step in one line: a tool call as what it is doing, its words as their first line. */
export function stepLine(step: Extract<SubagentStep, { kind: 'text' | 'tool' }>) {
  if (step.kind === 'text') { const line = step.text.trim().split('\n')[0]; return line.length > 120 ? `${line.slice(0, 120)}…` : line; }
  const summary = step.summary.split('\n')[0]; if (step.name === 'TodoWrite') return DOING.TodoWrite;
  return DOING[step.name] ? `${DOING[step.name]} ${summary}`.trim() : `${step.name} ${summary}`.trim();
}
/**
 * What a subagent is doing, under the Agent call that started it: folded, its latest action while it works or that it
 * finished; open, its steps, each tool call with what it returned.
 */
export function SubagentSteps({ activity }: { activity: SubagentActivity }) {
  const results = new Map(activity.steps.flatMap((step) => step.kind === 'result' ? [[step.toolUseId, step] as const] : []));
  const called = new Set(activity.steps.flatMap((step) => step.kind === 'tool' ? [step.id] : []));
  const latest = [...activity.steps].reverse().find((step): step is Extract<SubagentStep, { kind: 'text' | 'tool' }> => step.kind !== 'result');
  const count = activity.first + activity.steps.length; const line = activity.ended ? `Finished · ${count} ${count === 1 ? 'step' : 'steps'}` : latest ? stepLine(latest) : 'Starting…';
  return <details className={`chat-tool chat-subagent ${activity.ended ? 'done' : 'running'}`}>
    <summary><ChevronRight size={13} className="chat-chevron" aria-hidden="true" /><strong>Subagent</strong><span className="chat-tool-summary" title={line}>{line}</span><span className="chat-tool-state">{activity.ended ? 'finished' : 'working…'}</span></summary>
    <ol className="chat-subagent-steps">
      {activity.first > 0 && <li className="chat-subagent-earlier">{activity.first} earlier {activity.first === 1 ? 'step' : 'steps'} not shown</li>}
      {activity.steps.map((step, index) => { const key = activity.first + index;
        if (step.kind === 'text') return <li key={key} className="chat-subagent-text">{step.text}</li>;
        // A result goes under its tool call; one whose call was dropped (the oldest steps go first) stands alone.
        if (step.kind === 'result') return called.has(step.toolUseId) ? null : <li key={key} className={step.isError ? 'error' : ''}>{step.text && <pre>{step.text}</pre>}</li>;
        const result = results.get(step.id);
        return <li key={key} className={result?.isError ? 'error' : ''}><strong>{step.name}</strong> <span className="chat-subagent-summary">{step.summary}</span>{result?.text && <pre>{result.text}</pre>}</li>; })}
    </ol>
  </details>;
}

/** An answer to an approval: allow or not, Allow edits, and an AskUserQuestion's answers (question to answer). */
export type Answer = (allow: boolean, allowEdits?: boolean, answers?: Record<string, string>) => void;
/** One question's answer: the options chosen (with Other's text in its place), joined as Claude Code's own does for several. */
export const questionAnswer = (chosen: readonly string[], other: string) => chosen.map((label) => label === OTHER ? other.trim() : label).filter(Boolean).join(', ').slice(0, MAX_ANSWER_TEXT);
const OTHER = '\u0000other';
/** The choices an answer names (questionAnswer read back), ticked in a window that did not answer; text no option has is Other's. */
export function answeredChoices(question: ChatQuestion, answer: string): string[] {
  if (!answer) return []; const labels = question.options.map((option) => option.label); const parts = question.multiSelect ? answer.split(', ') : [answer];
  const named = labels.filter((label) => parts.includes(label)); return parts.some((part) => !labels.includes(part)) ? [...named, OTHER] : named;
}

/**
 * Claude's questions (AskUserQuestion): each with its options, one or several, and Other to type an answer. Sending
 * gives Claude the answers; Skip declines, so Claude knows they were not answered.
 */
export function Questions({ item, questions, agent, answer, quiet = false }: { item: Extract<ChatItem, { kind: 'permission' }>; questions: ChatQuestion[]; agent: string; answer: Answer; quiet?: boolean }) {
  const watching = useContext(WatchOnly);
  // Float inside this channel only. Later returns the same controls to their place in the thread.
  const anchor = useRef<HTMLSpanElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [later, setLater] = useDraft('question-later:' + item.id, false);
  useLayoutEffect(() => { setHost(anchor.current?.closest<HTMLElement>('.chat-view') ?? null); }, [item.id]);
  const floating = !watching && !item.answer && !later && host;
  // Kept by request (useDraft): the thread is drawn anew when its tile is maximised or another page opens, and the picks outlive it.
  const [draft, setDraft] = useDraft(`question:${item.id}`, { chosen: questions.map((): string[] => []), other: questions.map(() => '') }); const { chosen, other } = draft;
  const setChosen = (change: (current: string[][]) => string[][]) => setDraft((current) => ({ ...current, chosen: change(current.chosen) })); const setOther = (change: (current: string[]) => string[]) => setDraft((current) => ({ ...current, other: change(current.other) }));
  const pick = (index: number, label: string, many: boolean) => setChosen((current) => current.map((list, at) => at !== index ? list : many ? (list.includes(label) ? list.filter((item) => item !== label) : [...list, label]) : [label]));
  const answers = questions.map((_question, index) => questionAnswer(_question.options.length ? chosen[index] : [OTHER], other[index]));
  const ready = answers.every(Boolean);
  const send = () => { if (ready) answer(true, false, Object.fromEntries(questions.map((question, index) => [question.question, answers[index]]))); };
  // Once answered: what was chosen, as the thread has it (from any window), or this window's own picks from a Trace that does not send them.
  const given = item.answer === 'allowed' ? questions.map((question, index) => item.answers ? item.answers[question.question] ?? '' : answers[index]) : null;
  const ticked = (index: number) => given && !chosen[index].length ? answeredChoices(questions[index], given[index]) : chosen[index];
  const card = <div className={`chat-permission chat-questions ${item.answer ?? 'open'}`} role={item.answer || quiet ? undefined : 'alert'}>
    <p><strong>{agent} asks you {questions.length > 1 ? `${questions.length} questions` : 'a question'}</strong></p>
    {questions.map((question, index) => { const many = question.multiSelect; const name = `${item.id}-${index}`; return <fieldset key={index} className="chat-question" disabled={Boolean(item.answer) || Boolean(watching)}>
      <legend>{question.header && <span className="chat-question-header">{question.header}</span>}{question.question}</legend>
      {question.options.map((option) => <label key={option.label} className="chat-question-option"><input type={many ? 'checkbox' : 'radio'} name={name} checked={ticked(index).includes(option.label)} onChange={() => pick(index, option.label, many)} /><span><b>{option.label}</b>{option.description && <small>{option.description}</small>}</span></label>)}
      {question.options.length > 0 && question.other !== false && <label className="chat-question-option"><input type={many ? 'checkbox' : 'radio'} name={name} checked={ticked(index).includes(OTHER)} onChange={() => pick(index, OTHER, many)} /><span><b>Other</b></span></label>}
      {(!question.options.length || chosen[index].includes(OTHER)) && !item.answer && !watching && <input className="chat-question-other" aria-label={`Your answer to: ${question.question}`} placeholder="Type your answer" maxLength={MAX_ANSWER_TEXT} value={other[index]} onChange={(event) => { const value = event.target.value; setOther((current) => current.map((text, at) => at === index ? value : text)); }} onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); send(); } }} />}
      {given?.[index] && <p className="chat-question-answer">Your answer: {given[index]}</p>}
    </fieldset>; })}
    {item.answer ? <p className="chat-permission-answer">{item.answer === 'allowed' ? 'Answered' : item.answer === 'denied' ? 'Skipped' : 'No longer waiting'}</p>
      : watching ? <p className="chat-permission-answer">{watching}</p>
      : <div className="chat-permission-actions">
        <button className="button primary" disabled={!ready} title={ready ? undefined : 'Answer every question first'} onClick={send}>Send {questions.length > 1 ? 'answers' : 'answer'}</button>
        <button className="button secondary" title={`Tell ${agent} you won't answer`} onClick={() => answer(false)}>Skip</button>
        {floating && <button type="button" className="quiet-button" title="Keep this question in the conversation" onClick={() => setLater(true)}>Later</button>}
      </div>}
  </div>;
  return <><span ref={anchor} hidden />{floating ? createPortal(<section role="dialog" aria-label={agent + ' has a question'} className="chat-question-popup" onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); setLater(true); } }}>{card}</section>, floating) : card}</>;
}

/** `engine`: the seat's agent. A seat's name says it only by default (a seat may be named Reviewer, or Codex 2). */
/** A thread shown where its requests may not be answered (a watch-only phone): the line said instead of the answer buttons. */
export const WatchOnly = createContext<string | null>(null);
/**
 * `quiet`: the request is already announced as an alert by the channel's tile (its strip under the header, for the tile's
 * own agent), so the card is not a second one; a hidden seat's request, which no tile announces, and the phone's stay alerts.
 */
export function Permission({ item, agent, engine, answer, quiet = false }: { item: Extract<ChatItem, { kind: 'permission' }>; agent: string; engine?: SeatEngine; answer: Answer; quiet?: boolean }) {
  const watching = useContext(WatchOnly);
  const questions = askedQuestions(item.toolName, item.input);
  if (questions) return <Questions item={item} questions={questions} agent={agent} answer={answer} quiet={quiet} />;
  // An edit is approved seeing what it changes, not only the file's name (the streams pass the tool's input). Any other tool, or one given more than an edit has, seeing all it was given.
  const input = item.input && typeof item.input === 'object' ? item.input : {}; const changes = Object.keys(input).every((key) => EDIT_KEYS.includes(key)) ? toolChanges(input) : null;
  const claude = engine ? engine === 'claude' : agent === 'Claude'; const summary = changes ? toolSummary(item.toolName, input) : toolRequest(claude ? item.tool ?? item.toolName : item.toolName, input, claude);
  return <div className={`chat-permission ${item.answer ?? 'open'}`} role={item.answer || quiet ? undefined : 'alert'}>
    <p><strong>{agent} wants to use {item.toolName}</strong>{item.description && item.description !== summary ? ` · ${item.description}` : ''}</p>
    {summary && <pre>{summary}</pre>}
    {changes && <div className="chat-permission-changes">{changes}</div>}
    {item.folders?.length ? <p>In the folder {item.folders.join(', ')}</p> : null}
    {item.beyond && <p>This asks for more than one command or edit in the chat’s folder: another folder, the network or other access.</p>}
    {item.answer ? <p className="chat-permission-answer">{item.answer === 'allowed' ? 'Allowed' : item.answer === 'denied' ? 'Denied' : 'No longer waiting'}</p>
      : watching ? <p className="chat-permission-answer">{watching}</p>
      : <div className="chat-permission-actions">
        <button className="button primary" onClick={() => answer(true)}>Allow</button>
        {item.canAllowEdits && ((engine ? engine === 'codex' : agent === 'Codex')
          ? <button className="button secondary" title="Allow this kind of action without asking for the rest of this session" onClick={() => answer(true, true)}>Allow for this session</button>
          : <button className="button secondary" title="Let Claude edit files without asking for the rest of this run" onClick={() => answer(true, true)}>Allow all edits this run</button>)}
        <button className="button secondary" onClick={() => answer(false)}>Deny</button>
      </div>}
  </div>;
}

/**
 * Whether a message can be sent while the agent replies: Claude Code takes it into the reply under way (1.56.0,
 * ClaudeStream.waiting), Codex into its running turn (turn/steer, CodexStream.steered), Hermes Agent (`agentId`) into its
 * running turn too (`/steer`, AcpStream.joining). Gemini and other custom agents answer one message at a time, so theirs
 * is held by the window above the box and sent once the reply has ended (ChatView `waiting`, chatWaiting).
 */
export const joinsReply = (engine: SeatEngine, agentId?: string) => engine === 'claude' || engine === 'codex' || (engine === 'custom' && agentId === HERMES_ID);
/** Whether a message written while the agent waits for an approval declines it and says why: Claude alone takes a reason (`answer`'s `reason`). */
export const declinesWithMessage = (engine: SeatEngine) => engine === 'claude';
/** `custom`: a custom agent's own name is used where its session is known (agentLabel). */
export const AGENT = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', custom: 'Agent' } as const;
/** What a seat's messages say beside its name: at a discussion the same words as the bar's "Edits files" select and "review"; at a hierarchy what it does. */
export const roleLabel = (role: string) => role === 'driver' ? 'Edits files' : role === 'reviewer' ? 'Reviews' : role;
const PHASE = (many: boolean): Record<RoundTableState['phase'], string> => ({ joining: many ? 'Catching the others up' : 'Catching the other agent up', answering: many ? 'All answering' : 'Both answering', discussing: 'Discussing', acting: 'Making the changes', idle: 'Your turn' });

/** `agents`: the thread's subagents (ChatThread.agents), drawn under their Agent calls. */
export interface ItemProps { item: ChatItem; results: Record<string, ToolResult>; agents?: ChatThread['agents']; agent: string; engine?: SeatEngine; author?: SeatEngine | 'planner'; answer: (requestId: string) => Answer; view: (url: string) => void; role?: string;
  /** A second seat of the same colour at a table: its lighter shade (seat-view.ts withShades). */ shade?: boolean;
  /** The person's answers to this message's tool calls (requestLinks), as lines of "block id<TAB>allowed|denied<TAB>the request's description": a string, so sameItem compares it by value. */ decided?: string;
  /** This message's question calls that have their question card in the thread (requestLinks `carded`), as lines of block ids: only those are left to the card. */ carded?: string;
  /** A request the channel's tile already announces (Permission `quiet`). */ quiet?: boolean }
/**
 * Whether a message would draw the same: the store keeps a settled item's object while another streams, and the tool
 * results that matter are its own tool calls'. So a streamed piece, a keystroke in the message box or another channel's
 * change draws again only the message it touches, not every message's Markdown.
 */
export function sameItem(before: ItemProps, after: ItemProps) {
  if (before.item !== after.item || before.agent !== after.agent || before.engine !== after.engine || before.author !== after.author || before.role !== after.role || before.answer !== after.answer || before.view !== after.view || before.shade !== after.shade || before.decided !== after.decided || before.carded !== after.carded || before.quiet !== after.quiet) return false;
  const item = after.item;
  return (before.results === after.results && before.agents === after.agents) || item.kind !== 'assistant' || item.blocks.every((block) => block.type !== 'tool' || (before.results[block.id] === after.results[block.id] && before.agents?.[block.id] === after.agents?.[block.id]));
}
/**
 * A function whose identity never changes and which calls the latest `fn`: answer handlers built in render stay the
 * same for sameItem, and still use the run that is current when the person answers.
 */
export function useSteady<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const latest = useRef(fn); latest.current = fn;
  return useCallback((...args: A) => latest.current(...args), []);
}

/** One seat's conversation, as the thread merges it. */
export interface SeatThread { seat: SeatView; thread: ChatThread }
export interface ThreadEntry { item: ChatItem; seat: SeatView; thread: ChatThread }
/**
 * A table's thread: the lead's items with every other seat's, in the order they came. Trace's prompts to the other seats
 * stay out (their `user` items); `hideTracePrompts` keeps them out of the lead's items too (a hierarchy: the person's own
 * messages show, at their order).
 */
export function mergeThread(sources: SeatThread[], hideTracePrompts = false): ThreadEntry[] {
  return sources.flatMap(({ seat, thread }) => thread.items.filter((item) => seat.lead ? !hideTracePrompts || item.kind !== 'user' || !isTracePrompt(item.text) : item.kind !== 'user').map((item) => ({ item, seat, thread })))
    .sort((a, b) => (a.item.order ?? 0) - (b.item.order ?? 0));
}
/** mergeThread, kept while no seat's items changed: a keystroke or a status change does not merge and sort the whole thread again. */
export function useMergedThread(sources: SeatThread[], hideTracePrompts = false): ThreadEntry[] {
  const last = useRef<{ key: unknown[]; value: ThreadEntry[] } | null>(null);
  const key = [hideTracePrompts, ...sources.flatMap(({ seat, thread }) => [thread.items, seat.id, seat.name, seat.role, seat.colour, seat.lead])];
  if (!last.current || last.current.key.length !== key.length || last.current.key.some((value, index) => !Object.is(value, key[index]))) last.current = { key, value: mergeThread(sources, hideTracePrompts) };
  return last.current.value;
}
/** What answers an approval card: the seat it came from, the request and the person's choice. */
export type SeatAnswer = (seatId: string, requestId: string, allow: boolean, allowEdits?: boolean, answers?: Record<string, string>) => unknown;
/**
 * Each seat's answer handler (ItemProps.answer), the same function for a seat every time and calling the latest `answer`,
 * so sameItem still holds while the approval of any seat is answerable.
 */
export function seatAnswers(latest: { current: SeatAnswer }) {
  const made = new Map<string, ItemProps['answer']>();
  return (seatId: string): ItemProps['answer'] => { let handler = made.get(seatId); if (!handler) { handler = (requestId) => (allow, allowEdits, answers) => { void latest.current(seatId, requestId, allow, allowEdits, answers); }; made.set(seatId, handler); } return handler; };
}
export function useSeatAnswers(answer: SeatAnswer) {
  const latest = useRef(answer); latest.current = answer;
  const getter = useRef<ReturnType<typeof seatAnswers>>(); getter.current ??= seatAnswers(latest);
  return getter.current;
}
/**
 * Which requests the person answered are already said by their tool call's card: an approval allowed or denied is drawn as
 * "Allowed by you" on the call it asked about, with the request's description, not as a second card. The call is the one
 * the request names (its tool use id), else the first call before it of the same tool and input that no other request
 * took: requests come in the order of their calls. `hidden`: those requests; `decided`: by assistant message, its calls'
 * answers, as ItemProps takes them. A request no card matches (a Codex approval names only its files) keeps its own card.
 * A question keeps its card, which says it with its answers; `carded`: by assistant message, the question calls that
 * have one (a resumed transcript has none: its calls are drawn as questions themselves).
 */
export function requestLinks(items: readonly ChatItem[]): { hidden: Set<string>; decided: Map<string, string>; carded: Map<string, string> } {
  const hidden = new Set<string>(); const decided = new Map<string, string>(); const carded = new Map<string, string>(); const claimed = new Set<string>();
  const add = (map: Map<string, string>, key: string, line: string) => map.set(key, map.has(key) ? `${map.get(key)}\n${line}` : line);
  items.forEach((item, at) => {
    if (item.kind !== 'permission') return;
    const question = Boolean(askedQuestions(item.toolName, item.input));
    if (!question && item.answer !== 'allowed' && item.answer !== 'denied') return;
    const input = JSON.stringify(item.input ?? {});
    const fits = (block: Extract<ChatBlock, { type: 'tool' }>) => !claimed.has(block.id) && (item.toolUseId ? block.id === item.toolUseId : (question ? Boolean(askedQuestions(block.name, block.input)) : block.name === item.toolName) && JSON.stringify(block.input ?? {}) === input);
    for (let back = at - 1; back >= 0; back--) {
      const before = items[back]; if (before.kind === 'user') return; if (before.kind !== 'assistant') continue;
      const block = before.blocks.find((candidate): candidate is Extract<ChatBlock, { type: 'tool' }> => candidate.type === 'tool' && fits(candidate));
      if (!block) continue;
      claimed.add(block.id);
      if (question) add(carded, before.id, block.id);
      else { hidden.add(item.id); add(decided, before.id, `${block.id}\t${item.answer}\t${item.description.replace(/\s+/g, ' ').trim()}`); }
      return;
    }
  });
  return { hidden, decided, carded };
}
const LINKS = new WeakMap<readonly ChatItem[], ReturnType<typeof requestLinks>>();
/**
 * requestLinks, worked out once for each version of a thread's items (the store keeps the array while nothing in it
 * changed): before, every draw of the chat (each keystroke in the message box) worked it out again for every seat.
 */
export function threadLinks(items: readonly ChatItem[]) { let found = LINKS.get(items); if (!found) { found = requestLinks(items); LINKS.set(items, found); } return found; }
/**
 * A table's messages, each labelled with its seat's name and what it does there; the person's own say You.
 * `tileAnnounces`: the desktop, where the tile announces its own agent's requests (Permission `quiet`).
 */
export function ThreadItems({ entries, table, answerFor, view, tileAnnounces = false }: { entries: ThreadEntry[]; table: boolean; answerFor: (seatId: string) => ItemProps['answer']; view: (url: string) => void; tileAnnounces?: boolean }) {
  return <>{entries.map(({ item, seat, thread }) => { const { hidden, decided, carded } = threadLinks(thread.items); if (hidden.has(item.id)) return null;
    return <Item key={seat.lead ? item.id : `${seat.id}-${item.id}`} item={item} results={thread.results} agents={thread.agents} agent={seat.name} engine={seat.engine} author={table ? seat.colour : undefined} shade={table && seat.shade ? true : undefined} role={table ? seat.role : undefined} decided={decided.get(item.id)} carded={carded.get(item.id)} quiet={tileAnnounces && seat.lead ? true : undefined} answer={answerFor(seat.id)} view={view} />; })}</>;
}
/** Desktop channels keep the full thread in the store. Only the recent part needs layout in
 * every tile on resize. Keep outstanding questions and approvals reachable across the cutoff. */
export const HISTORY_PAGE = 80;
export function channelPage(entries: ThreadEntry[], start: number) {
  if (start <= 0) return entries;
  return entries.filter(({ item }, index) => index >= start || (item.kind === 'permission' && !item.answer));
}

export function ChannelHistory({ away, onEarlier, entries, ...props }: Parameters<typeof ThreadItems>[0] & { away: boolean; onEarlier: () => void }) {
  // While reading, keep the first row fixed as replies arrive. Back at Latest, release older pages.
  const [first, setFirst] = useState<number | null>(null);
  const start = Math.min(first ?? Infinity, Math.max(0, entries.length - HISTORY_PAGE));
  const anchor = useRef<{ element: HTMLElement; below: number } | null>(null);
  useLayoutEffect(() => {
    if (away && first === null) setFirst(start);
    if (!away && first !== null) setFirst(null);
  }, [away, first, start]);
  useLayoutEffect(() => {
    const saved = anchor.current;
    if (saved) { anchor.current = null; saved.element.scrollTop = saved.element.scrollHeight - saved.below; }
  }, [start]);
  const page = useMemo(() => channelPage(entries, start), [entries, start]);
  return <>
    {start > 0 && <button type="button" className="quiet-button small chat-earlier" onClick={(event) => {
      const element = event.currentTarget.parentElement!;
      anchor.current = { element, below: element.scrollHeight - element.scrollTop };
      onEarlier();
      setFirst(Math.max(0, start - HISTORY_PAGE));
    }}>Show earlier messages</button>}
    <ThreadItems {...props} entries={page} />
  </>;
}

/**
 * Whether a chat should keep following new content after a scroll: not once the person scrolled up, however little
 * (a wheel's first step during a fast reply is often under the 40 px that counts as the bottom, and new text pulled
 * them back down); again once they are back within 40 px of the bottom. Following only ever scrolls down. A drop that
 * leaves the box at its very bottom is the thread shrinking (the working row goes when a turn ends, and the browser
 * clamps scrollTop down), not the person: a scroll up leaves at least its own step below.
 */
export function followsBottom(element: HTMLElement, lastTop: { current: number }, pinned = false) {
  // Changing display scale can round scrollTop and fire scroll before ResizeObserver. Keep following through that subpixel shift.
  if (pinned && Math.abs(element.scrollTop - lastTop.current) < 1) return true;
  const below = element.scrollHeight - element.scrollTop - element.clientHeight;
  const up = element.scrollTop < lastTop.current - 1 && below > 1; lastTop.current = element.scrollTop;
  return !up && below < 40;
}
/**
 * Follows the newest message when the thread changes size (the window resized, a tile maximised or the grid restored)
 * while the person is at the bottom. The thread's layout effect follows only new content, so a narrower thread was left
 * short of its end, with no Latest to say so (1.72 audit). Returns what stops it.
 */
export function followOnResize(element: { scrollTop: number; scrollHeight: number }, pinned: { current: boolean }, Observer: new (callback: () => void) => { observe: (target: never) => void; disconnect: () => void }) {
  const observer = new Observer(() => { if (pinned.current) element.scrollTop = element.scrollHeight; }); observer.observe(element as never);
  return () => observer.disconnect();
}

/** Popping out or docking Bots moves the same DOM into another document. Rebind after the portal has moved. */
export function useFollowOnResize(scroller: RefObject<HTMLDivElement>, pinned: { current: boolean }, child: Window | null) {
  useEffect(() => {
    const element = scroller.current; const Observer = element?.ownerDocument.defaultView?.ResizeObserver;
    if (element && Observer) return followOnResize(element, pinned, Observer);
  }, [scroller, pinned, child]);
}
/**
 * After an answer or a closed question takes away the control that had the focus, the focus goes to `target` (the message
 * box, the button that asked) rather than to the page, where a keyboard user had to start again (1.72 audit). Only when
 * nothing else took it meanwhile: the focus is on the page itself, or on an element no longer in it.
 */
export function refocus(doc: { activeElement: { isConnected?: boolean } | null; body: unknown }, target: { focus: () => void } | null | undefined) {
  const active = doc.activeElement; if (!target || (active && active !== doc.body && active.isConnected !== false)) return false;
  target.focus(); return true;
}
/** An empty conversation's words: a chat names its agent, a Round Table everyone at it (`table`; it said "Ask Claude" at a table of two agents). `cloud`: it goes on from a cloud session, whose conversation the agent has and this chat does not show. */
export function emptyThread(agent: string, running: boolean, table: string | null, cloud = false) {
  if (running && cloud) return { title: 'Goes on from the cloud', line: `${agent} has the whole conversation from the cloud and works in a copy of the project here. What was said there stays on its own line in the sidebar.` };
  return running ? { title: 'No messages yet', line: `Ask ${table ?? agent} about this project. Paste or drop files or screenshots to include them.` } : { title: `${agent} is not running`, line: `Start the channel to chat with ${agent} in this folder.` };
}
/** What a working seat is doing now, as a person says it: its latest tool call still waiting for a result ("Running npm test"), else null (it is writing). */
export function currentStep(thread: ChatThread): string | null {
  for (let at = thread.items.length - 1; at >= 0; at--) {
    const item = thread.items[at]; if (item.kind === 'user') return null; if (item.kind !== 'assistant') continue;
    for (let index = item.blocks.length - 1; index >= 0; index--) {
      const block = item.blocks[index]; if (block.type === 'text' && block.text.trim()) return null; if (block.type !== 'tool') continue;
      if (thread.results[block.id]) return null;
      const line = stepLine({ kind: 'tool', id: block.id, name: block.name, summary: toolSummary(block.name, block.input && typeof block.input === 'object' ? block.input : {}) } as Extract<SubagentStep, { kind: 'tool' }>);
      return line.length > 80 ? `${line.slice(0, 80)}…` : line;
    }
  }
  return null;
}
/** Whether a thread has a request (an approval or a question) still waiting for the person. */
export const waitsForAnswer = (thread: ChatThread) => thread.items.some((item) => item.kind === 'permission' && !item.answer);
/**
 * The working line: what the agent is doing ("Running npm test…") or "Working…"; a table names who works, from the seats
 * that are busy ("The Round Table" while none has written yet). While a request waits for the person it says so instead:
 * the agent is not working then, it is waiting (before 1.72 a playful word and three dots ran on beside the request).
 */
export const workingText = (names: readonly string[], step: string | null, table: boolean, waiting = false) => {
  const what = waiting ? 'Waiting for your answer' : step ? `${step}…` : 'Working…';
  return !table ? what : `${names.length ? joinNames(names) : 'The Round Table'}: ${waiting ? what.charAt(0).toLowerCase() + what.slice(1) : what}`;
};

/**
 * The message box's hint, longest first: the first that fits the box's width, else the last. A text area's hint is cut
 * mid-letter with no ellipsis, so a narrow tile or the phone gets a shorter wording instead. Without ResizeObserver
 * (tests) the first stays.
 */
/**
 * The message box, and the suggested next message (from 1.60) greyed inside it while it is empty, once a reply has ended.
 * Tab, or its button (Use on a touch screen, which has no Tab), puts it in the box to edit or send: it is never sent by
 * itself. A click elsewhere in the box only puts the cursor there. It goes once the person writes or a turn starts. The
 * frame is there without a suggestion too, so the box is not made again, and keeps the cursor, when one comes or goes.
 */
export function SuggestionBox({ suggestion, onUse, children }: { suggestion: ChatSuggestion | null; onUse: () => void; children: ReactNode }) {
  return <div className={`chat-input-box${suggestion ? ' suggested' : ''}`}>{children}{suggestion && <SuggestedReply suggestion={suggestion} onUse={onUse} />}</div>;
}
function SuggestedReply({ suggestion, onUse }: { suggestion: ChatSuggestion; onUse: () => void }) {
  const source = suggestion.by ? `Suggested by ${suggestion.by.model} (${suggestion.by.tokens.toLocaleString('en-US')} tokens, counted in this chat's usage).` : 'Suggested by the agent.';
  return <div className="chat-suggestion"><span className="chat-suggestion-text" aria-hidden="true">{suggestion.text}</span>
    <button type="button" title={`${suggestion.text}\n\n${source} Press Tab or click here to put it in the message box.`} aria-label={`Suggested message: ${suggestion.text}. Put it in the message box.`} onClick={onUse}><span className="with-keys">Tab</span><span className="with-touch">Use</span></button>
  </div>;
}
/**
 * A message written during the reply of an agent that answers one message at a time (chatWaiting), shown above the box
 * with what takes it back. Shared by the desktop's chat and RemoteChat (a phone, another computer's tab).
 */
export function WaitingMessage({ agent, waiting, onTakeBack }: { agent: string; waiting: { text: string; images: ChatImage[] }; onTakeBack: () => void }) {
  const { body: words, files } = splitFiles(waiting.text);
  return <p className="chat-notice" role="status">{`Waiting to send once ${agent} has replied: ${words.slice(0, 80)}${words.length > 80 ? '…' : ''}${files.length ? ` (${files.map(fileName).join(', ')})` : ''}${waiting.images.length ? ` (${waiting.images.length === 1 ? '1 image' : `${waiting.images.length} images`})` : ''} `}<button type="button" className="quiet-button small" onClick={onTakeBack}>Take back</button></p>;
}
/** Send again (retryMessage, retryRemote): the message a reply that failed answered, sent once more. */
export function SendAgain({ retry, onSend }: { retry: { text: string; images: ChatImage[] }; onSend: () => void }) {
  return <div className="chat-retry"><button type="button" className="quiet-button small" title={`Send your last message again: ${splitFiles(retry.text).body.slice(0, 120)}${retry.images.length ? ` (${retry.images.length === 1 ? 'with its image' : `with its ${retry.images.length} images`})` : ''}`} onClick={onSend}><RotateCcw size={13} aria-hidden="true" />Send again</button></div>;
}
/** Whether Tab in the message box should take the suggestion: the box is empty and one is shown. */
/**
 * Ctrl+Enter (Cmd+Enter) approves a plan only from an empty box with no images attached, while the Round Table's own
 * thread shows the plan waiting (`planReview`): a message or an image in the box, or another seat's conversation in view,
 * is not an approval.
 */
export const approvesPlan = (event: { key: string; ctrlKey: boolean; metaKey: boolean }, text: string, images: number, planReview: boolean) => planReview && event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !text.trim() && images === 0;
export const takesSuggestion = (event: { key: string; shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean }, empty: boolean, shown: boolean) => shown && empty && event.key === 'Tab' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;

export function useHint(field: RefObject<HTMLTextAreaElement>, hints: string[]) {
  const key = hints.join('\n'); const [shown, setShown] = useState(0);
  useLayoutEffect(() => {
    const area = field.current; setShown(0); if (!area || hints.length < 2 || typeof ResizeObserver === 'undefined') return;
    const context = document.createElement('canvas').getContext('2d'); if (!context) return; let live = true;
    const measure = () => {
      if (!live) return; const style = getComputedStyle(area); const room = area.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      // Hidden (a tab not shown): nothing to measure yet.
      if (room <= 0) return;
      context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const fits = hints.findIndex((hint) => context.measureText(hint).width <= room); setShown(fits < 0 ? hints.length - 1 : fits);
    };
    measure(); const observer = new ResizeObserver(measure); observer.observe(area);
    // The interface font may arrive after the first measure.
    void document.fonts?.ready.then(measure);
    return () => { live = false; observer.disconnect(); };
  }, [key]);
  return hints[Math.min(shown, hints.length - 1)];
}

/** A seat's avatar glyph: the person, or the engine's mark as on its tile (a planner is a Claude model). */
const SEAT_ICON = { you: User, claude: Asterisk, planner: Asterisk, codex: TerminalSquare, gemini: Sparkle, custom: Bot } as const;
function SeatAvatar({ seat, shade }: { seat: keyof typeof SEAT_ICON; shade?: boolean }) { const Icon = SEAT_ICON[seat]; return <i className={`seat-hex seat-${seat}${shade ? ' shade' : ''}`} aria-hidden="true"><Icon /></i>; }
/** A table reply's last words, with its closing step word as a chip (protocolMarker). */
function MarkedText({ text }: { text: string }) {
  const { text: shown, marker } = protocolMarker(text);
  return <>{shown && <Markdown text={shown} />}{marker && <p className="chat-marker"><span>{marker}</span></p>}</>;
}

/** The files of a message by name, the whole path in the tooltip; `onRemove` in a message box. */
export function FileChips({ files, onRemove }: { files: readonly string[]; onRemove?: (path: string) => void }) {
  return files.length ? <ul className="chat-files" aria-label="Attached files">{files.map((path) => <li key={path} title={path}><FileText size={14} aria-hidden="true" /><span>{fileName(path)}</span>{onRemove && <button type="button" aria-label={`Remove ${fileName(path)}`} onClick={() => onRemove(path)}><X size={12} /></button>}</li>)}</ul> : null;
}
/** The person's words, and the files that went with them by name. */
function SaidText({ text }: { text: string }) { const { body, files } = splitFiles(text); return <>{body && <p className="chat-user-text">{body}</p>}<FileChips files={files} /></>; }

/** One message, approval or notice in a thread; `author` labels it in a Round Table. */
/** At a Round Table: `role` labels an agent's messages (driver or reviewer), and the person's messages say You. */
export const Item = memo(function Item({ item, results, agents, agent, engine, author, answer, view, role, shade, decided, carded, quiet }: ItemProps) {
  // In a chat of its own nothing names who wrote a message (only its side of the thread says it): a screen reader is told (1.72 audit).
  if (item.kind === 'user') return <div className={`chat-message user ${author ? 'table-you' : ''}`} data-chat-item={item.id}>
    {author ? <p className="chat-author"><SeatAvatar seat="you" />You</p> : <span className="tr-sr-only">You said:</span>}
    {item.images.length > 0 && <div className="chat-images">{item.images.map((url, index) => <button key={index} className="chat-image" aria-label={`Enlarge image ${index + 1}`} onClick={() => view(url)}><img src={url} alt="" /></button>)}</div>}
    <SaidText text={item.text} />
  </div>;
  if (item.kind === 'assistant') {
  // At a table the reply's closing step word (PLAN READY, NO FINDINGS …) is a chip, not a line of capitals (protocol-marker.ts).
  const marked = author && !item.streaming ? item.blocks.map((block) => block.type).lastIndexOf('text') : -1;
  const verdicts = decided ? new Map(decided.split('\n').map((line) => { const [id, answer, request] = line.split('\t'); return [id, { answer: answer as 'allowed' | 'denied', request: request || undefined }] as const; })) : null;
  const cards = new Set(carded ? carded.split('\n') : []);
  // A question with its card in the thread is said there; a message with nothing else to draw is no bubble at all.
  const drawn = item.blocks.some((block) => block.type === 'text' ? Boolean(block.text.trim()) : block.type === 'thinking' || (block.type === 'tool' && !(askedQuestions(block.name, block.input) && cards.has(block.id))));
  if (!drawn && !item.streaming) return null;
  return <div className={`chat-message assistant ${author ? `table-${author}${shade ? ' shade' : ''}` : ''}`}>
    {author ? <p className="chat-author"><SeatAvatar seat={author} shade={shade} />{agent}{role ? ` · ${roleLabel(role)}` : ''}</p> : <span className="tr-sr-only">{agent} said:</span>}
    {item.blocks.map((block, index) => block.type === 'text' ? (index === marked ? <MarkedText key={index} text={block.text} /> : <Markdown key={index} text={block.text} />)
      : block.type === 'thinking' ? <details key={index} className="chat-thinking"><summary>Thinking</summary><p>{block.text}</p></details>
        // Only tool calls are drawn as cards: a kind of block this version does not know (a newer linked computer's) is left out.
        // An Agent call's subagent, when its steps came, under its card.
        : block.type === 'tool' ? (askedQuestions(block.name, block.input) ? (cards.has(block.id) ? null /* the question card says it, with its answers */ : <QuestionRecord key={block.id ?? index} block={block} result={results[block.id]} />) : <Fragment key={block.id ?? index}><ToolCard block={block} result={results[block.id]} decided={verdicts?.get(block.id)?.answer} request={verdicts?.get(block.id)?.request} />{agents?.[block.id] && <SubagentSteps activity={agents[block.id]} />}</Fragment>) : null)}
    {/* The text still coming is hidden from screen readers: in the thread's live region it was read again at every chunk.
        They hear "Writing a reply" once, and the reply when it is whole (a block of its own then). */}
    {item.streaming && <><div className="chat-streaming" aria-hidden="true"><Markdown text={item.streaming} /></div><span className="tr-sr-only">Writing a reply…</span></>}
  </div>; }
  // Resolved at the click, so the handler (steady, see useSteady) uses the run current then, not at this draw.
  if (item.kind === 'permission') return <Permission item={item} agent={agent} engine={engine} quiet={quiet} answer={(allow, allowEdits, answers) => answer(item.id)(allow, allowEdits, answers)} />;
  return <p className={`chat-notice ${item.error ? 'error' : ''}`}>{author ? `${agent}: ` : ''}{item.text}</p>;
}, sameItem);

/** How a Round Table's hidden partner is doing, in a few words for the table bar (it has no tile of its own). */
export function seatState(partner: Pick<Session, 'status' | 'error'> & { attention?: Session['attention'] }, busy: boolean) {
  if (partner.status === 'running') return partner.attention ? 'needs approval' : busy ? 'working' : 'running';
  if (partner.status === 'starting') return 'starting';
  return partner.status === 'error' || partner.error ? 'stopped with an error' : 'stopped';
}

/** The controls of a Round Table: who sits there and who drives, how many rounds, where it is, Seats, stop and close. */
export type TableAction = { action: 'table-waiting'; send: boolean } | { action: 'table-driver'; driver: SeatEngine; seat?: string } | { action: 'table-rounds'; rounds: number } | { action: 'table-stop' } | { action: 'table-close' };
const short = (value: number) => value >= 1e6 ? `${(value / 1e6).toFixed(1)}M` : value >= 1e3 ? `${Math.round(value / 1e3)}k` : String(value);
/** A seat as the bar shows it: `state` (seatState) for a seat that has no tile, and its new tokens today, when the caller has them (the desktop does). */
/** `tokens`: null when the seat's usage is not measured (a Gemini CLI seat before its first request is read), shown as "—". */
export interface BarSeat extends SeatView { state?: string; tokens?: number | null }
const counts = (seat: BarSeat) => seat.tokens === null || seat.tokens === undefined ? '—' : short(seat.tokens);
/**
 * `seats`: who sits there, with how each is doing and its tokens (the desktop); without them the bar reads the table (a
 * phone, a linked computer). `onShow` (the desktop, where hidden seats have no tile) switches the thread to a seat's own
 * conversation, `showing` is that seat's id; `onSeats` opens the seat editor (not on a phone or linked computer).
 */
export function TableBar({ leadEngine, table, busy, onRequest, seats: given, showing = null, onShow, onSeats }: { leadEngine: SeatEngine; table: RoundTableState; busy: boolean; onRequest: (request: TableAction) => void; seats?: BarSeat[]; showing?: string | null; onShow?: (seat: string | null) => void; onSeats?: () => void }) {
  const seats: BarSeat[] = given ?? seatViews(table, leadEngine); const many = seats.length > 2;
  const driver = seats.find((seat) => seat.driver) ?? seats[0]; const others = seats.filter((seat) => seat !== driver); const hidden = seats.filter((seat) => !seat.lead);
  const run = onRequest; const images = waitingImageCount(table); const counted = seats.filter((seat) => seat.tokens !== undefined);
  // While the lead writes a reply nobody asked it for (a background task of its own reporting back) the table is idle,
  // but "Your turn" beside "… is working" read as two answers to one question: the bar says who is writing. A message
  // can still be sent; it waits as any message sent to a busy table does.
  // The one writing is a hidden seat when its state says so (the lead has no state of its own here), else the lead.
  /** Who works after the discussion: everyone (each its part, then the lead combines them), or the driver alone. */
  const everyone = table.work === 'everyone'; const acting = table.stage === 'parts' ? { who: 'Everyone', what: 'doing their part' } : { who: driver.name, what: table.stage === 'combining' ? 'combining the work' : 'making the changes' };
  const writing = seats.find((seat) => seat.state === 'working') ?? seats.find((seat) => seat.lead) ?? driver;
  const status = table.phase === 'idle' && busy ? `${writing.name} is working` : table.phase === 'discussing' ? `Round ${table.round} of ${table.rounds}` : table.phase === 'acting' ? `${acting.who} ${acting.what}` : table.phase === 'idle' && table.agreed ? (many ? 'They all agree. Your turn' : 'They agree. Your turn') : PHASE(many)[table.phase];
  // In a narrow tile the token counts, then who drives, leave the bar (chat.css): there they are this tooltip, and still read out.
  // Narrower still, Rounds, Stop and Show keep only their field or icon, and then the title leaves: their words stay their names,
  // and each has a tooltip, as every control that shows only an icon has.
  // "Edits files", as the select and each message's label say it (before 1.72 the bar said drives and the label Driver).
  // While the driver works the others have no turn: "review" read as if they were at work too.
  const roles = everyone ? `Everyone does their part · ${driver.name} combines the work` : `${driver.name} edits files · ${joinNames(others.map((seat) => seat.name))} ${table.phase === 'acting' ? `${others.length === 1 ? 'waits' : 'wait'} for your next message` : others.length === 1 ? 'reviews' : 'review'}`;
  const about = counted.length ? `${roles}. New tokens today: ${counted.map((seat) => `${seat.name} ${counts(seat)}`).join(' · ')}${counted.some((seat) => seat.tokens === null) ? ' (—: not measured yet)' : ''}` : roles;
  const swap = others[0]; const stopAll = many ? 'all' : 'both';
  // Grouped, so a narrow tile wraps whole groups, never one control alone: who sits there and where the table is (the
  // status leads, in the strong colour: it is the bar's news); a seat that needs attention; who edits and Rounds; Stop, Show
  // and Close. The token counts are the first group's tooltip and are read out, not drawn (1.72: the bar held 13 items).
  // A seat that is simply running is not listed: only a state that asks something of the person.
  const notable = hidden.filter((seat) => seat.state && seat.state !== 'running');
  const statusWords = table.phase === 'acting' ? <><span className="table-acting-who">{acting.who} </span><span className="table-acting-what">{acting.what}</span></> : status;
  return <BarFold className="table-bar" toggle="Round Table controls" summary={<span className="chain-summary" aria-live="polite" title={about}>{status}</span>}>
    <span className="table-group table-lead" title={about}>
      <SeatDots seats={seats} />
      <strong>Round Table</strong>
      <span className="table-status" aria-live="polite">{statusWords}</span>
      <span className="table-roles">{roles}</span>
      {counted.length > 0 && <span className="table-tokens tnum">New tokens today: {counted.map((seat, index) => <Fragment key={seat.id || index}>{index > 0 && ' · '}{seat.name} {counts(seat)}</Fragment>)}</span>}
      <HelpTip label="About a discussion Round Table" text={`Each message goes to every seat; then they answer each other for up to the chosen rounds. ${everyone ? `Then everyone does the part they agreed on at the same time, each in its own copy of the project, and ${driver.name} combines the work in the project folder.` : `Then only ${driver.name} works and edits files; the others stay read-only and wait for your next message.${onSeats ? ' To have all of them work, choose “Everyone does their part” under Seats.' : ''}`}`} /></span>
    {notable.length > 0 && <span className="table-group">
      {notable.map((seat) => <span key={seat.id} className={`table-partner ${seat.state === 'needs approval' ? 'waiting' : ''}`} title={`${seat.name} runs in the background in this channel`}><b className={seatTone('seat-text', seat)}>{seat.name}</b> {seat.state}</span>)}</span>}
    <span className="table-group">
      {!many && !everyone && swap && <button className="quiet-button small" title={`Let ${swap.name} edit files and make ${driver.name} the reviewer`} onClick={() => run({ action: 'table-driver', driver: swap.engine, ...(table.seats && swap.id ? { seat: swap.id } : {}) })}><ArrowLeftRight size={13} /><span className="table-swap">Swap</span></button>}
      {many && !everyone && <label className="table-rounds" title="The agent that edits files; the others review and stay read-only"><span className="table-label">Edits files</span><select aria-label="Agent that edits files" value={driver.id} onChange={(event) => { const next = seats.find((seat) => seat.id === event.target.value); if (next) run({ action: 'table-driver', driver: next.engine, seat: next.id }); }}>{seats.map((seat) => <option key={seat.id} value={seat.id}>{seat.name}</option>)}</select></label>}
      <label className="table-rounds" title={`Rounds: how many times each agent replies to the ${many ? 'others' : 'other'}`}><span className="table-label">Rounds</span><select value={table.rounds} onChange={(event) => run({ action: 'table-rounds', rounds: Number(event.target.value) })}>{[...(everyone ? [] : [0]), 1, 2, 3, 4, 5].map((count) => <option key={count} value={count}>{count}</option>)}</select></label>
      {onSeats && <button className="quiet-button small table-seats-button" disabled={busy} title={busy ? 'Seats can be changed when the Round Table is not working' : 'Add or remove agents, and change their names, instructions and models'} onClick={onSeats}><Settings2 size={13} /><span className="table-label">Seats</span></button>}</span>
    <span className="table-group table-end">
      {busy && <button className="button danger small chain-act" title={`Stop ${stopAll} agents and the discussion (Esc in the empty message box)`} onClick={() => run({ action: 'table-stop' })}><Square size={12} /><span className="table-label">Stop {stopAll}</span></button>}
      {onShow && hidden.length > 0 && <SeatShow lead={seats.find((seat) => seat.lead)?.name ?? driver.name} seats={hidden} showing={showing} onShow={onShow} />}
      <CloseTable className="chain-act" others={hidden.map((seat) => seat.name)} onClose={() => run({ action: 'table-close' })} /></span>
    {(table.waiting !== undefined) && <span className="table-waiting" role="status">{table.waitingKept ? 'Kept from before Trace restarted: ' : 'Waiting to go: '}<q>{table.waiting.length > 80 ? table.waiting.slice(0, 80) + '…' : table.waiting}</q>{images ? ` + ${images} ${images === 1 ? 'image' : 'images'}` : ''}{table.waitingImagesDropped ? ` (its ${table.waitingImagesDropped} ${table.waitingImagesDropped === 1 ? 'image is' : 'images are'} too large to keep through a restart)` : ''}{table.waitingKept && <><button className="quiet-button small" onClick={() => run({ action: 'table-waiting', send: true })}>Send now</button><button className="quiet-button small" onClick={() => run({ action: 'table-waiting', send: false })}>Drop it</button></>}</span>}
    {table.findings && table.findings.length > 0 && <FindingsList findings={table.findings} />}
  </BarFold>;
}

/** A seat's colour class: its engine's (or the planner's), and the lighter shade for a second seat of that colour. */
export const seatTone = (prefix: string, seat: { colour: SeatColour; shade?: boolean }) => `${prefix}-${seat.colour}${seat.shade ? ' shade' : ''}`;
/** Who sits at the table: overlapping marks, the person first; each names its seat on hover (the bar's words say the rest). */
export function SeatDots({ seats }: { seats: { name: string; colour: SeatColour; shade?: boolean }[] }) {
  return <span className="table-seats" aria-hidden="true"><i className="seat-you" title="You" />{seats.map((seat, index) => <i key={index} className={seatTone('seat', seat)} title={seat.name} />)}</span>;
}
/**
 * Show: every seat by name. The lead is "<name> (this channel)", and choosing it shows the Round Table thread, which is its
 * conversation with every other seat's replies in it; another seat shows its own conversation, with what Trace passed to it.
 * Before 1.72 the lead was the unnamed "Round Table thread", so a hierarchy's Builder seemed to be missing.
 */
export function SeatShow({ lead, seats, showing, onShow }: { lead: string; seats: readonly { id: string; name: string }[]; showing: string | null; onShow: (seat: string | null) => void }) {
  return <label className="table-rounds" title={`Whose conversation to show: ${lead} (this channel) shows the whole Round Table thread; another seat shows its own, with what Trace passed to it`}><span className="table-label">Show</span>
    <select aria-label="Show an agent's own conversation" value={showing ?? ''} onChange={(event) => onShow(event.target.value || null)}><option value="">{lead} (this channel)</option>{seats.map((seat) => <option key={seat.id} value={seat.id}>{seat.name}</option>)}</select></label>;
}
/** What Close does, as its tooltip and (with a question mark) its question say it. */
export const closeWords = (others: readonly string[]) => `Close the Round Table and stop ${others.length ? joinNames(others) : 'its other agents'}`;
/** Close: it stops every other seat, so it asks first, in place (ConfirmStep); Keep has the focus. */
export function CloseTable({ others, onClose, className = '' }: { others: readonly string[]; onClose: () => void; className?: string }) {
  const [asking, setAsking] = useState(false); const button = useRef<HTMLButtonElement>(null); const back = useRef(false);
  const stops = closeWords(others);
  // Keep (or Escape) puts the question away and the focus back on Close: it went to the page with Keep (1.72 audit).
  useLayoutEffect(() => { if (!asking && back.current) { back.current = false; refocus(document, button.current); } }, [asking]);
  return asking ? <span className={`table-close-ask ${className}`}><ConfirmStep question={`${stops}?`} action="Close table" onCancel={() => { back.current = true; setAsking(false); }} onConfirm={() => { setAsking(false); onClose(); }} /></span>
    : <button ref={button} className={`quiet-button small ${className}`} aria-label="Close the Round Table" title={stops} onClick={() => setAsking(true)}><X size={13} /></button>;
}
/**
 * Full access asks once more, above the message box. It is announced as an alert dialog, so the focus goes into it (Cancel,
 * the safe answer) and Escape cancels; before, the focus stayed behind and Escape did nothing (1.72 audit).
 */
export function FullAccessConfirm({ text, onConfirm, onCancel }: { text: ReactNode; onConfirm: () => void; onCancel: () => void }) {
  return <div className="ui-banner warning chat-confirm" role="alertdialog" aria-label="Turn on Full access?" onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onCancel(); } }}><TriangleAlert aria-hidden="true" /><div><p><strong>Turn on Full access?</strong> {text}</p>
    <div className="ui-actions"><button className="button danger solid small" onClick={onConfirm}>Turn on Full access</button><button className="button secondary small" autoFocus onClick={onCancel}>Cancel</button></div></div></div>;
}

const STATUS_LABEL: Record<Finding['status'], string> = { open: 'Open', fixed: 'Fixed, not checked', declined: 'Declined, not checked', verified: 'Verified' };
/** The review record: each finding, its evidence, the driver's answer and the reviewer's check, and the files it was reviewed and answered on. */
function FindingsList({ findings }: { findings: Finding[] }) {
  const open = findings.filter((finding) => finding.status === 'open').length; const unchecked = findings.filter((finding) => finding.status === 'fixed' || finding.status === 'declined').length;
  return <details className="table-findings"><summary>Findings · {open} open{unchecked ? ` · ${unchecked} to check` : ''} · {findings.length - open - unchecked} verified</summary>
    <ol>{findings.map((finding) => <li key={finding.id} className={`finding-${finding.status}`}><strong>{finding.id} · {finding.severity}</strong> {finding.text}{finding.evidence && <> <code>{finding.evidence}</code></>}
      <small>{STATUS_LABEL[finding.status]}{finding.response ? ` · Driver: ${finding.response}` : ''}{finding.check ? ` · Reviewer: ${finding.check}` : ''}{finding.reviewedAt ? ` · Reviewed on files ${finding.reviewedAt}${finding.filesChanged ? ' (files changed while it was reviewed)' : ''}` : ''}{finding.changedAt ? `, answered on ${finding.changedAt}` : ''}</small></li>)}</ol>
  </details>;
}


/** A Claude model as people call it: claude-fable-5-2 is Fable 5.2; anything else is shown as given, or as Claude. */
export function modelName(model: string) {
  const known = /^claude-(fable|opus|sonnet|haiku)-(\d+)-(\d+)/.exec(model.trim());
  return known ? `${known[1][0].toUpperCase()}${known[1].slice(1)} ${known[2]}.${known[3]}` : model.trim() || 'Claude';
}
const CHAIN_STEPS: { step: string; label: string; of: string[] }[] = [
  { step: 'plan', label: 'Plan', of: ['planning'] }, { step: 'challenge', label: 'Challenge', of: ['challenging', 'plan-responding'] }, { step: 'approve', label: 'Approve', of: ['plan-review'] }, { step: 'build', label: 'Build', of: ['implementing'] },
  { step: 'review', label: 'Review', of: ['reviewing'] }, { step: 'fix', label: 'Fix', of: ['fixing'] }, { step: 'final', label: 'Final review', of: ['final', 'final-fixing'] },
];
const ANSWER_LABEL = { accepted: 'Accepted', rejected: 'Rejected' } as const;
/** The challenges to the plan (Codex's, at the built-in table), each with the planner's answer: open while the plan waits for the person. */
function ChallengeList({ challenges, plannerName, label, open }: { challenges: PlanChallenge[]; plannerName: string; /** Whose challenges, when one seat challenges; null for several. */ label: string | null; open: boolean }) {
  return <details className="chain-challenges" open={open}><summary>{label ? `${label}'s challenges` : 'Challenges to the plan'} · {challenges.length}{challenges.some((item) => item.answer === 'accepted') ? ` · ${challenges.filter((item) => item.answer === 'accepted').length} accepted` : ''}</summary>
    <ol>{challenges.map((challenge) => <li key={challenge.id} className={challenge.answer ?? 'unanswered'}><strong>{challenge.id} · {challenge.severity}</strong> {challenge.text}
      <small>{challenge.answer ? `${plannerName}: ${ANSWER_LABEL[challenge.answer]}${challenge.reason ? `, ${challenge.reason}` : ''}` : `${plannerName} did not answer it`}</small></li>)}</ol>
  </details>;
}
/**
 * The bar of a hierarchy Round Table: where the task is among the steps this table has (plan, challenge, approve, build,
 * review, fix, final review; a table without challengers, reviewers or a final reviewer leaves those out) and, in a step
 * several seats take in turn, whose turn it is; the plan approval with the challenges and the planner's answers; Stop,
 * Continue and Continue without the challenge; the review rounds and Seats; findings and a kept message.
 */
/**
 * Where a message waiting at a hierarchy table (one not kept from before a restart) will go, as review-chain.ts sends it:
 * with the next step, or to the planner once the final review is reached.
 */
export function waitingLabel(table: RoundTableState, planner = 'the planner'): string {
  const chain = table.chain; const step = chain?.step ?? 'idle'; const finalRound = chain?.finalRound ?? 0;
  if (step === 'needs-you') return `Waiting (Send now sends it to ${planner}): `;
  if (step === 'stopped') return late({ finalRound }, chain?.stoppedAt) ? `Goes to ${planner} when you continue: ` : 'Goes with the step when you continue: ';
  if (step === 'final') return `Goes to ${planner} after the final review, or starts the next task if it approves: `;
  if (late({ finalRound }, step)) return `Goes to ${planner} as a follow-up: `;
  if (step === 'reviewing' || step === 'fixing') return `Goes with the next step, or to ${planner} if the final review is next: `;
  return 'Goes with the next step: ';
}
export function ChainBar({ table, busy, plannerName, builderName, onRequest, detached, seats, onSeats, show }: { table: RoundTableState; busy: boolean; plannerName: string; builderName: string; /** Each seat: who, what it does, what it is doing now, and its tokens today. */ seats?: ChainSeat[];
  /** The desktop: the seats whose own conversation the thread can show instead (as a discussion table's bar offers; from 1.31.2), and which it shows. */
  show?: { seats: { id: string; name: string }[]; showing: string | null; onShow: (seat: string | null) => void }; onRequest: (request: ChainAction) => void; /** Opens the seat editor (the desktop; not a phone or linked computer). */ onSeats?: () => void; /** The table is saved but not open (its builder stopped, or running without it): why, and Reopen when its seats can be started again. Its step buttons are left out, as no table is there to take them. */ detached?: { note: string; onReopen?: () => void } }) {
  const chain = table.chain; const step = chain?.step ?? 'idle'; const at = step === 'stopped' ? chain?.stoppedAt : step;
  // A table from before 1.26 has no seats: it is the fixed planner, builder and Codex reviewer, with every step.
  const full = !table.seats?.length; const views = seatViews(table, 'claude', { builder: builderName, planner: plannerName });
  const of = (duty: SeatDuty) => views.filter((view) => view.duties.includes(duty));
  const challengers = of('challenge'); const reviewers = of('review'); const finals = of('final');
  const plannerLabel = full ? plannerName : of('plan')[0]?.name ?? plannerName; const builderLabel = full ? builderName : of('build')[0]?.name ?? builderName;
  /** Whose turn a step is: the seat whose turn the host named, else every seat that takes it (they go one after another). */
  const turn = (list: SeatView[], fallback: string) => full ? fallback : list.find((view) => view.id === chain?.turnSeat)?.name ?? (list.length ? joinNames(list.map((view) => view.name)) : fallback);
  const challenger = turn(challengers, 'Codex'); const reviewer = turn(reviewers, 'Codex');
  const challengerLabel = full ? 'Codex' : challengers.length === 1 ? challengers[0].name : null; const finalName = full ? plannerName : finals[0]?.name;
  const steps = CHAIN_STEPS.filter((item) => full || (item.step === 'challenge' ? challengers.length > 0 : item.step === 'review' ? reviewers.length > 0 : item.step === 'fix' ? reviewers.length > 0 || at === 'fixing' : item.step === 'final' ? finals.length > 0 : true));
  const current = steps.findIndex((item) => at && item.of.includes(at));
  const challengeStopped = step === 'stopped' && chain?.stoppedAt === 'challenging';
  // A label, not instructions: at plan review, Approve plan sits beside it and the message box says to write what to change.
  const status = step === 'challenging' ? `${challenger} challenging the plan…` : step === 'plan-responding' ? `${plannerLabel} answering ${challengerLabel ? `${challengerLabel}'s` : 'the'} challenges…` : step === 'plan-review' && chain?.challenged && !chain.challenges?.length && !chain.note ? `${plannerLabel}'s plan is ready (${challengerLabel ?? 'the challengers'} raised no challenges)` : step === 'idle' ? 'Give it a task' : step === 'plan-review' ? `${plannerLabel}'s plan is ready${chain?.note ? ` (${chain.note})` : ''}` : step === 'done' ? (finalName ? `Approved by ${finalName}` : chain?.note || 'Done: the review rounds are over') : step === 'needs-you' ? (chain?.note || 'Needs you') : step === 'stopped' ? (table.stopping ? 'Stopping…' : `Stopped${chain?.note ? `: ${chain.note}` : ''}`) : step === 'reviewing' ? `${reviewer} reviewing (round ${chain?.reviewRound} of ${table.rounds})` : step === 'fixing' && chain?.verdict === 'changes' ? `${builderLabel} fixing what the final review found` : step === 'final-fixing' ? `${builderLabel} making the final review's changes` : step === 'planning' ? `${plannerLabel} writing the plan…` : step === 'implementing' ? `${builderLabel} building…` : step === 'fixing' ? `${builderLabel} fixing the review's findings…` : step === 'final' ? `${finalName ?? plannerLabel} giving the final review…` : `${steps[current]?.label ?? ''}…`;
  /** In a step several seats take in turn, the seat whose turn it is, beside the step's name. */
  const turnAt = (item: (typeof CHAIN_STEPS)[number]) => { const list = item.step === 'challenge' ? challengers : item.step === 'review' ? reviewers : []; return !full && list.length > 1 ? list.find((view) => view.id === chain?.turnSeat)?.name : undefined; };
  // Folded (BarFold): what is running, then who sits at each level (planner first, then the builder, then the rest), on one line beside the step's buttons and Close (chain-act).
  const sitting = [...views.filter((view) => view.duties.includes('plan')), ...views.filter((view) => view.duties.includes('build')), ...views.filter((view) => !view.duties.includes('plan') && !view.duties.includes('build'))];
  // The plan's challenges are named here too: folded, their list is behind the disclosure, and before 1.31.1 nothing
  // beside Approve plan said there were any.
  const challengeCount = step === 'plan-review' ? chain?.challenges?.length ?? 0 : 0; const challengeNote = challengeCount ? ` · ${challengeCount} ${challengeCount === 1 ? 'challenge' : 'challenges'}` : '';
  // And the findings still open, whose list is behind the disclosure too (1.31.2).
  const openFindings = table.findings?.filter((finding) => finding.status === 'open').length ?? 0; const findingNote = openFindings ? ` · ${openFindings} ${openFindings === 1 ? 'finding' : 'findings'} open` : '';
  const summary = <span className="chain-summary" aria-live="polite" title={`${detached ? detached.note : status}${challengeNote}${findingNote} · ${full ? `planner ${plannerName}, builder ${builderName}, reviewer Codex` : sitting.map((view) => view.role ? `${view.name} (${view.role.toLowerCase()})` : view.name).join(', ')}`}>{detached ? detached.note : status}{challengeNote && <b className="chain-fold-challenges">{challengeNote}</b>}{findingNote && <b className="chain-fold-findings">{findingNote}</b>}{sitting.map((view, index) => <Fragment key={view.id || index}><span aria-hidden="true">{index === 0 ? ' · ' : ' › '}</span><b className={seatTone('seat-text', view)}>{view.name}</b></Fragment>)}</span>;
  return <BarFold className="table-bar chain-bar" toggle="Round Table steps and controls" summary={summary}>
    <SeatDots seats={sitting} />
    <strong>Round Table · hierarchy</strong>
    <ol className="chain-steps" aria-label="Steps">{steps.map((item, index) => { const turnName = index === current ? turnAt(item) : undefined; return <li key={item.step} className={index === current ? 'current' : index < current || step === 'done' ? 'past' : ''} aria-current={index === current ? 'step' : undefined}>{turnName ? `${item.label} · ${turnName}` : item.label}</li>; })}</ol>
    <span className="table-status" aria-live="polite">{detached ? detached.note : status}</span>
    {detached?.onReopen && <button className="button primary small chain-act" onClick={detached.onReopen}>Reopen</button>}
    {!detached && step === 'plan-review' && <button className="button primary small chain-act" title="Approve the plan, and the builder starts (Ctrl+Enter in the empty message box)" onClick={() => onRequest({ action: 'table-plan', approve: true, note: '' })}>Approve plan</button>}
    {!detached && step === 'stopped' && chain?.stoppedAt && !table.stopping && <button className="quiet-button small chain-act" onClick={() => onRequest({ action: 'table-continue' })}>Continue</button>}
    {!detached && challengeStopped && !table.stopping && <button className="quiet-button small chain-act" title={`Show the plan to you without ${challengerLabel ? `${challengerLabel}'s challenge` : 'the challenges'}`} onClick={() => onRequest({ action: 'table-continue', skipChallenge: true })}>Continue without the challenge</button>}
    {/* The final review still asks for changes after its rounds (1.43.0): one more fix, review and final review. */}
    {!detached && step === 'needs-you' && chain?.verdict === 'changes' && chain.finalRound < MAX_FINAL_ROUNDS && !busy && <button className="quiet-button small chain-act" title={`The builder makes the changes the final review asks for, the reviewers check them, then the final review again (round ${chain.finalRound + 1} of at most ${MAX_FINAL_ROUNDS})`} onClick={() => onRequest({ action: 'table-review-again' })}>Review again</button>}
    {busy && <button className="button danger small chain-act" title="Stop the step that is running (Esc in the empty message box)" onClick={() => onRequest({ action: 'table-stop' })}><Square size={12} /><span className="table-label">Stop</span></button>}
    {/* Its settings and views as one group, so a narrow bar wraps them together and Close keeps to the right edge. */}
    <span className="table-group chain-tools">
  {!full && reviewers.length > 0 && !detached && <label className="table-rounds" title="Review rounds: how many times the reviewers review and the builder fixes, before the final review"><span className="table-label">Review rounds</span><select aria-label="Review rounds" disabled={busy} value={table.rounds} onChange={(event) => onRequest({ action: 'table-rounds', rounds: Number(event.target.value) })}>{[1, 2, 3, 4, 5].map((count) => <option key={count} value={count}>{count}</option>)}</select></label>}
  {onSeats && <button className="quiet-button small table-seats-button" disabled={busy} title={busy ? 'Seats can be changed when the Round Table is not working' : 'Add or remove agents, and change their names, duties, instructions and models'} onClick={onSeats}><Settings2 size={13} /><span className="table-label">Seats</span></button>}
  {show && show.seats.length > 0 && <SeatShow lead={builderLabel} seats={show.seats} showing={show.showing} onShow={show.onShow} />}
  <HelpTip label="About a hierarchy Round Table" text="The planner writes a plan and you approve it; the builder makes the changes, the reviewers check them, then a final review. The steps above light up as the work goes." /></span>
    <CloseTable className="chain-act chain-close" others={full ? ['its planner and reviewer'] : sitting.filter((view) => !view.duties.includes('build')).map((view) => view.name)} onClose={() => onRequest({ action: 'table-close' })} />
    {chain?.challenges && chain.challenges.length > 0 && <ChallengeList challenges={chain.challenges} plannerName={plannerLabel} label={challengerLabel} open={step === 'plan-review'} />}
    {table.waiting !== undefined && <span className="table-waiting" role="status">{table.waitingKept ? 'Kept from before Trace restarted: ' : waitingLabel(table, full ? undefined : plannerLabel)}<q>{table.waiting.length > 80 ? table.waiting.slice(0, 80) + '…' : table.waiting}</q>{table.waitingKept && <><button className="quiet-button small" onClick={() => onRequest({ action: 'table-waiting', send: true })}>Send now</button><button className="quiet-button small" onClick={() => onRequest({ action: 'table-waiting', send: false })}>Drop it</button></>}{chain?.held && <> ({chain.held})</>}{!table.waitingKept && step === 'needs-you' && <button className="quiet-button small" onClick={() => onRequest({ action: 'table-waiting', send: true })}>Send now</button>}{!table.waitingKept && (step === 'needs-you' || (step === 'stopped' && !table.stopping)) && <button className="quiet-button small" onClick={() => onRequest({ action: 'table-waiting', send: false })}>Drop it</button>}</span>}
    {chain?.nextTasks?.length ? <div className="table-waiting" role="status">{chain.nextTasks.length === 1 ? 'From Tasks, starts once this task is approved:' : `${chain.nextTasks.length} tasks from Tasks, starting one by one as each task before is approved:`}
      <ol className="chain-next-tasks">{chain.nextTasks.map((task, index) => { const shown = task.replace(SIGNAL_INSTRUCTION, '').trim(); return <li key={`${index}:${task.slice(0, 40)}`}><q>{shown.length > 80 ? shown.slice(0, 80) + '…' : shown}</q>{!detached && <button className="quiet-button small" aria-label={`Drop it: ${shown.slice(0, 60)}`} onClick={() => onRequest({ action: 'table-next-drop', index, head: task.slice(0, 200) })}>Drop it</button>}</li>; })}</ol></div> : null}
    {/* A seat's tokens leave the bar in a narrow tile too (chat.css): there they are its tooltip, and still read out. */}
    {seats && <ul className="chain-seats" aria-label="Seats">{seats.map((seat) => <li key={seat.id ?? seat.role} className={seat.state === 'working' ? 'working' : ''} title={seat.tokens ? `${short(seat.tokens)} new tokens today` : undefined}><i className={`seat-hex ${seatTone('seat', seat)}`} aria-hidden="true" /><strong>{seat.name}</strong><span>{[seat.role, seat.detail, seat.state].filter(Boolean).join(' · ')}{seat.tokens ? <span className="seat-tokens"> · {short(seat.tokens)} tok today</span> : null}</span></li>)}</ul>}
    {table.findings && table.findings.length > 0 && <FindingsList findings={table.findings} />}
  </BarFold>;
}
/**
 * Whether a hierarchy bar folds to one line: when the whole bar (`full` px tall) would leave the conversation under it
 * less than half the tile. `room` is what the bar and the conversation take together now, folded or not.
 */
export function foldChainBar(full: number, room: number, tile: number) { return tile > 0 && room - full < tile / 2; }
/**
 * A Round Table bar's box (a hierarchy's, and from 1.72 a discussion's). In a channel tile too short for the whole bar (foldChainBar) it folds to the summary, the
 * step's buttons and Close, with a disclosure that opens the rest. Its height is measured unfolded when it is first
 * drawn, when the tile or the conversation is resized and when its own content changes, so it unfolds again when there
 * is room. Not on every draw: one for each keystroke in the message box measured the layout each time (before 1.30.3). Not in a tile (the phone), it never folds.
 */
function BarFold({ className, toggle, summary, children }: { className: string; toggle: string; summary: ReactNode; children: ReactNode }) {
  const bar = useRef<HTMLDivElement>(null); const [folded, setFolded] = useState(false); const [open, setOpen] = useState(false);
  const parts = () => { const element = bar.current; const tile = element?.closest('.session-tile'); const thread = element?.parentElement?.querySelector(':scope > .chat-thread'); return element && tile && thread instanceof HTMLElement ? { element, tile, thread } : null; };
  const measure = useSteady(() => {
    const found = parts(); if (!found) return; const { element, tile, thread } = found;
    // The class is put back before anything is drawn, so the bar never shows unfolded for this.
    const now = element.offsetHeight; const was = element.classList.contains('folded'); element.classList.remove('folded'); const full = element.offsetHeight; if (was) element.classList.add('folded');
    // The line over a seat's own conversation counts with it: else choosing a seat could fold the bar, and hide Show, the way back.
    const seated = element.parentElement?.querySelector<HTMLElement>(':scope > .table-seated')?.offsetHeight ?? 0;
    const fold = foldChainBar(full, now + seated + thread.offsetHeight, tile.getBoundingClientRect().height); setFolded(fold); if (!fold) setOpen(false);
  });
  useLayoutEffect(() => {
    measure(); const found = parts(); if (!found) return;
    const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => measure()); resized?.observe(found.tile); resized?.observe(found.thread);
    // Its parts and words (a step, a challenge, a status), also while folded and hidden; not the class measure() sets.
    const changed = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => measure()); changed?.observe(found.element, { childList: true, subtree: true, characterData: true });
    return () => { resized?.disconnect(); changed?.disconnect(); };
  }, []);
  return <div ref={bar} className={`${className}${folded ? ' folded' : ''}${folded && open ? ' open' : ''}`} role="group" aria-label="Round Table">
    {folded && <span className="chain-fold">{summary}<button className="quiet-button small chain-fold-toggle" aria-expanded={open} aria-label={toggle} title={toggle} onClick={() => setOpen(!open)}><ChevronDown size={16} /></button></span>}
    {children}
  </div>;
}
/** One seat at a hierarchy table, for its bar. */
export interface ChainSeat { id?: string; role: string; shade?: boolean; /** The agent and model, when the seat's name does not say it. */ detail?: string; name: string; colour: SeatColour; state: string; tokens: number }
export type ChainAction = { action: 'table-plan'; approve: boolean; note: string } | { action: 'table-continue'; skipChallenge?: boolean } | { action: 'table-review-again' } | { action: 'table-rounds'; rounds: number } | { action: 'table-stop' } | { action: 'table-close' } | { action: 'table-waiting'; send: boolean } | { action: 'table-next-drop'; index: number; head: string };
