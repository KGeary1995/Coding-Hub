const test = require('node:test');
const assert = require('node:assert/strict');
const { covered } = require('./documentation.cjs');

test('a guide or README covers a PR without a description', () => {
  for (const file of ['README.md', 'docs/design/phone.md', 'docs/RELEASE_NOTES.md', 'AGENTS.md']) assert.ok(covered(['app.ts', file], null));
});
test('code alone, template comments and placeholders do not pass', () => {
  for (const text of [null, '', 'Documentation: TODO', 'Documentation: N/A this does not need docs', '<!--\nDocumentation: explain why existing docs still apply\n-->', 'Documentation:\nSome unrelated text on another line', 'The docs are up to date.']) {
    assert.equal(covered(['docs/example.ts', 'README.md.bak', 'scripts/documentation.cjs'], text), false);
  }
});
test('a PR body edit can explain coverage without a commit', () => {
  assert.ok(covered(['src/state.ts'], '## Review\r\nDocumentation: The current guide already describes the unchanged behavior.\r\n'));
});
