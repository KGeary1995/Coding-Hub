import { Fragment, memo, useCallback, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ArrowLeftRight, Asterisk, Bot, ChevronDown, ChevronRight, MessagesSquare, Settings2, Sparkle, Square, TerminalSquare, User, X } from 'lucide-react';
import type { Finding } from '../../../shared/findings';
import { askedQuestions, isTracePrompt, late, MAX_ANSWER_TEXT, MAX_FINAL_ROUNDS, toolSummary, waitingImageCount, type ChatBlock, type ChatImage, type ChatQuestion, type PlanChallenge, type RoundTableState, type SubagentStep } from '../../../shared/chat';
import type { ChatItem, ChatSuggestion, ChatThread, SubagentActivity, ToolResult } from '../../state/chat-store';
import type { SeatEngine, Session } from '../../../shared/types';
import { Markdown } from './Markdown';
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
const SUPPORTED = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
/** Claude accepts images up to about 5 MB; larger ones (and other formats) are redrawn as JPEG, at most 2000 px. */
const MAX_IMAGE_BYTES = 4.5 * 1024 * 1024;

export function readImage(file: Blob): Promise<ChatImage> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('The image could not be read.'));
    reader.onload = () => {
      const url = String(reader.result); const data = url.slice(url.indexOf(',') + 1);
      if (SUPPORTED.includes(file.type) && data.length * 0.75 <= MAX_IMAGE_BYTES) { resolve({ mediaType: file.type as ChatImage['mediaType'], data }); return; }
      const image = new Image();
      image.onerror = () => reject(new Error('That file is not an image Trace can send.'));
      image.onload = () => {
        const scale = Math.min(1, 2000 / Math.max(image.width, image.height)); const canvas = document.createElement('canvas');
        canvas.width = Math.round(image.width * scale); canvas.height = Math.round(image.height * scale);
        canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
        const jpeg = canvas.toDataURL('image/jpeg', 0.85); resolve({ mediaType: 'image/jpeg', data: jpeg.slice(jpeg.indexOf(',') + 1) });
      };
      image.src = url;
    };
    reader.readAsDataURL(file);
  });
}

/**
 * What a file tool will change, in full: an edit as the text removed and the text added (each edit of a MultiEdit), a
 * new file as its content. Read from the input's shape, as a tool may be shown under another name (Claude's display
 * name, Gemini CLI's own tools). Null for any other input, or one without the text (Codex names only the files).
 */
export function toolChanges(input: Record<string, unknown>) {
  const text = (value: unknown) => typeof value === 'string' ? value : null;
  const change = (key: number, before: string | null, after: string) => <div key={key} className="chat-diff">{before !== null && <pre className="removed">{before}</pre>}<pre className="added">{after}</pre></div>;
  if (text(input.old_string) !== null) return change(0, text(input.old_string), text(input.new_string) ?? '');
  if (Array.isArray(input.edits)) { const edits = input.edits.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && text((item as Record<string, unknown>).old_string) !== null); return edits.length ? <>{edits.map((item, index) => change(index, text(item.old_string), text(item.new_string) ?? ''))}</> : null; }
  if (text(input.file_path) !== null && text(input.content) !== null) return change(0, null, text(input.content)!);
  return null;
}

