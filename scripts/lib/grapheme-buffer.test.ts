import { execFileSync } from 'node:child_process';
import { it } from 'vitest';

// A fresh process per bundle keeps the module cache and the forced Buffer layout out of other tests.
for (const ext of ['js', 'mjs']) it(`loads the grapheme table from a nonzero Buffer offset (.${ext})`, () => {
  execFileSync(process.execPath, ['-e', `
    const assert = require('node:assert/strict');
    const from = Buffer.from;
    let offsetUsed = false;
    Buffer.from = function (value, encoding, ...rest) {
      const bytes = from(value, encoding, ...rest);
      if (encoding !== 'base64') return bytes;
      const slab = Buffer.alloc(bytes.length + 32);
      bytes.copy(slab, 32);
      offsetUsed = true;
      return slab.subarray(32);
    };
    const { UnicodeGraphemesAddon } = require('@xterm/addon-unicode-graphemes/lib/addon-unicode-graphemes.${ext}');
    assert.ok(offsetUsed);
    assert.equal(typeof UnicodeGraphemesAddon, 'function');
  `], { stdio: 'pipe' });
});
