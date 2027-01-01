import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activeTarget, askProjects, connectionProblem, follow, HEAD_START, INPUT_TIMEOUT, makeCopy, startWork, meOn, revive, send, type Target } from './api';

describe('why the phone app cannot connect', () => {
  const host = 'macbook.tail0000.ts.net';
  it('names the computer and its address, and tells a closed Trace from a computer that cannot be reached', () => {
    expect(connectionProblem(Object.assign(new Error('Bad Gateway'), { status: 502 }), 'MacBook', host)).toBe('MacBook (macbook.tail0000.ts.net) is on, but Trace is not open there. Open Trace on that computer, or add this app again from the computer you want.');
    expect(connectionProblem(new TypeError('Failed to fetch'), 'MacBook', host)).toBe('MacBook (macbook.tail0000.ts.net) can’t be reached. It may be asleep or off. Check that it is awake, and that Tailscale is connected on this phone.');
    // The six-second connecting limit ends as an abort, with no status either.
    expect(connectionProblem(new DOMException('Aborted', 'AbortError'), null, host)).toBe('macbook.tail0000.ts.net can’t be reached. It may be asleep or off. Check that it is awake, and that Tailscale is connected on this phone.');
    expect(connectionProblem(Object.assign(new Error('Unknown host.'), { status: 421 }), null, host)).toBe('macbook.tail0000.ts.net did not accept this phone: Unknown host.');
  });
});

