import { CLOUD_REST, type CloudItem, type CloudState } from '../../../shared/cloud-sessions';

/** One page of a session's events, as Claude Code's own tool writes them (events.test.ts has real ones). */
export interface CloudPage { items: CloudItem[]; first?: string; last?: string; more: boolean; state?: CloudState; /** What Claude Code answered to commands, in order, and the commands it has not answered yet. */ changes?: CloudChange[]; waiting?: string[]; /** For the calls still open before this page: their results, in order, and whether their turn ended, so that the rest get none any more. */ answers?: CloudAnswer[]; over?: true; /** The turn of the page before ended before anything else came. */ closed?: true }
interface CloudAnswer { output?: string; failed?: true; together?: true }
export interface CloudChange { kind: 'model' | 'effort'; value: string; ok: boolean }
/** `, start only`: a long event, of which the tool gives no more (seen 2027-01-01). */
const HEAD = /^\[(.+?)(?: (\d{4}-\d\d-\d\d) (\d\d:\d\d) UTC)?(, start only)?\]$/;
const FOOT = /^\[(no )?more pages · first ([\w-]+) · last ([\w-]+)\]$/;
/** The label of such an event when the tool does not say which of the two it is. */
const EITHER = 'tool output or message to Claude';
/** Messages to Claude that the person did not write: Claude Code's own word of a stop, and of a task in the background. A backslash may stand in a tag. */
const STOP = /^\[Request interrupted by user(?: for tool use)?\]$/; const NOTIFIED = /^<\\?task-notification>/; const SUMMARY = /<\\?summary>([^]*?)(?:<\\?\/summary>|$)/; const TASK_ID = /<\\?task-id>\s*([\w-]{1,100})\s*<\\?\/task-id>/;
const STOPPED = 'The turn was stopped.';
/** Longest text kept of a message, and of what a tool was given or gave back: the rest is on claude.ai. */
export const TEXT_LIMIT = 20_000; export const TOOL_LIMIT = 4_000;
const cut = (text: string, limit: number) => text.length > limit ? `${text.slice(0, limit)}\n… ${(text.length - limit).toLocaleString('en-US')} more characters` : text;
/** Trace's own changes of model and effort go in as these commands: what Claude answers is said, not the command. */
const COMMAND = /^\/(model|effort) (\S+)$/;
/** What Claude Code answers to them (seen with 2.1.358). */
export const MODEL_SET = /^Set model to /; export const EFFORT_SET = /^Set effort level to /; export const MODEL_REFUSED = /^Model '.*' not found/;
type Tool = Extract<CloudItem, { kind: 'tool' }>;
/** Whether a call still waits for its result. */
export const isOpen = (item: CloudItem): item is Tool => item.kind === 'tool' && item.output === undefined && !item.ended;
/** Calls made side by side are answered as each is done, not in their order (seen 2027-01-01), and a result names none: which got whose is then a guess, and is said to be one. */
const guess = (items: readonly CloudItem[]) => { for (const item of items) if (isOpen(item)) item.together = true; };
/** Marks where a turn of Claude's ended; the answer to a change of model is a note, and no such turn. */
const close = (item?: CloudItem) => { if (item?.kind === 'assistant' || item?.kind === 'tool') item.last = true; };
const end = (items: readonly CloudItem[]) => { for (const item of items) if (isOpen(item)) item.ended = true; };

/**
 * Reads a page. A block's first line is at the margin, in brackets, and what it holds is indented two spaces, so nothing a
 * session writes can pass for a block. A kind this does not know is shown as Claude Code wrote it. The state is that of
 * the page's end: a turn that ended, else one still going on. An answer to a command names the model in its own way, so it
 * is matched to the command before it; `waiting` are those of the page before, and `calls` how many calls are still open there.
 */
