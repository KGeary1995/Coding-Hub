import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { givesAway, type Entry } from './fixtures/recorder';

const ROOT = path.join(__dirname, 'fixtures');
const saved = ['claude', 'codex', 'gemini'].flatMap((engine) => fs.readdirSync(path.join(ROOT, engine)).map((file) => `${engine}/${file}`));

it.each(saved)('holds nothing of the computer it was recorded on (%s)', (file) => {
  const text = fs.readFileSync(path.join(ROOT, file), 'utf8'); expect(givesAway((JSON.parse(text) as { entries: Entry[] }).entries, [])).toBeNull();
  // Addresses too, but not the one Git and the agents sign with.
  expect(text.match(/[\w.+-]+@[\w-]+\.[a-z]{2,}/gi) ?? []).toEqual([]);
});
it('finds a home folder and an account name, also when streamed pieces split them', () => {
  const chunk = (text: string): Entry => ({ out: JSON.stringify({ method: 'session/update', params: { update: { content: { type: 'text', text } } } }) });
  expect(givesAway([chunk('See file:///Users/ka'), chunk('ren/plan.md')], [])).toBe('/Users/karen'); expect(givesAway([chunk('C:\\Users\\karen\\plan.md')], [])).not.toBeNull();
  expect(givesAway([chunk('Hello ka'), chunk('ren')], ['karen'])).toBe('karen'); expect(givesAway([chunk('<home>/plan.md, /Users/user/x')], ['karen'])).toBeNull();
});