export function ToolCard({ block, result }: { block: Extract<ChatBlock, { type: 'tool' }>; result?: ToolResult }) {
  // A block from a linked computer on another version may come without its input: shown as none rather than failing.
  const input = block.input && typeof block.input === 'object' ? block.input : {};
  const summary = toolSummary(block.name, input);
  const changes = toolChanges(input);
  return <details className={`chat-tool ${result?.isError ? 'error' : ''} ${result?.ended ? 'ended' : result ? 'done' : 'running'}`}>
    <summary><ChevronRight size={13} className="chat-chevron" aria-hidden="true" /><strong>{block.name}</strong><span className="chat-tool-summary" title={summary}>{summary}</span><span className="chat-tool-state">{!result ? 'running…' : result.ended ? 'no result' : result.isError ? 'failed' : 'done'}</span></summary>
    {/* A command in full, as the summary line cuts it short; a file change as removed and added text; else the input. */}
    {changes ?? (block.name === 'Bash' ? summary && <pre className="chat-tool-input">{summary}</pre> : <pre className="chat-tool-input">{JSON.stringify(input, null, 2).slice(0, 4000)}</pre>)}
    {result && (result.text || result.image) && <pre className="chat-tool-output">{result.text || '(an image)'}</pre>}
  </details>;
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
export function Questions({ item, questions, agent, answer }: { item: Extract<ChatItem, { kind: 'permission' }>; questions: ChatQuestion[]; agent: string; answer: Answer }) {
  // Kept by request (useDraft): the thread is drawn anew when its tile is maximised or another page opens, and the picks outlive it.
  const [draft, setDraft] = useDraft(`question:${item.id}`, { chosen: questions.map((): string[] => []), other: questions.map(() => '') }); const { chosen, other } = draft;
  const setChosen = (change: (current: string[][]) => string[][]) => setDraft((current) => ({ ...current, chosen: change(current.chosen) })); const setOther = (change: (current: string[]) => string[]) => setDraft((current) => ({ ...current, other: change(current.other) }));
  const pick = (index: number, label: string, many: boolean) => setChosen((current) => current.map((list, at) => at !== index ? list : many ? (list.includes(label) ? list.filter((item) => item !== label) : [...list, label]) : [label]));
  const answers = questions.map((_question, index) => questionAnswer(chosen[index], other[index]));
  const ready = answers.every(Boolean);
  const send = () => { if (ready) answer(true, false, Object.fromEntries(questions.map((question, index) => [question.question, answers[index]]))); };
  // Once answered: what was chosen, as the thread has it (from any window), or this window's own picks from a Trace that does not send them.
  const given = item.answer === 'allowed' ? questions.map((question, index) => item.answers ? item.answers[question.question] ?? '' : answers[index]) : null;
  const ticked = (index: number) => given && !chosen[index].length ? answeredChoices(questions[index], given[index]) : chosen[index];
  return <div className={`chat-permission chat-questions ${item.answer ?? 'open'}`} role={item.answer ? undefined : 'alert'}>
    <p><strong>{agent} asks you {questions.length > 1 ? `${questions.length} questions` : 'a question'}</strong></p>
    {questions.map((question, index) => { const many = question.multiSelect; const name = `${item.id}-${index}`; return <fieldset key={index} className="chat-question" disabled={Boolean(item.answer)}>
      <legend>{question.header && <span className="chat-question-header">{question.header}</span>}{question.question}</legend>
      {question.options.map((option) => <label key={option.label} className="chat-question-option"><input type={many ? 'checkbox' : 'radio'} name={name} checked={ticked(index).includes(option.label)} onChange={() => pick(index, option.label, many)} /><span><b>{option.label}</b>{option.description && <small>{option.description}</small>}</span></label>)}
      <label className="chat-question-option"><input type={many ? 'checkbox' : 'radio'} name={name} checked={ticked(index).includes(OTHER)} onChange={() => pick(index, OTHER, many)} /><span><b>Other</b></span></label>
      {chosen[index].includes(OTHER) && <input className="chat-question-other" aria-label={`Your answer to: ${question.question}`} placeholder="Type your answer" maxLength={MAX_ANSWER_TEXT} value={other[index]} onChange={(event) => { const value = event.target.value; setOther((current) => current.map((text, at) => at === index ? value : text)); }} onKeyDown={(event) => { if (event.key === 'Enter') send(); }} />}
      {given?.[index] && <p className="chat-question-answer">Your answer: {given[index]}</p>}
    </fieldset>; })}
    {item.answer ? <p className="chat-permission-answer">{item.answer === 'allowed' ? 'Answered' : item.answer === 'denied' ? 'Skipped' : 'No longer waiting'}</p>
      : <div className="chat-permission-actions">
        <button className="button primary" disabled={!ready} title={ready ? undefined : 'Answer every question first'} onClick={send}>Send {questions.length > 1 ? 'answers' : 'answer'}</button>
        <button className="button secondary" title={`Tell ${agent} you won't answer`} onClick={() => answer(false)}>Skip</button>
      </div>}
  </div>;
}

/** `engine`: the seat's agent. A seat's name says it only by default (a seat may be named Reviewer, or Codex 2). */
export function Permission({ item, agent, engine, answer }: { item: Extract<ChatItem, { kind: 'permission' }>; agent: string; engine?: SeatEngine; answer: Answer }) {
  const questions = askedQuestions(item.toolName, item.input);
  if (questions) return <Questions item={item} questions={questions} agent={agent} answer={answer} />;
  const summary = toolSummary(item.toolName, item.input);
  // An edit is approved seeing what it changes, not only the file's name (the streams pass the tool's input).
  const changes = toolChanges(item.input && typeof item.input === 'object' ? item.input : {});
  return <div className={`chat-permission ${item.answer ?? 'open'}`} role={item.answer ? undefined : 'alert'}>
    <p><strong>{agent} wants to use {item.toolName}</strong>{item.description && item.description !== summary ? ` · ${item.description}` : ''}</p>
    {summary && <pre>{summary}</pre>}
    {changes && <div className="chat-permission-changes">{changes}</div>}
    {item.answer ? <p className="chat-permission-answer">{item.answer === 'allowed' ? 'Allowed' : item.answer === 'denied' ? 'Denied' : 'No longer waiting'}</p>
      : <div className="chat-permission-actions">
        <button className="button primary" onClick={() => answer(true)}>Allow</button>
        {item.canAllowEdits && ((engine ? engine === 'codex' : agent === 'Codex')
          ? <button className="button secondary" title="Allow this kind of action without asking for the rest of this session" onClick={() => answer(true, true)}>Allow for this session</button>
          : <button className="button secondary" title="Let Claude edit files without asking for the rest of this run" onClick={() => answer(true, true)}>Allow edits this run</button>)}
        <button className="button secondary" onClick={() => answer(false)}>Deny</button>
      </div>}
  </div>;
}

/**
 * Whether a message can be sent while the agent replies: Claude Code takes it into the reply under way (1.56.0,
 * ClaudeStream.waiting), Codex into its running turn (turn/steer, CodexStream.steered), Hermes Agent (`agentId`) into its
 * running turn too (`/steer`, AcpStream.joining). Gemini and other custom agents answer one message at a time, so theirs
 * waits in the box.
 */
export const joinsReply = (engine: SeatEngine, agentId?: string) => engine === 'claude' || engine === 'codex' || (engine === 'custom' && agentId === HERMES_ID);
/** Whether a message written while the agent waits for an approval declines it and says why: Claude alone takes a reason (`answer`'s `reason`). */
export const declinesWithMessage = (engine: SeatEngine) => engine === 'claude';
/** `custom`: a custom agent's own name is used where its session is known (agentLabel). */
export const AGENT = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', custom: 'Agent' } as const;
const PHASE = (many: boolean): Record<RoundTableState['phase'], string> => ({ joining: many ? 'Catching the others up' : 'Catching the other agent up', answering: many ? 'All answering' : 'Both answering', discussing: 'Discussing', acting: 'Making the changes', idle: 'Your turn' });

/** `agents`: the thread's subagents (ChatThread.agents), drawn under their Agent calls. */
export interface ItemProps { item: ChatItem; results: Record<string, ToolResult>; agents?: ChatThread['agents']; agent: string; engine?: SeatEngine; author?: SeatEngine | 'planner'; answer: (requestId: string) => Answer; view: (url: string) => void; role?: string }
/**
 * Whether a message would draw the same: the store keeps a settled item's object while another streams, and the tool
 * results that matter are its own tool calls'. So a streamed piece, a keystroke in the message box or another channel's
 * change draws again only the message it touches, not every message's Markdown.
 */
export function sameItem(before: ItemProps, after: ItemProps) {
  if (before.item !== after.item || before.agent !== after.agent || before.engine !== after.engine || before.author !== after.author || before.role !== after.role || before.answer !== after.answer || before.view !== after.view) return false;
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
/** A table's messages, each labelled with its seat's name and what it does there; the person's own say You. */
export function ThreadItems({ entries, table, answerFor, view }: { entries: ThreadEntry[]; table: boolean; answerFor: (seatId: string) => ItemProps['answer']; view: (url: string) => void }) {
  return <>{entries.map(({ item, seat, thread }) => <Item key={seat.lead ? item.id : `${seat.id}-${item.id}`} item={item} results={thread.results} agents={thread.agents} agent={seat.name} engine={seat.engine} author={table ? seat.colour : undefined} role={table ? seat.role : undefined} answer={answerFor(seat.id)} view={view} />)}</>;
}
/**
 * Whether a chat should keep following new content after a scroll: not once the person scrolled up, however little
 * (a wheel's first step during a fast reply is often under the 40 px that counts as the bottom, and new text pulled
 * them back down); again once they are back within 40 px of the bottom. Following only ever scrolls down. A drop that
 * leaves the box at its very bottom is the thread shrinking (the working row goes when a turn ends, and the browser
 * clamps scrollTop down), not the person: a scroll up leaves at least its own step below.
 */
export function followsBottom(element: HTMLElement, lastTop: { current: number }) {
  const below = element.scrollHeight - element.scrollTop - element.clientHeight;
  const up = element.scrollTop < lastTop.current - 1 && below > 1; lastTop.current = element.scrollTop;
  return !up && below < 40;
}
/** Playful words for the working line, one for each reply, the way Claude Code's own spinner does it (Trace's own list). */
export const WORKING_WORDS = ['Razzle-dazzling', 'Pondering', 'Noodling', 'Tinkering', 'Mulling', 'Percolating', 'Brewing', 'Conjuring', 'Puzzling', 'Whittling', 'Untangling', 'Simmering', 'Scheming', 'Rummaging', 'Sleuthing', 'Cogitating', 'Finagling', 'Concocting', 'Wrangling', 'Musing', 'Spelunking', 'Hatching', 'Fiddling', 'Juggling', 'Kneading', 'Marinating', 'Ruminating', 'Sculpting', 'Stitching', 'Whisking', 'Wizarding', 'Galumphing', 'Pottering', 'Crunching', 'Calibrating', 'Tumbling', 'Unfurling', 'Jiggering', 'Moseying', 'Hullabalooing'] as const;
/** A new word each time the chat starts working, kept while it works, so it does not flicker on every render. */
export function useWorkingWord(busy: boolean) {
  const word = useRef<string | null>(null);
  if (!busy) word.current = null; else word.current ??= WORKING_WORDS[Math.floor(Math.random() * WORKING_WORDS.length)];
  return word.current ?? WORKING_WORDS[0];
}
/**
 * The working line: a chat with one agent shows the word alone ("Razzle-dazzling…"); a table names who works, from the
 * seats that are busy. No names: a table at work whose seats have not written yet (chatWorking), so who is not known here.
 */
export const workingText = (names: readonly string[], word: string, table: boolean) => !table ? `${word}…` : `${names.length ? joinNames(names) : 'The Round Table'}: ${word}…`;

/**
 * The message box's hint, longest first: the first that fits the box's width, else the last. A text area's hint is cut
 * mid-letter with no ellipsis, so a narrow tile or the phone gets a shorter wording instead. Without ResizeObserver
 * (tests) the first stays.
 */
/**
 * A suggested next message (from 1.60), above the empty message box once a reply has ended. A click, or Tab in the empty
 * box, puts it in the box to edit or send: it is never sent by itself. It goes once the person writes or a turn starts.
 */
export function SuggestedReply({ suggestion, onUse }: { suggestion: ChatSuggestion; onUse: () => void }) {
  const source = suggestion.by ? `Suggested by ${suggestion.by.model} (${suggestion.by.tokens.toLocaleString('en-US')} tokens, counted in this chat's usage).` : 'Suggested by the agent.';
  return <button type="button" className="chat-suggestion" title={`${source} Press Tab or click to put it in the message box.`} aria-label={`Suggested message: ${suggestion.text}. Put it in the message box.`} onClick={onUse}>
    <span className="chat-suggestion-label">Suggested</span><span className="chat-suggestion-text">{suggestion.text}</span><kbd aria-hidden="true">Tab</kbd>
  </button>;
}
/** Whether Tab in the message box should take the suggestion: the box is empty and one is shown. */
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
function SeatAvatar({ seat }: { seat: keyof typeof SEAT_ICON }) { const Icon = SEAT_ICON[seat]; return <i className={`seat-hex seat-${seat}`} aria-hidden="true"><Icon /></i>; }

/** One message, approval or notice in a thread; `author` labels it in a Round Table. */
/** At a Round Table: `role` labels an agent's messages (driver or reviewer), and the person's messages say You. */
export const Item = memo(function Item({ item, results, agents, agent, engine, author, answer, view, role }: ItemProps) {
  if (item.kind === 'user') return <div className={`chat-message user ${author ? 'table-you' : ''}`}>
    {author && <p className="chat-author"><SeatAvatar seat="you" />You</p>}
    {item.images.length > 0 && <div className="chat-images">{item.images.map((url, index) => <button key={index} className="chat-image" aria-label={`Enlarge image ${index + 1}`} onClick={() => view(url)}><img src={url} alt="" /></button>)}</div>}
    {item.text && <p className="chat-user-text">{item.text}</p>}
  </div>;
  if (item.kind === 'assistant') return <div className={`chat-message assistant ${author ? `table-${author}` : ''}`}>
    {author && <p className="chat-author"><SeatAvatar seat={author} />{agent}{role ? ` · ${role === 'driver' ? 'Driver' : role === 'reviewer' ? 'Review' : role}` : ''}</p>}
    {item.blocks.map((block, index) => block.type === 'text' ? <Markdown key={index} text={block.text} />
      : block.type === 'thinking' ? <details key={index} className="chat-thinking"><summary>Thinking</summary><p>{block.text}</p></details>
        // Only tool calls are drawn as cards: a kind of block this version does not know (a newer linked computer's) is left out.
        // An Agent call's subagent, when its steps came, under its card.
        : block.type === 'tool' ? <Fragment key={block.id ?? index}><ToolCard block={block} result={results[block.id]} />{agents?.[block.id] && <SubagentSteps activity={agents[block.id]} />}</Fragment> : null)}
    {/* The text still coming is hidden from screen readers: in the thread's live region it was read again at every chunk.
        They hear "Writing a reply" once, and the reply when it is whole (a block of its own then). */}
    {item.streaming && <><div className="chat-streaming" aria-hidden="true"><Markdown text={item.streaming} /></div><span className="tr-visually-hidden">Writing a reply…</span></>}
  </div>;
  // Resolved at the click, so the handler (steady, see useSteady) uses the run current then, not at this draw.
  if (item.kind === 'permission') return <Permission item={item} agent={agent} engine={engine} answer={(allow, allowEdits, answers) => answer(item.id)(allow, allowEdits, answers)} />;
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
  const writing = seats.find((seat) => seat.state === 'working') ?? seats.find((seat) => seat.lead) ?? driver;
  const status = table.phase === 'idle' && busy ? `${writing.name} is working` : table.phase === 'discussing' ? `Round ${table.round} of ${table.rounds}` : table.phase === 'acting' ? `${driver.name} making the changes` : table.phase === 'idle' && table.agreed ? (many ? 'They all agree. Your turn' : 'They agree. Your turn') : PHASE(many)[table.phase];
  // In a narrow tile the token counts, then who drives, leave the bar (chat.css): there they are this tooltip, and still read out.
  // Narrower still, Rounds, Stop and Show keep only their field or icon, and then the title leaves: their words stay their names,
  // and each has a tooltip, as every control that shows only an icon has.
  const roles = `${driver.name} drives · ${joinNames(others.map((seat) => seat.name))} ${others.length === 1 ? 'reviews' : 'review'}`;
  const about = counted.length ? `${roles}. New tokens today: ${counted.map((seat) => `${seat.name} ${counts(seat)}`).join(' · ')}${counted.some((seat) => seat.tokens === null) ? ' (—: not measured yet)' : ''}` : roles;
  const swap = others[0]; const stopAll = many ? 'all' : 'both';
  // Grouped, so a narrow tile wraps whole groups (who sits there; how the others are doing; who drives and Rounds; where it is and its buttons), never one control alone.
  return <div className="table-bar" role="group" aria-label="Round Table">
    <span className="table-group" title={about}>
      <span className="table-seats" aria-hidden="true"><i className="seat-you" />{seats.map((seat, index) => <i key={index} className={`seat-${seat.colour}`} />)}</span>
      <strong>Round Table</strong>
      <span className="table-roles">{roles}</span></span>
    {(hidden.some((seat) => seat.state) || counted.length > 0) && <span className="table-group">
      {hidden.map((seat) => seat.state && <span key={seat.id} className={`table-partner ${seat.state === 'needs approval' ? 'waiting' : ''}`} title={`${seat.name} runs in the background in this channel`}><b className={`seat-text-${seat.colour}`}>{seat.name}</b> {seat.state}</span>)}
      {counted.length > 0 && <span className="table-tokens tnum" title="New tokens today in each agent's channel">{counted.map((seat, index) => <Fragment key={seat.id || index}>{index > 0 && ' · '}<b className={`seat-text-${seat.colour}`}>{seat.name} {counts(seat)}</b></Fragment>)}</span>}</span>}
    <span className="table-group">
      {!many && swap && <button className="quiet-button small" title={`Let ${swap.name} edit files and make ${driver.name} the reviewer`} onClick={() => run({ action: 'table-driver', driver: swap.engine, ...(table.seats && swap.id ? { seat: swap.id } : {}) })}><ArrowLeftRight size={13} /><span className="table-swap">Swap</span></button>}
      {many && <label className="table-rounds" title="The agent that edits files; the others review and stay read-only"><span className="table-label">Edits files</span><select aria-label="Agent that edits files" value={driver.id} onChange={(event) => { const next = seats.find((seat) => seat.id === event.target.value); if (next) run({ action: 'table-driver', driver: next.engine, seat: next.id }); }}>{seats.map((seat) => <option key={seat.id} value={seat.id}>{seat.name}</option>)}</select></label>}
      <label className="table-rounds" title={`Rounds: how many times each agent replies to the ${many ? 'others' : 'other'}`}><span className="table-label">Rounds</span><select value={table.rounds} onChange={(event) => run({ action: 'table-rounds', rounds: Number(event.target.value) })}>{[0, 1, 2, 3, 4, 5].map((count) => <option key={count} value={count}>{count}</option>)}</select></label>
      {onSeats && <button className="quiet-button small" disabled={busy} title={busy ? 'Seats can be changed when the Round Table is not working' : 'Add or remove agents, and change their names, instructions and models'} onClick={onSeats}><Settings2 size={13} /><span className="table-label">Seats</span></button>}</span>
    <span className="table-group table-end">
      {/* Who is making the changes leaves a narrow bar (chat.css), so the status still fits its second line; it is still read out. */}
      <span className="table-status" aria-live="polite">{table.phase === 'acting' ? <><span className="table-acting-who">{driver.name} </span><span className="table-acting-what">making the changes</span></> : status}</span>
      {busy && <button className="button danger small" title={`Stop ${stopAll} agents and the discussion`} onClick={() => run({ action: 'table-stop' })}><Square size={12} /><span className="table-label">Stop {stopAll}</span></button>}
      {onShow && hidden.length === 1 && <button className="quiet-button small" aria-pressed={showing !== null} title={showing !== null ? 'Back to the Round Table thread' : `${hidden[0].name}'s own conversation, with what Trace passed to it`} onClick={() => onShow(showing !== null ? null : hidden[0].id)}><MessagesSquare size={13} /><span className="table-label">{showing !== null ? 'Back to the table' : `Show ${hidden[0].name}`}</span></button>}
      {onShow && hidden.length > 1 && <label className="table-rounds" title="One agent's own conversation, with what Trace passed to it"><span className="table-label">Show</span><select aria-label="Show an agent's own conversation" value={showing ?? ''} onChange={(event) => onShow(event.target.value || null)}><option value="">Round Table thread</option>{hidden.map((seat) => <option key={seat.id} value={seat.id}>{seat.name}</option>)}</select></label>}
      <button className="quiet-button small" aria-label="Close the Round Table" title={`Close the Round Table and stop ${hidden.length === 1 ? hidden[0].name : 'its other agents'}`} onClick={() => run({ action: 'table-close' })}><X size={13} /></button></span>
    {(table.waiting !== undefined) && <span className="table-waiting" role="status">{table.waitingKept ? 'Kept from before Trace restarted: ' : 'Waiting to go: '}<q>{table.waiting.length > 80 ? table.waiting.slice(0, 80) + '…' : table.waiting}</q>{images ? ` + ${images} ${images === 1 ? 'image' : 'images'}` : ''}{table.waitingImagesDropped ? ` (its ${table.waitingImagesDropped} ${table.waitingImagesDropped === 1 ? 'image is' : 'images are'} too large to keep through a restart)` : ''}{table.waitingKept && <><button className="quiet-button small" onClick={() => run({ action: 'table-waiting', send: true })}>Send now</button><button className="quiet-button small" onClick={() => run({ action: 'table-waiting', send: false })}>Drop it</button></>}</span>}
    {table.findings && table.findings.length > 0 && <FindingsList findings={table.findings} />}
  </div>;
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
  show?: { seats: { id: string; name: string }[]; showing: string | null; onShow: (seat: string | null) => void }; onRequest: (request: ChainAction) => void; /** Opens the seat editor (the desktop; not a phone or linked computer). */ onSeats?: () => void; /** The builder runs but the table is not open: why, and Reopen when its seats can be started again. */ detached?: { note: string; onReopen?: () => void } }) {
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
  // Folded (ChainFold): what is running, then who sits at each level (planner first, then the builder, then the rest), on one line beside the step's buttons and Close (chain-act).
  const sitting = [...views.filter((view) => view.duties.includes('plan')), ...views.filter((view) => view.duties.includes('build')), ...views.filter((view) => !view.duties.includes('plan') && !view.duties.includes('build'))];
  // The plan's challenges are named here too: folded, their list is behind the disclosure, and before 1.31.1 nothing
  // beside Approve plan said there were any.
  const challengeCount = step === 'plan-review' ? chain?.challenges?.length ?? 0 : 0; const challengeNote = challengeCount ? ` · ${challengeCount} ${challengeCount === 1 ? 'challenge' : 'challenges'}` : '';
  // And the findings still open, whose list is behind the disclosure too (1.31.2).
  const openFindings = table.findings?.filter((finding) => finding.status === 'open').length ?? 0; const findingNote = openFindings ? ` · ${openFindings} ${openFindings === 1 ? 'finding' : 'findings'} open` : '';
  const summary = <span className="chain-summary" aria-live="polite" title={`${detached ? detached.note : status}${challengeNote}${findingNote} · ${full ? `planner ${plannerName}, builder ${builderName}, reviewer Codex` : sitting.map((view) => view.role ? `${view.name} (${view.role.toLowerCase()})` : view.name).join(', ')}`}>{detached ? detached.note : status}{challengeNote && <b className="chain-fold-challenges">{challengeNote}</b>}{findingNote && <b className="chain-fold-findings">{findingNote}</b>}{sitting.map((view, index) => <Fragment key={view.id || index}><span aria-hidden="true">{index === 0 ? ' · ' : ' › '}</span><b className={`seat-text-${view.colour}`}>{view.name}</b></Fragment>)}</span>;
  return <ChainFold summary={summary}>
    <span className="table-seats" aria-hidden="true"><i className="seat-you" />{sitting.map((view, index) => <i key={index} className={`seat-${view.colour}`} />)}</span>
    <strong>Round Table · hierarchy</strong>
    <ol className="chain-steps" aria-label="Steps">{steps.map((item, index) => { const turnName = index === current ? turnAt(item) : undefined; return <li key={item.step} className={index === current ? 'current' : index < current || step === 'done' ? 'past' : ''} aria-current={index === current ? 'step' : undefined}>{turnName ? `${item.label} · ${turnName}` : item.label}</li>; })}</ol>
    <span className="table-status" aria-live="polite">{detached ? detached.note : status}</span>
    {detached?.onReopen && <button className="button primary small chain-act" onClick={detached.onReopen}>Reopen</button>}
    {step === 'plan-review' && <button className="button primary small chain-act" onClick={() => onRequest({ action: 'table-plan', approve: true, note: '' })}>Approve plan</button>}
    {!detached && step === 'stopped' && chain?.stoppedAt && !table.stopping && <button className="quiet-button small chain-act" onClick={() => onRequest({ action: 'table-continue' })}>Continue</button>}
    {!detached && challengeStopped && !table.stopping && <button className="quiet-button small chain-act" title={`Show the plan to you without ${challengerLabel ? `${challengerLabel}'s challenge` : 'the challenges'}`} onClick={() => onRequest({ action: 'table-continue', skipChallenge: true })}>Continue without the challenge</button>}
    {/* The final review still asks for changes after its rounds (1.43.0): one more fix, review and final review. */}
    {!detached && step === 'needs-you' && chain?.verdict === 'changes' && chain.finalRound < MAX_FINAL_ROUNDS && !busy && <button className="quiet-button small chain-act" title={`The builder makes the changes the final review asks for, the reviewers check them, then the final review again (round ${chain.finalRound + 1} of at most ${MAX_FINAL_ROUNDS})`} onClick={() => onRequest({ action: 'table-review-again' })}>Review again</button>}
    {busy && <button className="button danger small chain-act" title="Stop the step that is running" onClick={() => onRequest({ action: 'table-stop' })}><Square size={12} /><span className="table-label">Stop</span></button>}
    {!full && reviewers.length > 0 && !detached && <label className="table-rounds" title="Review rounds: how many times the reviewers review and the builder fixes, before the final review"><span className="table-label">Review rounds</span><select aria-label="Review rounds" disabled={busy} value={table.rounds} onChange={(event) => onRequest({ action: 'table-rounds', rounds: Number(event.target.value) })}>{[1, 2, 3, 4, 5].map((count) => <option key={count} value={count}>{count}</option>)}</select></label>}
    {onSeats && <button className="quiet-button small" disabled={busy} title={busy ? 'Seats can be changed when the Round Table is not working' : 'Add or remove agents, and change their names, duties, instructions and models'} onClick={onSeats}><Settings2 size={13} /><span className="table-label">Seats</span></button>}
    {show && show.seats.length > 0 && <label className="table-rounds" title="One agent's own conversation, with what Trace passed to it"><span className="table-label">Show</span><select aria-label="Show an agent's own conversation" value={show.showing ?? ''} onChange={(event) => show.onShow(event.target.value || null)}><option value="">Round Table thread</option>{show.seats.map((seat) => <option key={seat.id} value={seat.id}>{seat.name}</option>)}</select></label>}
    <button className="quiet-button small chain-act" aria-label="Close the Round Table" title={full ? 'Close the Round Table and stop its planner and reviewer' : 'Close the Round Table and stop its other agents'} onClick={() => onRequest({ action: 'table-close' })}><X size={13} /></button>
    {chain?.challenges && chain.challenges.length > 0 && <ChallengeList challenges={chain.challenges} plannerName={plannerLabel} label={challengerLabel} open={step === 'plan-review'} />}
    {table.waiting !== undefined && <span className="table-waiting" role="status">{table.waitingKept ? 'Kept from before Trace restarted: ' : waitingLabel(table, full ? undefined : plannerLabel)}<q>{table.waiting.length > 80 ? table.waiting.slice(0, 80) + '…' : table.waiting}</q>{table.waitingKept && <><button className="quiet-button small" onClick={() => onRequest({ action: 'table-waiting', send: true })}>Send now</button><button className="quiet-button small" onClick={() => onRequest({ action: 'table-waiting', send: false })}>Drop it</button></>}{chain?.held && <> ({chain.held})</>}{!table.waitingKept && step === 'needs-you' && <button className="quiet-button small" onClick={() => onRequest({ action: 'table-waiting', send: true })}>Send now</button>}{!table.waitingKept && (step === 'needs-you' || (step === 'stopped' && !table.stopping)) && <button className="quiet-button small" onClick={() => onRequest({ action: 'table-waiting', send: false })}>Drop it</button>}</span>}
    {chain?.nextTasks?.length ? <div className="table-waiting" role="status">{chain.nextTasks.length === 1 ? 'From Tasks, starts once this task is approved:' : `${chain.nextTasks.length} tasks from Tasks, starting one by one as each task before is approved:`}
      <ol className="chain-next-tasks">{chain.nextTasks.map((task, index) => { const shown = task.replace(SIGNAL_INSTRUCTION, '').trim(); return <li key={`${index}:${task.slice(0, 40)}`}><q>{shown.length > 80 ? shown.slice(0, 80) + '…' : shown}</q>{!detached && <button className="quiet-button small" aria-label={`Drop it: ${shown.slice(0, 60)}`} onClick={() => onRequest({ action: 'table-next-drop', index, head: task.slice(0, 200) })}>Drop it</button>}</li>; })}</ol></div> : null}
    {/* A seat's tokens leave the bar in a narrow tile too (chat.css): there they are its tooltip, and still read out. */}
    {seats && <ul className="chain-seats" aria-label="Seats">{seats.map((seat) => <li key={seat.id ?? seat.role} className={seat.state === 'working' ? 'working' : ''} title={seat.tokens ? `${short(seat.tokens)} new tokens today` : undefined}><i className={`seat-hex seat-${seat.colour}`} aria-hidden="true" /><strong>{seat.name}</strong><span>{[seat.role, seat.detail, seat.state].filter(Boolean).join(' · ')}{seat.tokens ? <span className="seat-tokens"> · {short(seat.tokens)} tok today</span> : null}</span></li>)}</ul>}
    {table.findings && table.findings.length > 0 && <FindingsList findings={table.findings} />}
  </ChainFold>;
}
/**
 * Whether a hierarchy bar folds to one line: when the whole bar (`full` px tall) would leave the conversation under it
 * less than half the tile. `room` is what the bar and the conversation take together now, folded or not.
 */
export function foldChainBar(full: number, room: number, tile: number) { return tile > 0 && room - full < tile / 2; }
/**
 * A hierarchy bar's box. In a channel tile too short for the whole bar (foldChainBar) it folds to the summary, the
 * step's buttons and Close, with a disclosure that opens the rest. Its height is measured unfolded when it is first
 * drawn, when the tile or the conversation is resized and when its own content changes, so it unfolds again when there
 * is room. Not on every draw: one for each keystroke in the message box measured the layout each time (before 1.30.3). Not in a tile (the phone), it never folds.
 */
function ChainFold({ summary, children }: { summary: ReactNode; children: ReactNode }) {
  const bar = useRef<HTMLDivElement>(null); const [folded, setFolded] = useState(false); const [open, setOpen] = useState(false);
  const parts = () => { const element = bar.current; const tile = element?.closest('.session-tile'); const thread = element?.parentElement?.querySelector(':scope > .chat-thread'); return element && tile && thread instanceof HTMLElement ? { element, tile, thread } : null; };
  const measure = useSteady(() => {
    const found = parts(); if (!found) return; const { element, tile, thread } = found;
    // The class is put back before anything is drawn, so the bar never shows unfolded for this.
    const now = element.offsetHeight; const was = element.classList.contains('folded'); element.classList.remove('folded'); const full = element.offsetHeight; if (was) element.classList.add('folded');
    const fold = foldChainBar(full, now + thread.offsetHeight, tile.getBoundingClientRect().height); setFolded(fold); if (!fold) setOpen(false);
  });
  useLayoutEffect(() => {
    measure(); const found = parts(); if (!found) return;
    const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => measure()); resized?.observe(found.tile); resized?.observe(found.thread);
    // Its parts and words (a step, a challenge, a status), also while folded and hidden; not the class measure() sets.
    const changed = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => measure()); changed?.observe(found.element, { childList: true, subtree: true, characterData: true });
    return () => { resized?.disconnect(); changed?.disconnect(); };
  }, []);
  return <div ref={bar} className={`table-bar chain-bar${folded ? ' folded' : ''}${folded && open ? ' open' : ''}`} role="group" aria-label="Round Table">
    {folded && <span className="chain-fold">{summary}<button className="quiet-button small chain-fold-toggle" aria-expanded={open} aria-label="Round Table steps and controls" title="Round Table steps and controls" onClick={() => setOpen(!open)}><ChevronDown size={16} /></button></span>}
    {children}
  </div>;
}
/** One seat at a hierarchy table, for its bar. */
export interface ChainSeat { id?: string; role: string; /** The agent and model, when the seat's name does not say it. */ detail?: string; name: string; colour: SeatColour; state: string; tokens: number }
export type ChainAction = { action: 'table-plan'; approve: boolean; note: string } | { action: 'table-continue'; skipChallenge?: boolean } | { action: 'table-review-again' } | { action: 'table-rounds'; rounds: number } | { action: 'table-stop' } | { action: 'table-close' } | { action: 'table-waiting'; send: boolean } | { action: 'table-next-drop'; index: number; head: string };
