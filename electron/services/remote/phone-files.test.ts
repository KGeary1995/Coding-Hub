import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { acceptedEncodings, COMPRESSIBLE, phoneFile } from './phone-files';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
function build() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-files-')); roots.push(root); fs.mkdirSync(path.join(root, 'assets'));
  fs.writeFileSync(path.join(root, 'index.html'), '<p>page</p>'); fs.writeFileSync(path.join(root, 'assets', 'app-1.js'), 'plain');
  fs.writeFileSync(path.join(root, 'assets', 'app-1.js.br'), 'brotli copy'); fs.writeFileSync(path.join(root, 'assets', 'app-1.js.gz'), 'gzip copy');
  fs.writeFileSync(path.join(root, 'assets', 'font-1.woff2'), 'font'); fs.writeFileSync(path.join(root, 'assets', 'font-1.woff2.br'), 'never sent');
  return root;
}

describe('the phone app\'s compressed copies (audit A7)', () => {
  it('reads Accept-Encoding: brotli before gzip, nothing refused with q=0, any spacing or case', () => {
    expect(acceptedEncodings('gzip, deflate, br')).toEqual(['br', 'gzip']);
    expect(acceptedEncodings('GZIP;q=0.8,BR;q=1')).toEqual(['br', 'gzip']);
    expect(acceptedEncodings('br;q=0, gzip')).toEqual(['gzip']);
    expect(acceptedEncodings(['deflate', 'gzip'])).toEqual(['gzip']);
    expect(acceptedEncodings('identity')).toEqual([]); expect(acceptedEncodings(undefined)).toEqual([]); expect(acceptedEncodings('')).toEqual([]);
  });

  it('sends the copy the browser takes, falls back to gzip or the plain file, and never compresses fonts', () => {
    const root = build();
    expect(phoneFile(root, '/assets/app-1.js', 'gzip, br')).toMatchObject({ encoding: 'br', immutable: true }); expect(phoneFile(root, '/assets/app-1.js', 'gzip, br')!.body.toString()).toBe('brotli copy');
    expect(phoneFile(root, '/assets/app-1.js', 'gzip')!.body.toString()).toBe('gzip copy');
    expect(phoneFile(root, '/assets/app-1.js')).toMatchObject({ encoding: null }); expect(phoneFile(root, '/assets/app-1.js')!.body.toString()).toBe('plain');
    fs.rmSync(path.join(root, 'assets', 'app-1.js.br')); expect(phoneFile(root, '/assets/app-1.js', 'br, gzip')!.encoding).toBe('gzip');
    expect(phoneFile(root, '/assets/font-1.woff2', 'br')).toMatchObject({ encoding: null }); expect(phoneFile(root, '/', 'br')).toMatchObject({ encoding: null, immutable: false });
    expect(COMPRESSIBLE.test('x.woff2')).toBe(false); expect(COMPRESSIBLE.test('x.css')).toBe(true);
  });

  it('reaches no copy by its own name, and no copy without the file it copies', () => {
    const root = build();
    expect(phoneFile(root, '/assets/app-1.js.br')).toBeNull(); expect(phoneFile(root, '/assets/app-1.js.gz')).toBeNull();
    fs.writeFileSync(path.join(root, 'assets', 'gone-1.js.br'), 'orphan'); expect(phoneFile(root, '/assets/gone-1.js', 'br')).toBeNull();
  });
});