export function readEvents(output: string, waiting: readonly string[] = [], calls = 0): CloudPage {
  const page: CloudPage = { items: [], more: false }; const blocks: { label: string; at: string | null; start: boolean; body: string[] }[] = [];
  for (const line of output.split(/\r?\n/)) {
    const foot = FOOT.exec(line); if (foot) { page.more = !foot[1]; page.first = foot[2]; page.last = foot[3]; continue; }
    const head = HEAD.exec(line); if (head) { blocks.push({ label: head[1], at: head[2] ? `${head[2]}T${head[3]}:00.000Z` : null, start: Boolean(head[4]), body: [] }); continue; }
    // Before the first block stands the tool's own warning.
    blocks.at(-1)?.body.push(line.startsWith('  ') ? line.slice(2) : line);
  }
  const { items } = page; const open = [...waiting]; const changes: CloudChange[] = [];
  // A turn that ended leaves no call open: a later result is for a call of a later turn.
  const over = () => { if (calls > 0) page.over = true; calls = 0; end(items); };
  for (const { label, at, start, body } of blocks) {
    const text = body.join('\n').trim(); const call = /^Claude calls (.+)$/.exec(label); const kept = (limit: number, whole = text) => `${cut(whole, limit)}${start ? `\n${CLOUD_REST}` : ''}`;
    if (label === 'no messages on this page') continue;
    if (label === 'turn ended') { page.state = 'done'; over(); if (items.length) close(items.at(-1)); else page.closed = true; continue; }
    if (label === 'turn stopped or failed') { page.state = 'failed'; over(); continue; }
    page.state = 'working'; const message = label === 'message to Claude' || label === EITHER;
    if (call) items.push({ kind: 'tool', name: call[1].slice(0, 120), input: kept(TOOL_LIMIT), at });
    else if (message && STOP.test(text)) { page.state = 'failed'; over(); items.push({ kind: 'note', text: STOPPED, at }); }
    else if (message && NOTIFIED.test(text)) {
      // Its ID stands before its summary: what comes after may quote another's.
      const task = TASK_ID.exec(text.split(/<\\?summary>/)[0])?.[1]; items.push({ kind: 'note', text: SUMMARY.exec(text)?.[1].replace(/\s+/g, ' ').trim().slice(0, 300) || 'A task in the background sent word.', at, told: true, ...(task ? { task } : {}) });
    }
    else if (label === 'tool output' || label === 'tool error' || (label === EITHER && (calls > 0 || items.some(isOpen)))) {
      const result = { output: kept(TOOL_LIMIT), ...(label === 'tool error' ? { failed: true as const } : {}) };
      // The first open call gets it, those of an earlier page first.
      const together = calls + items.filter(isOpen).length > 1; if (together) guess(items);
      if (calls > 0) { calls--; (page.answers ??= []).push({ ...result, ...(together ? { together: true as const } : {}) }); continue; }
      const call = items.find(isOpen); if (call) Object.assign(call, result); else items.push({ kind: 'tool', name: 'Result', input: '', ...result, at });
    } else if (message) { if (COMMAND.test(text)) open.push(text); else if (text) items.push({ kind: 'user', text: kept(TEXT_LIMIT), at, ...(label === EITHER ? { unsure: true as const } : {}) }); }
    else if (label === 'Claude') {
      const kind = MODEL_SET.test(text) || MODEL_REFUSED.test(text) ? 'model' : EFFORT_SET.test(text) ? 'effort' : null;
      if (kind) {
        const index = open.findIndex((command) => command.startsWith(`/${kind} `)); if (index >= 0) changes.push({ kind, value: COMMAND.exec(open.splice(index, 1)[0])![2], ok: !MODEL_REFUSED.test(text) });
        items.push({ kind: 'note', text: text.replace(/`/g, '').slice(0, 300), at, ...(MODEL_REFUSED.test(text) ? { failed: true as const } : {}) });
      } else if (text) items.push({ kind: 'assistant', text: kept(TEXT_LIMIT), at });
    } else items.push({ kind: 'note', text: kept(TOOL_LIMIT, [label, text].filter(Boolean).join('\n')), at });
  }
  return { ...page, ...(changes.length ? { changes } : {}), ...(open.length ? { waiting: open } : {}) };
}

/**
 * Joins two pages: a result whose call was on the page before goes to that call (`answers`; `over`: what is still open then gets
 * none any more). `after` may also have been read knowing nothing of the calls before it (Show earlier messages), and gave its own
 * calls the results of those: each then moves on by one.
 */
export function joinItems(before: readonly CloudItem[], after: readonly CloudItem[], { answers = [], over = false, closed = false }: Pick<CloudPage, 'answers'> & { over?: boolean; closed?: boolean } = {}): CloudItem[] {
  const items: CloudItem[] = before.map((item) => ({ ...item })); let stopped = false;
  if (closed) close(items.at(-1));
  for (const answer of answers) { if (answer.together) guess(items); const call = items.find(isOpen); if (call) Object.assign(call, answer); }
  for (const item of after) {
    if (item.kind === 'note' && item.text === STOPPED) stopped = true;
    let result: CloudAnswer | null = item.kind === 'tool' ? item.name === 'Result' && !item.input ? { output: item.output, failed: item.failed } : null : item.unsure ? { output: item.text, failed: undefined } : null;
    const first = result && !stopped ? items.findIndex(isOpen) : -1; if (!result || first < 0) { items.push({ ...item }); continue; }
    // From the first open call on, each answered one gives its result to the one before it, and the last takes this one.
    const chain = items.slice(first).filter((other, at): other is Tool => other.kind === 'tool' && (at === 0 || other.output !== undefined));
    if (chain.length > 1 || items.filter(isOpen).length > 1) { guess(items); for (const call of chain) call.together = true; }
    for (const call of chain.reverse()) { const had = { output: call.output, failed: call.failed }; call.output = result.output; if (result.failed) call.failed = true; else delete call.failed; result = had; }
  }
  if (over || stopped) end(items.slice(0, before.length)); return items;
}
