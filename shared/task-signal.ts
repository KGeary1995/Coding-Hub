/**
 * How an agent says a task is done: its reply ends with the line TASK COMPLETE, or TASK BLOCKED: <what it needs>. A
 * turn that ends without either is not taken as done: it may have asked a question, or stopped part way.
 */
export type TaskSignal = { kind: 'complete' } | { kind: 'blocked'; reason: string } | null;
export const COMPLETE_LINE = 'TASK COMPLETE';
export const BLOCKED_LINE = 'TASK BLOCKED:';
/** The instruction added to every task sent to an agent. */
export const SIGNAL_INSTRUCTION = `When you are done, list the files you changed and how you checked the result, then end your reply with the line ${COMPLETE_LINE}. If you need me first (a question, an approval, a choice), end with the line ${BLOCKED_LINE} and what you need. Until one of those lines, the task stays open.`;

/**
 * How a task's prompt starts (taskPrompt), which Trace finds it by in a conversation: with the send's own id (a new one
 * each time it is sent), so a task with the same title, or an earlier send of this one, never counts. Tasks sent before
 * ids existed are found by title.
 */
export const promptMark = (task: { title: string; sendId?: string }) => { const line = task.title.trim().replace(/\s*\n\s*/g, ' '); return `Task${task.sendId ? ` ${task.sendId}` : ''}: ${line}${/[.!?]$/.test(line) ? '' : '.'}`; };
/** A message carrying the start of another send's prompt ("Task t-…:" with a different send, or a different title). */
const anotherSend = (text: string, mark: string) => [...text.matchAll(/Task t-[0-9a-f]{8}: /g)].some((found) => !text.startsWith(mark, found.index));
/** A user message after the prompt marked `mark` that is the next task's prompt: its instruction, or another send's id. */
export const nextTaskPrompt = (text: string, mark: string) => text.includes(SIGNAL_INSTRUCTION) || anotherSend(text, mark);
/**
 * The newest reply to this task: only what the agent said after the task's own prompt was sent (its latest copy, if it
 * was sent again). An earlier task's TASK COMPLETE never counts for this one; with no prompt found, there is no reply.
 * It ends where the next task was sent (every task prompt carries SIGNAL_INSTRUCTION), so a later task's TASK COMPLETE
 * never counts for this one either.
 */
export function replyToTask(messages: { role: 'user' | 'assistant'; text: string }[], task: { title: string; sendId?: string }): string | null {
  const mark = promptMark(task); let start = -1;
  messages.forEach((message, index) => { if (message.role === 'user' && message.text.includes(mark)) start = index; });
  if (start < 0) return null;
  // The next task's prompt: its instruction, or its own send id (a transcript can keep only the start of a long prompt).
  const next = messages.findIndex((message, index) => index > start && message.role === 'user' && nextTaskPrompt(message.text, mark));
  const after = messages.slice(start + 1, next < 0 ? undefined : next).filter((message) => message.role === 'assistant' && message.text.trim());
  return after.length ? after[after.length - 1].text : null;
}

/** Tick marks an agent may put beside the signal (with an optional emoji variation selector). */
const TICK = '[\u2705\u2714\u2611]\uFE0F?';
/**
 * The signal on the last non-empty line of a reply, or null: anything after it, such as a question, means it is not the
 * signal. Marks around it are allowed (emphasis, code ticks, a heading, a full stop after the bold, a tick mark), but no
 * words, no question mark after TASK COMPLETE, and no mark that says otherwise (an unticked "[ ]", "~~", a cross).
 */
/**
 * A task's signal as a terminal shows it (Gemini, whose conversation Trace cannot read): after the task's prompt (`mark`),
 * the last line that is the signal alone. The screen goes on below the reply (the input box, the status line), so the
 * reply's last line is not the screen's. A prompt the program wrapped itself is found by its start alone ("Task t-…: ").
 * With no prompt of this task on the screen, the whole screen is read (a long reply scrolled the prompt away, or the
 * agent never showed it), unless another send's prompt is there: then what is on the screen may be that task's.
 */
export function screenSignal(lines: string[], mark: string): string | null {
  const text = lines.join('\n'); const start = /^Task t-[0-9a-f]{8}: /.exec(mark)?.[0]; let at = text.lastIndexOf(mark); let length = mark.length;
  if (at < 0 && start) { at = text.lastIndexOf(start); length = start.length; }
  if (at < 0 && /Task t-[0-9a-f]{8}: /.test(text)) return null;
  const after = (at < 0 ? text : text.slice(at + length)).split('\n');
  // The prompt's own lines ("end with TASK COMPLETE") are sentences, never the signal alone.
  for (let i = after.length - 1; i >= 0; i--) if (taskSignal(after[i])) return after[i];
  return null;
}
export function taskSignal(reply: string): TaskSignal {
  const lines = reply.split(/\r?\n/).map((line) => line.trim().replace(/^[*_`>\s-]+|[*_`\s]+$/g, '')).filter(Boolean).slice(-1);
  for (const line of lines) {
    if (new RegExp(String.raw`^(?:[#>*_\x60\s]|${TICK})*TASK COMPLETE(?:[*_\x60.!…\s]|${TICK})*$`, 'iu').test(line)) return { kind: 'complete' };
    const blocked = new RegExp(String.raw`^(?:[#>*_\x60\s]|${TICK})*TASK BLOCKED:\s*(.*)$`, 'iu').exec(line); if (blocked) return { kind: 'blocked', reason: blocked[1].trim().replace(/^[*_`]+|[*_`]+$/g, '').trim().slice(0, 500) || 'The agent needs you.' };
  }
  return null;
}
