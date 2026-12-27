/**
 * The background runner with real processes (docs/background-runner.md): the runner starts from its kit (its own copy
 * of Electron as Node, its scripts and node-pty, outside the app folder) and starts a real terminal through node-pty.
 * Trace's connection is dropped while the program keeps writing; a new connection lists it, reads its kept output, and
 * stops it. A chat (pipes) keeps its journal, and one Trace's own PtyManager started there is kept through a quit and
 * taken up by a new Trace. With nothing left, the runner leaves by itself.
 */
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { encode, FrameReader, Kind, RUNNER_PROTOCOL } = require('../dist-electron/electron/services/runner/protocol.js');
const { ensureKit, runnerPlace, runnerSecret, startRunner } = require('../dist-electron/electron/services/runner/kit.js');
const { removeFolder } = require('./lib/cleanup.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-runner-smoke-'));
const place = runnerPlace(root); const address = place.address; const secret = runnerSecret(place);
const electron = require('electron');

function connect() {
  return new Promise((resolve, reject) => {
    const socket = net.connect(address); const reader = new FrameReader(); const frames = []; const waiters = [];
    socket.on('data', (chunk) => { frames.push(...reader.push(chunk)); for (const wake of waiters.splice(0)) wake(); });
    socket.once('error', reject);
    socket.once('connect', () => {
      const next = async (kind, test = () => true, timeout = 15000) => {
        const until = Date.now() + timeout;
        for (;;) {
          const index = frames.findIndex((frame) => frame.kind === kind && test(frame));
          if (index >= 0) return frames.splice(index, 1)[0];
          if (Date.now() > until) throw new Error(`No frame of kind ${kind}`);
          await new Promise((wake) => { waiters.push(wake); setTimeout(wake, 100); });
        }
      };
      socket.write(encode(Kind.hello, 0, { version: RUNNER_PROTOCOL, secret }));
      resolve({ socket, next, frames, send: (kind, term, payload) => socket.write(encode(kind, term, payload)) });
    });
  });
}
async function retry(make, timeout = 15000) { const until = Date.now() + timeout; for (;;) { try { return await make(); } catch (error) { if (Date.now() > until) throw error; await new Promise((wake) => setTimeout(wake, 200)); } } }
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const text = (frame) => frame.payload.toString('utf8');

/**
 * A pause (audit finding 8, docs/bots.md section 21.5): two teams' bots each start a run while no Trace is connected; a
 * Trace that connects pauses one team, and only that bot's process stops, answered (`cancel`) once it ended.
 */
