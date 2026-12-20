// Backport xterm's UnicodeTrie fix (0.5.0-beta.334) until a stable add-on for our xterm includes it.
// Buffer.from(base64) can share a pool. Reading the pool's header instead of the table's can fail at import
// or allocate the wrong number of bytes. Both the host and Vite need the fix on a clean install.
const fs = require('node:fs');
const path = require('node:path');
const manifest = require.resolve('@xterm/addon-unicode-graphemes/package.json');
const { version, main, module: esm } = require(manifest);
const before = 'new DataView(e.buffer)';
const after = 'new DataView(e.buffer,e.byteOffset,e.byteLength)';
for (const entry of [main, esm]) {
  const file = path.resolve(path.dirname(manifest), entry);
  const source = fs.readFileSync(file, 'utf8');
  const original = source.replace(after, before);
  if (version !== '0.4.0' || !original.includes(before) || original.indexOf(before) !== original.lastIndexOf(before)) {
    throw new Error(`Review the grapheme table fix for @xterm/addon-unicode-graphemes ${version} (${entry}).`);
  }
  if (source === original) fs.writeFileSync(file, source.replace(before, after));
}
