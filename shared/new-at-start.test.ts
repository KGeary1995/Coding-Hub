import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { missingFrom, NEW_AT_START } from './new-at-start';

const on = (setting: string) => setting === 'watchVideos'; const WATCH = 'watching and listening to videos';
describe('what a run kept through an update of Trace was not given', () => {
  it('goes by the version that started it', () => {
    expect(missingFrom({ trace: '1.101.0', startedAt: '2027-01-05T00:00:00Z' }, on)).toEqual([WATCH]); expect(missingFrom({ trace: '1.99.12' }, on)).toEqual([WATCH]);
    expect(missingFrom({ trace: '1.102.0', startedAt: '2026-12-25T00:00:00Z' }, on)).toEqual([]); expect(missingFrom({ trace: '1.110.0' }, on)).toEqual([]); expect(missingFrom({ trace: '2.0.0' }, on)).toEqual([]);
  });
  it('goes by when it started where no version was noted, and says nothing it cannot know', () => {
    expect(missingFrom({ startedAt: '2026-12-26T02:34:26Z' }, on)).toEqual([WATCH]); expect(missingFrom({ startedAt: '2026-12-26T09:00:00Z' }, on)).toEqual([]);
    expect(missingFrom({}, on)).toEqual([]); expect(missingFrom({ trace: 7, startedAt: null }, on)).toEqual([]); expect(missingFrom({ trace: 'dev', startedAt: 'soon' }, on)).toEqual([]);
  });
  it('says the bot tools are missing only while channel tools are on', () => { expect(missingFrom({ trace: '1.125.2' }, () => true)).toEqual(['messaging your project’s bots']); expect(missingFrom({ trace: '1.125.2' }, on)).toEqual([]); expect(missingFrom({ trace: '1.126.0' }, () => true)).toEqual([]); });
  it('leaves out what the person turned off', () => { expect(missingFrom({ trace: '1.90.0' }, () => false)).toEqual([]); });
  it('has a version, its release and words for each entry', () => { for (const item of NEW_AT_START) { expect(item.version).toMatch(/^\d+\.\d+\.\d+$/); expect(Date.parse(item.released)).not.toBeNaN(); expect(item.what).toMatch(/^[a-z].*[^.]$/); } });
  /**
   * A reminder. When this fails, agents get something as they start that chats already open do not have: add it to
   * NEW_AT_START, with the version it comes out in, then to the list here. Take a removed one out of both.
   */
  it('covers every skill and tool Trace gives an agent as it starts', () => {
    const root = path.join(__dirname, '..'); const names = (file: string) => [...fs.readFileSync(path.join(root, 'electron/services/hub', file), 'utf8').matchAll(/\{ name: '([a-z_]+)', description:/g)].map((match) => match[1]);
    expect(fs.readdirSync(path.join(root, 'skills'), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)).toEqual(['watch-and-listen']);
    // The second list_bots and read_bot are a team lead's, in its own chat. No entry: one kept from before is started again, as its launch stamp is another (BotService.launchStamp).
    expect(names('channel-server.ts')).toEqual(['list_channels', 'read_channel', 'send_to_channel', 'wait_for_channel', 'list_bots', 'message_bot', 'read_bot', 'wait_for_bot', 'list_bots', 'read_bot', 'list_tasks', 'add_task', 'update_task']);
    expect(names('memory-server.ts')).toEqual(['memory_context', 'read_memory', 'write_handoff', 'list_decisions', 'retire_decision', 'list_open_items', 'resolve_open_item']);
  });
});