async function pauseOneTeam(hello) {
  if (!hello.cancel) throw new Error('The runner does not say cancel in its welcome.');
  const pidFile = (bot) => path.join(root, `${bot}.pid`);
  const row = (bot) => ({ id: `routine-${bot}`, botId: bot, cron: '* * * * *', timezone: 'UTC', checkedAt: new Date(Date.now() - 120000).toISOString(), runsLeft: 5, minutesPerRun: 5,
    spawn: { id: `routine-${bot}`, file: process.execPath, args: ['-e', `require('fs').writeFileSync(${JSON.stringify(pidFile(bot))}, String(process.pid)); setInterval(() => {}, 1000)`], cwd: root, env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' }, cols: 80, rows: 24, pipe: true, stdin: '' } });
  const owner = await connect(); await owner.next(Kind.welcome); owner.send(Kind.routines, 0, { routines: [row('team-a-bot'), row('team-b-bot')] }); owner.send(Kind.fired, 0); await owner.next(Kind.fired); owner.socket.destroy();
  const pidOf = (bot) => { try { return Number(fs.readFileSync(pidFile(bot), 'utf8')); } catch { return 0; } };
  for (const end = Date.now() + 45000; Date.now() < end && !(pidOf('team-a-bot') && pidOf('team-b-bot'));) await new Promise((wake) => setTimeout(wake, 1000));
  const a = pidOf('team-a-bot'); const b = pidOf('team-b-bot'); if (!a || !b || !alive(a) || !alive(b)) throw new Error('The two teams’ routine runs did not start while Trace was away.');
  // Trace connects again and pauses team A: its table has A paused, then it asks for A's run to stop.
  const trace = await connect(); await trace.next(Kind.welcome); trace.send(Kind.routines, 0, { routines: [{ ...row('team-a-bot'), paused: true }, row('team-b-bot')] });
  trace.send(Kind.cancel, 0, { id: 1, stops: [{ botId: 'team-a-bot', note: 'Stopped: its team was paused.' }] });
  const answered = JSON.parse(text(await trace.next(Kind.cancel))); const stopped = answered.id === 1 && Array.isArray(answered.runs) ? answered.runs : [];
  if (stopped.length !== 1 || stopped[0].botId !== 'team-a-bot' || !stopped[0].endedAt || stopped[0].stopped !== 'Stopped: its team was paused.') throw new Error(`The pause was not answered with team A's stopped run: ${JSON.stringify(stopped)}`);
  if (alive(a)) throw new Error('Team A’s run was still running after the runner said it stopped.');
  if (!alive(b)) throw new Error('Pausing team A stopped team B’s run too.');
  // Done: Stop all channels and quit's stop ends B's run; every record is forgotten so the runner can leave when idle.
  trace.send(Kind.routines, 0, { routines: [], stop: true });
  const until = Date.now() + 15000; while (alive(b) && Date.now() < until) await new Promise((wake) => setTimeout(wake, 200));
  trace.send(Kind.fired, 0); const left = JSON.parse(text(await trace.next(Kind.fired))); trace.send(Kind.fired, 0, { forget: left.map((run) => run.id) }); trace.socket.destroy();
  if (alive(b)) throw new Error('Team B’s run did not stop on stop.');
  console.log('a team’s pause stopped only its run the runner started while Trace was away, and the runner said so once it ended');
}

async function keptChat() {
  const { PtyManager } = require('../dist-electron/electron/services/cli/pty-manager.js');
  const { BackgroundRunner } = require('../dist-electron/electron/services/runner/background.js');
  const fixture = path.join(__dirname, 'fixtures', 'claude-stream-fixture.cjs');
  const engine = { info: { engine: 'claude', available: true, executable: 'claude', version: '2.1.296', supportsModel: true, supportsConfig: true, supportsNoDaemon: false, error: null }, executable: { file: process.execPath, prefixArgs: [fixture], extraEnv: {}, displayPath: 'claude' } };
  const request = { sessionId: 'smoke-kept-chat', cwd: root, config: { engine: 'claude', chat: true, model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } }, cols: 80, rows: 24 };
  const trace = () => {
    const held = new BackgroundRunner(root, path.join(__dirname, '..'), electron); const chats = []; const events = [];
    const manager = new PtyManager((_owner, event) => events.push(event), { discover: async () => engine, environment: () => ({ ...process.env }), onChat: (_owner, envelope) => chats.push(envelope.event), chatsHeld: () => true,
      held: { spawn: (...args) => held.spawn(...args), spawnChat: (...args) => held.spawnChat(...args), take: (id) => held.take(id) } });
    return { held, manager, chats, events };
  };
  const until = async (check, what, timeout = 15000) => { const end = Date.now() + timeout; while (!check()) { if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`); await new Promise((wake) => setTimeout(wake, 50)); } };
  const first = trace(); const session = await first.manager.start(1, request);
  first.manager.chat(1, { action: 'send', sessionId: request.sessionId, runId: session.runId, text: 'please write a file', images: [] });
  await until(() => first.chats.some((event) => event.type === 'permission'), 'the approval');
  // Trace quits: the chat is left running in the runner, waiting for its answer.
  await first.manager.dispose(false); first.held.close(); await new Promise((wake) => setTimeout(wake, 1000));
  if (!alive(session.pid)) throw new Error('The kept chat stopped when Trace quit.');
  console.log('a chat started in the runner kept running, its approval open, after Trace quit');

  const second = trace(); const taken = await second.manager.start(1, request);
  if (taken.runId !== session.runId || taken.pid !== session.pid) throw new Error(`The chat was started again instead of taken up: ${JSON.stringify(taken)}`);
  const asked = second.chats.find((event) => event.type === 'permission');
  if (!asked || !second.events.some((event) => event.type === 'attention')) throw new Error(`The approval did not come back: ${JSON.stringify(second.chats)}`);
  if (second.chats.some((event) => event.type === 'notice')) throw new Error(`The chat was not taken up: ${JSON.stringify(second.chats)}`);
  second.manager.chat(1, { action: 'answer', sessionId: request.sessionId, runId: session.runId, requestId: asked.requestId, allow: true });
  await until(() => second.chats.some((event) => event.type === 'done'), 'the reply after the answer');
  if (!second.chats.some((event) => event.type === 'tool-result' && event.text === 'File written.')) throw new Error(`The answer did not reach the program: ${JSON.stringify(second.chats)}`);
  console.log('a new Trace took the chat up from its journal: the approval came back and its answer reached the same program');

  // A chat used all day: far more than the 32 MB its record may hold. Its quiet moments are checkpoints the record starts
  // again from, so the next Trace still takes it up, mid-reply, instead of stopping it.
  const ended = () => second.chats.filter((event) => event.type === 'done').length; const text = 'x'.repeat(190000);
  for (let i = 0; i < 70; i++) { const before = ended(); second.manager.chat(1, { action: 'send', sessionId: request.sessionId, runId: session.runId, text, images: [] }); await until(() => ended() > before, 'a long reply'); }
  second.manager.chat(1, { action: 'send', sessionId: request.sessionId, runId: session.runId, text: 'please write a file', images: [] });
  await until(() => second.chats.filter((event) => event.type === 'permission').length === 1 + 1, 'the approval of the long chat');
  await second.manager.dispose(false); second.held.close(); await new Promise((wake) => setTimeout(wake, 500));
  const third = trace(); const long = await third.manager.start(1, request);
  if (long.runId !== session.runId || long.pid !== session.pid || third.chats.some((event) => event.type === 'notice')) throw new Error(`The long chat was not taken up: ${JSON.stringify(third.chats.filter((event) => event.type === 'notice'))}`);
  const again = third.chats.find((event) => event.type === 'permission'); if (!again) throw new Error('The long chat came back without its approval.');
  third.manager.chat(1, { action: 'answer', sessionId: request.sessionId, runId: session.runId, requestId: again.requestId, allow: true });
  await until(() => third.chats.some((event) => event.type === 'done'), 'the long chat to go on');
  console.log('a chat far past the 32 MB its record may hold was still taken up, its approval open');
  await third.manager.stop(1, { sessionId: request.sessionId, runId: session.runId });
  await until(() => !alive(session.pid), 'the chat to stop');
  third.held.close();
  console.log('Stop ended the kept chat');
}

/**
 * A runner an earlier Trace left (RUNNER_GENERATION): it runs on through the update with its chat, which this Trace takes
 * up from it, while a new chat starts in this Trace's own runner.
 */
async function earlierRunner() {
  const { PtyManager } = require('../dist-electron/electron/services/cli/pty-manager.js');
  const { BackgroundRunner } = require('../dist-electron/electron/services/runner/background.js');
  const fixture = path.join(__dirname, 'fixtures', 'claude-stream-fixture.cjs');
  const engine = { info: { engine: 'claude', available: true, executable: 'claude', version: '2.1.296', supportsModel: true, supportsConfig: true, supportsNoDaemon: false, error: null }, executable: { file: process.execPath, prefixArgs: [fixture], extraEnv: {}, displayPath: 'claude' } };
  const request = (sessionId) => ({ sessionId, cwd: root, config: { engine: 'claude', chat: true, model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } }, cols: 80, rows: 24 });
  const trace = (generation) => {
    const held = new BackgroundRunner(root, path.join(__dirname, '..'), electron, generation); const chats = [];
    const manager = new PtyManager(() => {}, { discover: async () => engine, environment: () => ({ ...process.env }), onChat: (_owner, envelope) => chats.push(envelope.event), chatsHeld: () => true, held: { spawn: (...args) => held.spawn(...args), spawnChat: (...args) => held.spawnChat(...args), take: (id) => held.take(id) } });
    return { held, manager, chats };
  };
  const pidAt = async (generation) => { const socket = net.connect(runnerPlace(root, process.platform, generation).address); const reader = new FrameReader(); try { return await new Promise((resolve, reject) => { socket.once('error', reject); socket.on('data', (chunk) => { for (const frame of reader.push(chunk)) if (frame.kind === Kind.welcome) resolve(JSON.parse(text(frame)).pid); }); socket.once('connect', () => socket.write(encode(Kind.hello, 0, { version: RUNNER_PROTOCOL, secret }))); }); } finally { socket.destroy(); } };
  const before = trace(1); const old = await before.manager.start(1, request('smoke-old'));
  before.manager.chat(1, { action: 'send', sessionId: 'smoke-old', runId: old.runId, text: 'hello', images: [] });
  for (const end = Date.now() + 15000; !before.chats.some((event) => event.type === 'done');) { if (Date.now() > end) throw new Error('The chat in the earlier runner did not reply.'); await new Promise((wake) => setTimeout(wake, 50)); }
  // As a real quit and start: a runner drops what a connection still had on its way once a newer one says hello.
  await before.manager.dispose(false); before.held.close(); await new Promise((wake) => setTimeout(wake, 1000));
  const oldRunner = await pidAt(1); const newRunner = await pidAt(2); if (oldRunner === newRunner) throw new Error('The earlier runner answers at the new one’s address.');
  const now = trace(); if (JSON.stringify(await now.held.kept()) !== '["smoke-old"]') throw new Error(`The earlier runner’s chat was not found: ${JSON.stringify(await now.held.kept())}`);
  const taken = await now.manager.start(1, request('smoke-old')); if (taken.pid !== old.pid || taken.restarted) throw new Error(`The earlier runner’s chat was not taken up: ${JSON.stringify({ taken, why: now.chats.filter((event) => event.type === 'notice') })}`);
  const fresh = await now.manager.start(1, request('smoke-new'));
  // Let go of both first: a connection of the smoke's own takes a runner over from Trace.
  const live = []; for (const generation of [1, 2]) { const client = new (require('../dist-electron/electron/services/runner/client.js').RunnerClient)(runnerPlace(root, process.platform, generation).address, secret); now.held.close(); await client.connect(); live.push((await client.list()).filter((item) => item.exitCode === undefined).map((item) => item.pid)); client.close(); }
  if (JSON.stringify(live) !== JSON.stringify([[old.pid], [fresh.pid]])) throw new Error(`Each chat should be in its own runner: ${JSON.stringify({ live, old: old.pid, fresh: fresh.pid })}`);
  const last = trace(); for (const id of ['smoke-old', 'smoke-new']) { const run = await last.manager.start(1, request(id)); await last.manager.stop(1, { sessionId: id, runId: run.runId }); }
  for (const end = Date.now() + 15000; alive(old.pid) || alive(fresh.pid);) { if (Date.now() > end) throw new Error('A chat outlived Stop.'); await new Promise((wake) => setTimeout(wake, 100)); }
  last.held.close(); process.kill(oldRunner);
  console.log('a runner an earlier Trace left kept its chat, which was taken up from it, and a new chat started in the new runner');
}

(async () => {
  const kit = ensureKit(place, path.join(__dirname, '..'), electron); startRunner(kit, place);
  const first = await retry(connect); const welcome = JSON.parse(text(await first.next(Kind.welcome)));
  // Real paths: on a Mac the temp folder is /var/… for the smoke and /private/var/… for the runner.
  if (fs.realpathSync(welcome.home).toLowerCase() !== fs.realpathSync(kit.folder).toLowerCase()) throw new Error(`The runner runs from ${welcome.home}, not its kit ${kit.folder}.`);
  const runner = { pid: welcome.pid };
  console.log(`the runner runs from its kit (${path.relative(root, kit.folder)})`);
  // A program that writes a line every 300 ms, for about 6 seconds, then waits for input.
  const script = "let n=0;const t=setInterval(()=>{process.stdout.write('tick '+(++n)+'\\r\\n');if(n===20)clearInterval(t)},300);process.stdin.on('data',d=>{if(String(d).includes('bye'))process.exit(7)})";
  first.send(Kind.spawn, 0, { id: 'smoke-run', file: process.execPath, args: ['-e', script], cwd: root, env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' }, cols: 80, rows: 24 });
  const { term, pid } = JSON.parse(text(await first.next(Kind.spawned)));
  await first.next(Kind.output, (frame) => text(frame).includes('tick 1'));
  console.log('runner started a real terminal and passed its output on');

  // Trace goes away: the program keeps running and writing.
  first.socket.destroy(); await new Promise((wake) => setTimeout(wake, 2500));
  if (!alive(pid)) throw new Error('The program stopped when Trace disconnected.');
  const second = await connect(); await second.next(Kind.welcome);
  second.send(Kind.list, 0); const listed = JSON.parse(text(await second.next(Kind.list)));
  if (listed.length !== 1 || listed[0].id !== 'smoke-run' || listed[0].exitCode !== undefined) throw new Error(`Unexpected list: ${JSON.stringify(listed)}`);
  second.send(Kind.tail, term); const tail = text(await second.next(Kind.tail));
  const ticks = (tail.match(/tick \d+/g) ?? []).length;
  if (ticks < 6) throw new Error(`The kept output has only ${ticks} lines: ${JSON.stringify(tail.slice(-200))}`);
  console.log(`a new connection found it running, with ${ticks} lines kept while nobody was connected`);

  second.send(Kind.input, term, 'bye\r');
  const exited = JSON.parse(text(await second.next(Kind.exited, () => true, 20000)));
  if (exited.exitCode !== 7) throw new Error(`Exit code ${exited.exitCode}`);
  console.log('input reached the program and its exit came back');

  // Windows: stopping a channel ends what its program started outside its process tree too (the job helper).
  if (process.platform === 'win32' && fs.existsSync(path.join(kit.folder, 'app', 'dist-electron', 'native', 'trace-jobs.exe'))) {
    const escape = "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'});c.unref();process.stdout.write('CHILD:'+c.pid+'\\r\\n');setInterval(()=>{},1000)";
    second.send(Kind.spawn, 0, { id: 'smoke-escape', file: process.execPath, args: ['-e', escape], cwd: root, env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' }, cols: 80, rows: 24 });
    const started = JSON.parse(text(await second.next(Kind.spawned)));
    const child = Number(/CHILD:(\d+)/.exec(text(await second.next(Kind.output, (frame) => /CHILD:\d+/.test(text(frame)))))[1]);
    second.send(Kind.signal, started.term, { signal: 'stop' }); await second.next(Kind.exited, () => true, 20000);
    const until = Date.now() + 5000; while (alive(child) && Date.now() < until) await new Promise((wake) => setTimeout(wake, 100));
    if (alive(child)) { process.kill(child); throw new Error('A child its program started detached outlived the stopped channel.'); }
    second.send(Kind.forget, started.term);
    console.log('stopping a channel ended a child that had left its process tree (job object)');
  }

  // A chat (1.47.0): a real child with pipes. Its input and output are kept in order in its journal, its stderr apart.
  const echo = "process.stdin.setEncoding('utf8');process.stderr.write('ready\\n');let n=0;process.stdin.on('data',(d)=>{for(const line of d.split('\\n').filter(Boolean)){if(line==='bye')process.exit(5);process.stdout.write(JSON.stringify({n:++n,echo:line})+'\\n');}})";
  second.send(Kind.spawn, 0, { id: 'smoke-chat', file: process.execPath, args: ['-e', echo], cwd: root, env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' }, cols: 80, rows: 24, pipe: true });
  const chat = JSON.parse(text(await second.next(Kind.spawned)));
  if (text(await second.next(Kind.stderr)) !== 'ready\n') throw new Error('The chat\'s stderr did not come back apart.');
  second.send(Kind.input, chat.term, 'one\ntwo\n');
  for (let i = 0; i < 50; i++) { second.send(Kind.journal, chat.term); const frame = await second.next(Kind.journal); const body = frame.payload; if (body.length > 1 && body.includes(Buffer.from('"n":2'))) { if (body[0] !== 0 || body[1] !== 0 || !body.includes(Buffer.from('one\ntwo\n'))) throw new Error('The chat\'s journal is not in order.'); break; } if (i === 49) throw new Error('The chat\'s journal never held its answer.'); await new Promise((wake) => setTimeout(wake, 100)); }
  second.send(Kind.input, chat.term, 'bye\n');
  const chatEnded = JSON.parse(text(await second.next(Kind.exited, () => true, 20000))); if (chatEnded.exitCode !== 5) throw new Error(`The chat exited with ${chatEnded.exitCode}`);
  second.send(Kind.forget, chat.term);
  console.log('a chat ran with pipes: its journal kept both directions in order, and its stderr came back apart');

  // Nothing left to run: once Trace leaves too, the runner goes (idle after 60 s; the smoke forgets and waits).
  second.send(Kind.forget, term); second.socket.destroy();

  // A chat kept through a restart (docs/background-runner.md, section 10): Trace's own PtyManager starts the fixture
  // Claude Code in the runner, asks it to write a file, and quits with the approval open. A new Trace takes the chat up
  // by replaying its journal: the approval is still there, and answering it reaches the same program, which goes on.
  await keptChat();
  await earlierRunner();

  // Bot routines while Trace is away (docs/bots.md, section 4.4): Trace gives a table with a sealed spawn and leaves; the
  // runner's own clock (30 s) runs it with its message on stdin, keeps its output, and gives the record to the next Trace.
  const owner = await connect(); const hello = JSON.parse(text(await owner.next(Kind.welcome)));
  if (!hello.routines || !hello.notices) throw new Error('The runner does not say routines and notices in its welcome.');
  // A stand-in for the bot channel's Discord webhook: the runner posts there that the run ended (section 18.13).
  const posts = []; const hook = http.createServer((request, response) => { let body = ''; request.on('data', (chunk) => { body += chunk; }); request.on('end', () => { posts.push({ url: request.url, ...JSON.parse(body) }); response.writeHead(200, { 'content-type': 'application/json' }); response.end('{}'); }); });
  await new Promise((resolve) => hook.listen(0, '127.0.0.1', resolve));
  const answer = "let d='';process.stdin.setEncoding('utf8');process.stdin.on('data',(c)=>{d+=c});process.stdin.on('end',()=>{process.stdout.write(JSON.stringify({type:'result',is_error:false,result:'heard: '+d.trim()})+'\\n')})";
  owner.send(Kind.routines, 0, { routines: [{ id: 'smoke-routine', botId: 'smoke-bot', cron: '* * * * *', timezone: 'UTC', checkedAt: new Date(Date.now() - 120000).toISOString(), runsLeft: 5, minutesPerRun: 1, notice: { url: `http://127.0.0.1:${hook.address().port}/hook`, done: 'Smoke finished **smoke**.', failed: 'Smoke did not finish **smoke**.' },
    spawn: { id: 'smoke-routine', file: process.execPath, args: ['-e', answer], cwd: root, env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' }, cols: 80, rows: 24, pipe: true, stdin: '[Routine "smoke"] check the board' } }] });
  owner.send(Kind.fired, 0); if (JSON.parse(text(await owner.next(Kind.fired))).length) throw new Error('The runner ran a routine while Trace was connected.');
  owner.socket.destroy();
  // Waited for with no Trace connected: one that is would tell the run itself.
  await retry(async () => { if (!posts.length) throw new Error('The runner posted no notice of the routine it ran.'); }, 45000);
  let fired = [];
  for (const end = Date.now() + 45000; Date.now() < end && !fired.some((run) => run.endedAt);) {
    await new Promise((wake) => setTimeout(wake, 2000));
    const look = await connect(); await look.next(Kind.welcome); look.send(Kind.fired, 0); fired = JSON.parse(text(await look.next(Kind.fired))); look.socket.destroy();
  }
  const ran = fired.find((run) => run.endedAt);
  if (!ran || ran.exitCode !== 0 || !String(ran.output).includes('heard: [Routine \\"smoke\\"] check the board')) throw new Error(`The routine did not run as sealed: ${JSON.stringify(fired)}`);
  if (posts.length !== 1 || posts[0].url !== '/hook?wait=true' || !/^Smoke finished \*\*smoke\*\*\. \(while Trace was closed, \d\d:\d\d\)$/.test(posts[0].content) || ran.notice !== 'sent') throw new Error(`The notice is not as it should be: ${JSON.stringify({ posts, notice: ran.notice })}`);
  hook.close(); hook.closeAllConnections();
  const last = await connect(); await last.next(Kind.welcome); last.send(Kind.fired, 0, { forget: [ran.id] }); last.send(Kind.routines, 0, { routines: [] }); last.send(Kind.fired, 0);
  if (JSON.parse(text(await last.next(Kind.fired))).length) throw new Error('A collected routine run was not forgotten.');
  last.socket.destroy();
  console.log('a bot routine ran in the runner while no Trace was connected, its message on stdin, told Discord’s stand-in once that it ended, and the next Trace collected it');
  await pauseOneTeam(hello);
  const until = Date.now() + 75000; while (alive(runner.pid) && Date.now() < until) await new Promise((wake) => setTimeout(wake, 500));
  if (alive(runner.pid)) throw new Error('The runner did not leave when idle.');
  console.log('the runner left by itself when idle');
  await removeFolder(root);
  console.log('runner smoke passed');
// Exits at once: a connection still open would hold a failed check until its job's time ran out.
})().catch((error) => { console.error(error); process.exit(1); });