describe('the phone talking to its computer', () => {
  beforeEach(() => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } });
    vi.stubGlobal('location', { host: 'pc.tail0000.ts.net' });
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  const until = async (check: () => boolean, what: string, tries = 100) => { for (let i = 0; i < tries && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10)); if (!check()) throw new Error('Timed out waiting for ' + what); };

  it('has no projects from a Trace too old to list them, and says when a computer gave no list', async () => {
    const answers = (status: number, body: unknown = { error: 'No.' }) => vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status })); answers(404); expect(await askProjects()).toEqual([]); answers(200, { projects: [{ directory: '/p', name: 'p', open: true }, { name: 'none' }] }); expect(await askProjects()).toEqual([{ directory: '/p', name: 'p', open: true }]);
    for (const status of [502, 500]) { answers(status); await expect(askProjects()).rejects.toMatchObject({ status }); } vi.stubGlobal('fetch', async () => { throw new TypeError('Failed to fetch'); }); await expect(askProjects()).rejects.toThrow('Failed to fetch');
  });
  it('asks for a copy with the same id until it is made, through a connection lost on the way, and says what the computer refused', async () => {
    const asked: unknown[] = []; const answers = [() => new Response('{"working":true}', { status: 202 }), () => { throw new TypeError('Failed to fetch'); }, () => new Response('{"directory":"/trees/t"}')];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => { asked.push([url, JSON.parse(String(init.body))]); return answers.shift()!(); });
    expect(await makeCopy('one', '/site', undefined, 1)).toEqual({ directory: '/trees/t' }); expect(asked).toEqual(Array.from({ length: 3 }, () => ['/api/worktree', { id: 'one', directory: '/site' }]));
    vi.stubGlobal('fetch', async () => new Response('{"error":"No commit yet."}', { status: 409 })); await expect(makeCopy('one', undefined, undefined, 1)).rejects.toMatchObject({ message: 'No commit yet.', status: 409 });
    let tries = 0; vi.stubGlobal('fetch', async () => { tries++; throw new TypeError('Failed to fetch'); }); await expect(makeCopy('one', undefined, undefined, 1)).rejects.toThrow('Failed to fetch'); expect(tries).toBe(6);
  });
  it('starts the channel on the computer that made its copy, though the phone went over to another', async () => {
    const asked: string[] = []; const pc: Target = { id: 'pc', name: 'PC', base: 'https://pc.tail0000.ts.net', key: () => 'k' }; vi.stubGlobal('fetch', async (url: string) => { asked.push(url); return new Response('{"directory":"/trees/t"}'); });
    const copy = await makeCopy('one', '/site', pc, 1); await startWork({ sessionId: 's', engine: 'codex', directory: copy.directory, text: 'x' }, pc); expect(activeTarget().id).toBeNull(); expect(asked).toEqual(['https://pc.tail0000.ts.net/api/worktree', 'https://pc.tail0000.ts.net/api/channel-start']);
  });
  it('gives up on a key the computer does not take in time, and does not send the keys typed behind it late', async () => {
    const sent: string[] = [];
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
      const data = (JSON.parse(String(init.body)) as { data: string }).data; sent.push(data);
      // The network stalls on the first key: the request neither answers nor fails.
      if (data === 'y') return new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)));
      return Promise.resolve(new Response('{}'));
    });
    vi.useFakeTimers();
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => { const controller = new AbortController(); setTimeout(() => controller.abort(new DOMException('The operation timed out.', 'TimeoutError')), ms); return controller.signal; });
    const results = Promise.allSettled([send('s', 'r', 'y'), send('s', 'r', '\r')]);
    await vi.advanceTimersByTimeAsync(INPUT_TIMEOUT);
    const [first, second] = await results;
    expect(first).toMatchObject({ status: 'rejected', reason: { message: 'The computer did not answer within 8 seconds. Check the channel before typing again: that may not have arrived.' } });
    expect(second).toMatchObject({ status: 'rejected', reason: { message: 'Not sent, because what was typed before it did not get through. Check the channel, then type it again.' } });
    expect(sent).toEqual(['y']);
    // Typed after the failure was shown: sent as usual.
    await send('s', 'r', 'n'); expect(sent).toEqual(['y', 'n']);
  });

  it('asks what it may do of the computer each connection reaches, and drops an answer from one it has left', async () => {
    localStorage.setItem('trace-remote-token', 'home-key');
    localStorage.setItem('trace-remote-computers', JSON.stringify([{ id: 'mac', name: 'MacBook', url: 'https://mac.tail0000.ts.net/', token: 'mac-key' }]));
    const asked: string[] = [];
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      asked.push(`${url} ${new Headers(init.headers).get('Authorization')}`);
      // This app's own computer is off: the phone connects straight to the Mac.
      if (url === '/api/stream') return Promise.reject(new TypeError('Failed to fetch'));
      if (url.endsWith('/api/me')) return Promise.resolve(new Response(JSON.stringify({ id: 'p', name: 'Phone', kind: 'phone', canRun: !url.startsWith('https://mac'), computer: url.startsWith('https://mac') ? 'mac' : 'pc' })));
      return Promise.resolve(new Response(new ReadableStream<Uint8Array>({ start(controller) { init.signal!.addEventListener('abort', () => controller.error(init.signal!.reason)); } })));
    });
    const connected: Target[] = []; const stop = follow(null, () => {}, (value, target) => { if (value) connected.push(target); }, () => {});
    try {
      await until(() => connected.length === 1, 'the connection');
      expect(connected[0].id).toBe('mac');
      expect(await meOn(connected[0])).toEqual({ id: 'p', name: 'Phone', kind: 'phone', canRun: false, computer: 'mac' });
      expect(asked).toContain('https://mac.tail0000.ts.net/api/me Bearer mac-key');
      // An answer from a computer the phone is no longer connected to does not count.
      expect(await meOn({ id: null, name: null, base: '', key: () => 'home-key' })).toBeNull();
    } finally { stop(); }
  });

  it('skips an event the page cannot handle, and replaces a stream gone quiet while the phone slept at once', async () => {
    let opened = 0; const encoder = new TextEncoder();
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
      opened++;
      return Promise.resolve(new Response(new ReadableStream<Uint8Array>({ start(controller) {
        controller.enqueue(encoder.encode('event: me\ndata: {"n":1}\n\nevent: me\ndata: {"n":2}\n\n'));
        init.signal!.addEventListener('abort', () => controller.error(init.signal!.reason));
      } })));
    });
    const seen: number[] = []; const states: boolean[] = [];
    const stop = follow(null, (event) => { const n = (event.data as unknown as { n: number }).n; seen.push(n); if (n === 1) throw new Error('A bug in the page.'); }, (connected) => states.push(connected), () => {});
    try {
      await until(() => seen.length === 2, 'both events');
      expect(seen).toEqual([1, 2]); expect(opened).toBe(1); expect(states).toEqual([true]);
      // Heard from just now: kept.
      revive(); await new Promise((resolve) => setTimeout(resolve, 30)); expect(opened).toBe(1);
      // Silent for longer than allowed: replaced without the usual two-second wait.
      revive(5); await until(() => opened === 2, 'the new stream', 50);
      expect(states).toEqual([true, false, true]);
    } finally { stop(); }
  });

  it('lets only the leading stream choose the computer: a Round Table seat’s stream goes where that one is, and moves with it', async () => {
    localStorage.setItem('trace-remote-token', 'home-key');
    localStorage.setItem('trace-remote-computers', JSON.stringify([{ id: 'mac', name: 'MacBook', url: 'https://mac.tail0000.ts.net/', token: 'mac-key' }]));
    const asked: string[] = []; let homeOff = false; let seatOff = true; const home: ReadableStreamDefaultController<Uint8Array>[] = [];
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      asked.push(url); const mac = url.startsWith('https://mac');
      if (!url.includes('/api/stream')) return Promise.resolve(new Response('{}'));
      if (!mac && (homeOff || (seatOff && url.includes('sessionId=seat')))) return Promise.reject(new TypeError('Failed to fetch'));
      return Promise.resolve(new Response(new ReadableStream<Uint8Array>({ start(controller) { if (!mac) home.push(controller); init.signal!.addEventListener('abort', () => { try { controller.error(init.signal!.reason); } catch { /* Ended already. */ } }); } })));
    });
    const seatOnMac = 'https://mac.tail0000.ts.net/api/stream?sessionId=seat';
    const connected: Target[] = []; const stops = [follow('lead', () => {}, (value, target) => { if (value) connected.push(target); }, () => {})];
    try {
      await until(() => connected.length === 1, 'the leading stream'); expect(connected[0].id).toBeNull();
      // One seat's stream cannot open while the channel's own is live here: it waits and tries here again. Before, it went
      // on to the Mac by itself, and from then on every request (a message, Stop) went there too.
      stops.push(follow('seat', () => {}, () => {}, () => {}, false));
      await until(() => asked.includes('/api/stream?sessionId=seat'), 'the seat’s try'); await new Promise((resolve) => setTimeout(resolve, 50));
      expect(asked).not.toContain(seatOnMac); expect(activeTarget().id).toBeNull();
      // A seat's stream open here, then this computer goes off: the leading stream moves to the Mac, and the seat's follows at once.
      stops.pop()!(); seatOff = false; stops.push(follow('seat', () => {}, () => {}, () => {}, false));
      await until(() => home.length === 2, 'the seat’s stream'); expect(asked).not.toContain(seatOnMac);
      homeOff = true; home[0].error(new TypeError('network error'));
      await until(() => connected.length === 2, 'the move to the Mac'); expect(connected[1].id).toBe('mac'); expect(activeTarget().id).toBe('mac');
      await until(() => asked.includes(seatOnMac), 'the seat’s stream on the Mac');
    } finally { for (const stop of stops) stop(); }
  });

  /** This app's own computer (off: requests to it are left unanswered, as Tailscale leaves them) and a Mac that answers. */
  const twoComputers = () => {
    localStorage.setItem('trace-remote-token', 'home-key');
    localStorage.setItem('trace-remote-computers', JSON.stringify([{ id: 'mac', name: 'MacBook', url: 'https://mac.tail0000.ts.net/', token: 'mac-key' }]));
    const net = { asked: [] as string[], home: 'silent' as 'silent' | 'on' | 'removed' };
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      net.asked.push(url); const signal = init.signal!;
      if (!url.startsWith('https://mac') && net.home !== 'on') return net.home === 'removed' ? Promise.resolve(new Response('{}', { status: 401 })) : new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
      if (!url.includes('/api/stream')) return Promise.resolve(new Response('{}'));
      return Promise.resolve(new Response(new ReadableStream<Uint8Array>({ start(controller) { signal.addEventListener('abort', () => { try { controller.error(signal.reason); } catch { /* Ended already. */ } }); } })));
    });
    return net;
  };

  it('does not wait for a computer that is off: the next one is asked soon after, and first from then on', async () => {
    const net = twoComputers(); vi.useFakeTimers(); const connected: (string | null)[] = [];
    const open = (id: string | null) => follow(id, () => {}, (value, target) => { if (value) connected.push(target.id); }, () => {});
    const first = open(null);
    try { await vi.advanceTimersByTimeAsync(HEAD_START - 1); expect(connected).toEqual([]); await vi.advanceTimersByTimeAsync(1); expect(connected).toEqual(['mac']); } finally { first(); }
    // Opening a channel, or the app again: straight to the Mac, with no wait and nothing asked of the one that is off.
    net.asked.length = 0; const second = open('s1');
    try { await vi.advanceTimersByTimeAsync(0); expect(connected).toEqual(['mac', 'mac']); expect(net.asked).toEqual(['https://mac.tail0000.ts.net/api/stream?sessionId=s1']); } finally { second(); }
  });

  it('goes back to this app’s own computer once it answers, at once, and asks it first again', async () => {
    const net = twoComputers(); vi.useFakeTimers(); const states: string[] = [];
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => new AbortController().signal);
    const stop = follow(null, () => {}, (value, target) => states.push(`${value} ${target.id}`), () => {});
    try {
      await vi.advanceTimersByTimeAsync(HEAD_START); net.home = 'on'; await vi.advanceTimersByTimeAsync(30001);
      expect(states).toEqual(['true mac', 'false mac', 'true null']); expect(activeTarget().id).toBeNull();
      expect(localStorage.getItem('trace-remote-last')).toBe('');
    } finally { stop(); }
  });

  it('asks no other computer once its own says it was removed', async () => {
    const net = twoComputers(); net.home = 'removed'; const removed = vi.fn(); const stop = follow(null, () => {}, () => {}, removed);
    try { await until(() => removed.mock.calls.length > 0, 'the removal'); expect(net.asked.filter((url) => url.startsWith('https://mac'))).toEqual([]); } finally { stop(); }
  });
  it('notices it was removed on this app’s own computer, also while connected to another', async () => {
    const net = twoComputers(); vi.useFakeTimers(); const removed = vi.fn();
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => new AbortController().signal);
    const stop = follow(null, () => {}, () => {}, removed);
    try { await vi.advanceTimersByTimeAsync(HEAD_START); net.home = 'removed'; await vi.advanceTimersByTimeAsync(30000); expect(removed).toHaveBeenCalledTimes(1); expect(localStorage.getItem('trace-remote-token')).toBeNull(); } finally { stop(); }
  });
});
