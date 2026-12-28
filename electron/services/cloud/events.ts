import type { CloudItem, CloudState } from '../../../shared/cloud-sessions';

/** One page of a session's events, as Claude Code's own tool writes them (events.test.ts has real ones). */
export interface CloudPage { items: CloudItem[]; first?: string; last?: string; more: boolean; state?: CloudState; /** What Claude Code answered to commands, in order, and the commands it has not answered yet. */ changes?: CloudChange[]; waiting?: string[] }
export interface CloudChange { kind: 'model' | 'effort'; value: string; ok: boolean }
const HEAD = /^\[(.+?)(?: (\d{4}-\d\d-\d\d) (\d\d:\d\d) UTC)?\]$/;
const FOOT = /^\[(no )?more pages · first ([\w-]+) · last ([\w-]+)\]$/;
/** Longest text kept of a message, and of what a tool was given or gave back: the rest is on claude.ai. */
export const TEXT_LIMIT = 20_000; export const TOOL_LIMIT = 4_000;
const cut = (text: string, limit: number) => text.length > limit ? `${text.slice(0, limit)}\n… ${(text.length - limit).toLocaleString('en-US')} more characters` : text;
/** Trace's own changes of model and effort go in as these commands: what Claude answers is said, not the command. */
const COMMAND = /^\/(model|effort) (\S+)$/;
/** What Claude Code answers to them (seen with 2.1.358). */
export const MODEL_SET = /^Set model to /; export const EFFORT_SET = /^Set effort level to /; export const MODEL_REFUSED = /^Model '.*' not found/;

/**
 * Reads a page. A block's first line is at the margin, in brackets, and what it holds is indented two spaces, so nothing a
 * session writes can pass for a block. A kind this does not know is shown as Claude Code wrote it. The state is that of
 * the page's end: a turn that ended, else one still going on. An answer to a command names the model in its own way, so it
 * is matched to the command before it; `waiting` are those of the page before.
 */
export function readEvents(output: string, waiting: readonly string[] = []): CloudPage {
  const page: CloudPage = { items: [], more: false }; const blocks: { label: string; at: string | null; body: string[] }[] = [];
  for (const line of output.split(/\r?\n/)) {
    const foot = FOOT.exec(line); if (foot) { page.more = !foot[1]; page.first = foot[2]; page.last = foot[3]; continue; }
    const head = HEAD.exec(line); if (head) { blocks.push({ label: head[1], at: head[2] ? `${head[2]}T${head[3]}:00.000Z` : null, body: [] }); continue; }
    // Before the first block stands the tool's own warning.
    blocks.at(-1)?.body.push(line.startsWith('  ') ? line.slice(2) : line);
  }
  const { items } = page; const open = [...waiting]; const changes: CloudChange[] = [];
  for (const { label, at, body } of blocks) {
    const text = body.join('\n').trim(); const call = /^Claude calls (.+)$/.exec(label);
    if (label === 'no messages on this page') continue;
    if (label === 'turn ended') { page.state = 'done'; continue; }
    if (label === 'turn stopped or failed') { page.state = 'failed'; continue; }
    page.state = 'working';
    if (call) items.push({ kind: 'tool', name: call[1].slice(0, 120), input: cut(text, TOOL_LIMIT), at });
    else if (label === 'tool output' || label === 'tool error') {
      const failed = label === 'tool error' ? { failed: true as const } : {};
      // Calls made together are answered in their order. One whose call is on an earlier page has nothing to join here.
      const call = items.find((item) => item.kind === 'tool' && item.output === undefined);
      if (call?.kind === 'tool') Object.assign(call, { output: cut(text, TOOL_LIMIT), ...failed }); else items.push({ kind: 'tool', name: 'Result', input: '', output: cut(text, TOOL_LIMIT), ...failed, at });
    } else if (label === 'message to Claude') { if (COMMAND.test(text)) open.push(text); else if (text) items.push({ kind: 'user', text: cut(text, TEXT_LIMIT), at }); }
    else if (label === 'Claude') {
      const kind = MODEL_SET.test(text) || MODEL_REFUSED.test(text) ? 'model' : EFFORT_SET.test(text) ? 'effort' : null;
      if (kind) {
        const index = open.findIndex((command) => command.startsWith(`/${kind} `)); if (index >= 0) changes.push({ kind, value: COMMAND.exec(open.splice(index, 1)[0])![2], ok: !MODEL_REFUSED.test(text) });
        items.push({ kind: 'note', text: text.replace(/`/g, '').slice(0, 300), at, ...(MODEL_REFUSED.test(text) ? { failed: true as const } : {}) });
      } else if (text) items.push({ kind: 'assistant', text: cut(text, TEXT_LIMIT), at });
    } else items.push({ kind: 'note', text: cut([label, text].filter(Boolean).join('\n'), TOOL_LIMIT), at });
  }
  return { ...page, ...(changes.length ? { changes } : {}), ...(open.length ? { waiting: open } : {}) };
}

/** Adds a page read later: a result whose call was on the page before joins that call. */
export function joinItems(before: readonly CloudItem[], after: readonly CloudItem[]): CloudItem[] {
  const items = before.map((item) => ({ ...item }));
  for (const item of after) {
    const open = item.kind === 'tool' && item.name === 'Result' && !item.input ? items.find((other) => other.kind === 'tool' && other.output === undefined) : undefined;
    if (open?.kind === 'tool' && item.kind === 'tool') Object.assign(open, { output: item.output, ...(item.failed ? { failed: true as const } : {}) }); else items.push({ ...item });
  }
  return items;
}
