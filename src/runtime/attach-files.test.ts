import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FILE_LIMIT } from '../../shared/attached-files';
import { pathHere, sendFile, takeFiles } from './attach-files';

const file = (name: string, type = '', size = 3) => ({ name, type, size }) as unknown as File;
beforeEach(() => {
  vi.stubGlobal('FileReader', class { result = ''; onload = () => {}; onerror = () => {}; readAsDataURL(item: File) { this.result = item.size ? `data:${item.type};base64,YWJj` : 'data:'; queueMicrotask(() => item.name === 'folder' ? this.onerror() : this.onload()); } });
  // Nothing here can draw a picture of another format.
  vi.stubGlobal('Image', class { onerror = () => {}; set src(_url: string) { queueMicrotask(() => this.onerror()); } });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('files chosen, dropped or pasted into a message', () => {
  it('takes any kind: pictures as pictures, the rest (and a picture Trace cannot draw) by path', async () => {
    const taken = await takeFiles([file('a.png', 'image/png'), file('b.pdf', 'application/pdf'), file('c.heic', 'image/heic'), file('Makefile')], async (item) => `/here/${(item as File).name}`);
    expect(taken).toEqual({ images: [{ mediaType: 'image/png', data: 'YWJj' }], files: ['/here/b.pdf', '/here/c.heic', '/here/Makefile'], problem: '' });
  });
  it('says what could not be taken and keeps the rest, ten at most', async () => {
    expect(await takeFiles([file('bad.zip'), file('good.zip')], async (item) => { if ((item as File).name === 'bad.zip') throw new Error('No room.'); return '/here/good.zip'; })).toEqual({ images: [], files: ['/here/good.zip'], problem: 'No room.' });
    const many = await takeFiles(Array.from({ length: 12 }, (_, index) => file(`${index}.txt`)), async (item) => `/${(item as File).name}`); expect(many.files).toHaveLength(10); expect(many.problem).toContain('up to 10 files');
  });
  it('sends one to the computer that runs the chat, an empty one too, and says why it cannot', async () => {
    const attach = vi.fn(async (name: string) => ({ path: `/kept/${name}` })); expect(await sendFile(file('q3.csv', 'text/csv'), attach)).toBe('/kept/q3.csv'); expect(attach).toHaveBeenCalledWith('q3.csv', 'YWJj');
    await sendFile(file('empty.txt', '', 0), attach); expect(attach).toHaveBeenLastCalledWith('empty.txt', ''); attach.mockClear();
    await expect(sendFile(file('film.mov', 'video/quicktime', FILE_LIMIT + 1), attach)).rejects.toThrow('film.mov is larger than 30 MB'); await expect(sendFile(file('folder'), attach)).rejects.toThrow('zip it first'); expect(attach).not.toHaveBeenCalled();
    // Trace there from before files were taken refuses the request, or answers without a path.
    await expect(sendFile(file('a.txt'), async () => { throw new Error('Invalid chat request. Images must be PNG'); })).rejects.toThrow('Update Trace on that computer'); await expect(sendFile(file('a.txt'), async () => null)).rejects.toThrow('Update Trace on that computer');
    await expect(sendFile(file('a.txt'), async () => { throw new Error('This process has ended.'); })).rejects.toThrow('This process has ended.');
  });
  it('knows where a file on this computer is, unless it is nowhere or its name cannot be written', () => {
    const at = (path: string) => { vi.stubGlobal('window', { codingHub: { pathForFile: () => path } }); return pathHere(file('x')); };
    expect(at('/Users/me/My files/x.pdf')).toBe('/Users/me/My files/x.pdf'); expect(at('')).toBeNull(); expect(at('/odd"name')).toBeNull(); vi.stubGlobal('window', {}); expect(pathHere(file('x'))).toBeNull();
  });
});
