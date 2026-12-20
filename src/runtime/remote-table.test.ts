import { describe, expect, it } from 'vitest';
import type { ChatRequest } from '../../shared/chat';
import type { RemoteChannel } from '../../shared/remote';
import { openSimpleTable, type RemoteTableOps } from './remote-table';

const channel = (sessionId: string, engine: RemoteChannel['engine'], extra: Partial<RemoteChannel> = {}): RemoteChannel => ({ sessionId, channel: 1, title: sessionId, engine, runId: `run-${sessionId}`, running: true, attention: null, cols: null, rows: null, chat: true, ...extra }) as RemoteChannel;
/** The computer's list, which gains the other agent's channel as `add` is asked, and runs it once `start` is. */
function fake(lead: RemoteChannel, behave: { adds?: boolean; starts?: boolean } = {}) {
  const list: RemoteChannel[] = [lead]; const calls: string[] = []; const opened: ChatRequest[] = [];
  const ops: RemoteTableOps = {
    channels: () => list,
    add: async (engine, like) => { calls.push(`add ${engine} like ${like}`); if (behave.adds !== false) list.push(channel('other', engine, { runId: null, running: false })); },
    start: async (sessionId) => { calls.push(`start ${sessionId}`); const found = list.find((item) => item.sessionId === sessionId)!; if (behave.starts !== false) Object.assign(found, { runId: 'run-other', running: true }); },
    open: async (request) => { opened.push(request); },
  };
  return { ops, calls, opened };
}
/** No waiting between looks: the list is looked at once, then once more as the last. */
const quickly = async <T,>(find: () => T | undefined | null) => find() ?? null;

describe('a Round Table from a phone or another computer’s tab', () => {
  it('adds the other agent beside the chat, starts it, and opens a two-round table with the chat’s agent driving', async () => {
    const lead = channel('lead', 'claude'); const { ops, calls, opened } = fake(lead);
    expect(await openSimpleTable(lead, ops, quickly)).toBeNull();
    expect(calls).toEqual(['add codex like lead', 'start other']);
    expect(opened).toEqual([{ action: 'table-open', sessionId: 'lead', runId: 'run-lead', partner: { sessionId: 'other', runId: 'run-other' }, driver: 'claude', rounds: 2 }]);
  });
  it('brings Claude Code in beside a Codex chat', async () => {
    const lead = channel('lead', 'codex'); const { ops, calls, opened } = fake(lead);
    expect(await openSimpleTable(lead, ops, quickly)).toBeNull(); expect(calls[0]).toBe('add claude like lead'); expect(opened[0]).toMatchObject({ driver: 'codex' });
  });
  it('says why when it cannot: the chat is not running, the other agent never appears or does not start, or the computer refuses', async () => {
    const stopped = channel('lead', 'claude', { runId: null, running: false }); expect(await openSimpleTable(stopped, fake(stopped).ops, quickly)).toBe('This chat is not running.');
    const lead = channel('lead', 'claude');
    expect(await openSimpleTable(lead, fake(lead, { adds: false }).ops, quickly)).toBe('The other agent’s channel did not appear. Check the computer.');
    const unstarted = fake(lead, { starts: false }); expect(await openSimpleTable(lead, unstarted.ops, quickly)).toBe('Codex did not start. Check its channel.'); expect(unstarted.opened).toEqual([]);
    const refused = fake(lead); refused.ops.add = async () => { throw new Error('Update Trace on the PC to add channels there from here.'); }; expect(await openSimpleTable(lead, refused.ops, quickly)).toBe('Update Trace on the PC to add channels there from here.');
    const gemini = channel('lead', 'gemini'); expect(await openSimpleTable(gemini, fake(gemini).ops, quickly)).toBe('This chat is not running.');
  });
});
