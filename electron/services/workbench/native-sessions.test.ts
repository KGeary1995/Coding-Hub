import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { NativeSessions } from './native-sessions';
import { chatHistory } from '../chat/transcript';
import type { ClaudeProfiles } from '../cli/claude-profiles';

const roots: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const ID = '01a20440-4ea4-7d00-b793-aeb07a845d01';
/** A rollout as codex-cli 0.174 writes one (session_meta, then the turns), with synthetic text. */
function rollout(cwd: string) {
  const at = '2026-11-22T17:14:13.000Z';
  return [
    { timestamp: at, type: 'session_meta', payload: { id: ID, timestamp: at, cwd, originator: 'codex_cli_rs', cli_version: '0.174.0', source: 'cli', base_instructions: { text: 'synthetic' } } },
    { timestamp: at, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'please rename the zebra helper' }] } },
    { timestamp: at, type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Renamed the zebra helper.' }] } },
  ].map((line) => JSON.stringify(line)).join('\n') + '\n';
}

describe('Codex conversations Codex compressed (.jsonl.zst)', () => {
  it('are listed with their folder, searched, resumed and shown again', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-native-')); roots.push(root);
    const codex = path.join(root, 'codex'); const folder = path.join(codex, 'sessions', '2026', '11', '22'); fs.mkdirSync(folder, { recursive: true }); vi.stubEnv('CODEX_HOME', codex);
    const cwd = path.join(root, 'project'); const file = path.join(folder, `rollout-2026-11-22T09-14-13-${ID}.jsonl.zst`);
    fs.writeFileSync(file, zlib.zstdCompressSync(Buffer.from(rollout(cwd))));
    const sessions = new NativeSessions({ list: () => [], directory: () => '' } as unknown as ClaudeProfiles, [], path.join(root, 'claude'), { list: () => [], file: () => undefined });
    expect(await sessions.list()).toEqual([expect.objectContaining({ id: ID, engine: 'codex', directory: cwd })]);
    expect(sessions.source('codex', ID)).toBe(file);
    expect((await sessions.search('zebra')).results).toEqual([expect.objectContaining({ id: ID })]);
    // Held to the search's size limit once decompressed, though the file itself is smaller.
    expect(await sessions.search('zebra', { results: 50, bytes: fs.statSync(file).size + 1, ms: 8000 })).toMatchObject({ results: [], skipped: 1 });
    expect(chatHistory('codex', file).messages.map((message) => message.role)).toEqual(['user', 'assistant']);
  });
});
