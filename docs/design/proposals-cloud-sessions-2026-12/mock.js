// The mock-up's behaviour. Projects, sessions and replies are made up, and nothing is started, sent or read.
const PROJECTS = ['Coding-Hub', 'Website', 'Recipes'];
const AGENTS = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini' };
const CHANNELS = [
  { id: 'a', project: 'Coding-Hub', engine: 'claude', title: 'Speed up opening long chats', end: 'Working', word: 'working claude' },
  { id: 'claude', cloud: true, project: 'Coding-Hub', engine: 'claude', title: 'Find why the Windows test stops', end: 'Working', word: 'working claude', read: '4:52 PM', site: 'claude.ai' },
  { id: 'b', project: 'Coding-Hub', engine: 'codex', title: 'Review the release notes', end: '6 min' },
  { id: 'codex', cloud: true, project: 'Website', engine: 'codex', title: 'Tidy up the contact page', end: '1 h', read: '3:40 PM', site: 'chatgpt.com' },
  { id: 'd', project: 'Recipes', engine: 'gemini', title: 'Add a shopping list', end: 'yesterday' }];
const OPTIONS = {
  a: ['A: with your channels', '<b>A, my pick.</b> A cloud session sits under its project like any other channel, with a small cloud beside it. You start one from New channel: the last choice, where it works, gains “In the cloud”.'],
  b: ['B: its own page', '<b>B.</b> Cloud sessions get a page of their own in the sidebar. Your channel list stays only what runs on this Mac, but there is one more place to look, and one more way to start work.'] };
const query = new URLSearchParams(location.search);
const state = { option: query.get('v') ?? 'a', view: query.get('view') ?? 'claude', engine: query.get('engine') ?? 'claude', place: query.get('place') ?? 'cloud', project: 'Coding-Hub', checks: 0, sent: [] };
const icon = (name, more = '') => `<svg class="i ${more}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
const safe = (text) => text.replace(/[&<>"]/g, (letter) => `&#${letter.charCodeAt(0)};`);
const now = () => new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
let timer; const say = (text) => { document.getElementById('said').textContent = text; clearTimeout(timer); timer = setTimeout(() => { document.getElementById('said').textContent = ''; }, 5000); };

const row = (item) => `<button class="tr-side-row one" data-view="${item.id}" ${state.view === item.id ? 'aria-current="page"' : ''}>${icon(item.engine, item.engine)}<span class="tr-side-title">${item.title}</span><span class="tr-side-end">${item.cloud && state.option === 'a' ? `${icon('cloud', 'cloud')}<span class="tr-sr-only">In the cloud</span>` : ''}${item.word ? `<span class="tr-side-word ${item.word}">${item.end}</span>` : `<span class="tr-side-when">${item.end}</span>`}</span></button>`;
function side() {
  const here = CHANNELS.find((item) => item.id === state.view)?.cloud || state.view === 'new';
  const page = (name, label, on = false) => `<a href="#" ${on ? 'data-cloud aria-current="page"' : name === 'cloud' ? 'data-cloud' : ''}>${icon(name)}<span>${label}</span></a>`;
  return `<div class="tr-side-top"><a class="tr-wordmark" href="#"><span>Trace</span></a><button class="icon-button" aria-label="Search">${icon('search')}</button><button class="icon-button" aria-label="See all channels at once">${icon('grid')}</button><button class="icon-button" aria-label="Hide the sidebar">${icon('panel')}</button></div>
  <div class="tr-side-new"><button class="tr-side-start" data-new ${state.option === 'a' && state.view === 'new' ? 'aria-current="page"' : ''}>${icon('plus')}<span>New channel</span></button></div>
  <nav class="tr-side-pages" aria-label="Pages">${page('tasks', 'Tasks')}${page('changes', 'Changes')}${page('files', 'Files')}${page('bots', 'Bots')}${state.option === 'b' ? page('cloud', 'Cloud', here) : ''}${page('usage', 'Usage')}${page('history', 'History')}</nav>
  <nav class="tr-side-list" aria-label="Projects and channels"><div class="tr-side-head tr-side-projects"><h2><a href="#">Projects</a></h2><button class="icon-button" aria-label="Open a project folder">${icon('folderPlus')}</button></div>
  ${PROJECTS.map((project) => `<section class="tr-side-group"><div class="tr-side-head"><h3><button class="tr-side-name" aria-expanded="true">${icon('right')}<span>${project}</span></button></h3></div>${CHANNELS.filter((item) => item.project === project && (state.option === 'a' || !item.cloud)).map(row).join('')}</section>`).join('')}</nav>
  <div class="tr-side-foot"><button class="quiet-button">${icon('more')}<span>More</span></button></div>`;
}

const user = (text) => `<div class="chat-message user"><p class="chat-user-text">${safe(text)}</p></div>`;
const reply = (html) => `<div class="chat-message assistant"><div class="chat-markdown">${html}</div></div>`;
const tool = (name, text, end) => `<div class="chat-tool flat"><strong>${name}</strong><span class="chat-tool-summary">${text}</span><span class="chat-tool-state">${end}</span></div>`;
function session(item) {
  const read = item.checkedAt ?? item.read; const claude = item.engine === 'claude';
  const act = (name, label, what, title) => `<button class="quiet-button" data-act="${what}" title="${title}">${icon(name)}${label}</button>`;
  const bar = `<div class="cloud-bar"><div><h1>${item.title}</h1><p>${AGENTS[item.engine]} in the cloud, on ${item.project}. Read at ${read}.</p></div><div class="cloud-acts">${act('refresh', 'Check now', 'check', claude ? 'Read what is new. Uses a little of your Claude plan' : 'Ask Codex how the task is going')}${act('external', `Open on ${item.site}`, 'open', claude ? 'Answer its requests for permission there' : 'See the task there')}${claude ? act('laptop', 'Continue on this Mac', 'here', 'A new chat here, with the conversation so far') : ''}</div></div>`;
  const thread = claude ? `${user('Find out why the Windows desktop test sometimes stops without an error. Do not change anything yet.')}${tool('Bash', 'gh run list --workflow windows-release.yml', 'Done')}${tool('Read', 'scripts/watched-smoke.cjs', 'Done')}${reply('<p>Three of the last twelve runs stopped at the same place: right after the second window opens. I am comparing the logs of a good and a bad run now.</p>')}${state.checks ? `${tool('Bash', 'diff good.log bad.log', 'Done')}${reply('<p>The bad runs never report the window as ready. The good ones do, within two seconds.</p>')}` : ''}${state.sent.map(user).join('')}<p class="chat-working">Still working when last read. Not live: Trace reads it when you open it and when you press Check now.</p>`
    : `${user('Tidy up the contact page: one column on phones, and clearer labels.')}<p class="chat-marker"><span>Finished</span></p><details class="chat-tool" open><summary>${icon('branch')}<strong>Changes</strong><span class="chat-tool-summary">2 files, 31 lines added, 18 removed</span></summary><pre>contact.html\n-  &lt;label&gt;Msg&lt;/label&gt;\n+  &lt;label for="message"&gt;Your message&lt;/label&gt;\n\ncontact.css\n+  @media (max-width: 600px) { .contact { display: block; } }</pre></details><div class="chat-permission-actions"><button class="button primary" data-act="apply">Apply to Website on this Mac</button></div>`;
  const foot = claude ? `<div class="chat-composer"><div class="chat-input-row"><textarea rows="1" aria-label="Message to the cloud session" placeholder="Message the cloud session"></textarea><button class="chat-icon send" data-act="send" aria-label="Send">${icon('send')}</button></div></div>`
    : '<div class="chat-composer"><p class="no-reply">Codex takes no further messages for a cloud task from here. Start a new one, or go on with it on chatgpt.com.</p></div>';
  return `${bar}<div class="chat-view"><div class="chat-thread">${thread}</div>${foot}</div>`;
}

const pick = (name, label, options, chosen, what, more = '') => `<label class="tr-pick">${icon(name, more)}<select aria-label="${label}" data-pick="${what}">${options.map(([value, text]) => `<option value="${value}" ${value === chosen ? 'selected' : ''}>${text}</option>`).join('')}</select></label>`;
const NOTES = {
  claude: 'It works on a copy from GitHub, so changes you have not pushed are not there. It keeps going with this Mac closed. The first time, Claude Code may ask you to trust the folder.',
  codex: 'It works on a copy from GitHub, in the environment you set up on chatgpt.com. It keeps going with this Mac closed.',
  gemini: 'Gemini’s remote agent works only in a terminal, so it opens as a terminal channel. It sees the files of its remote project, not this folder’s.' };
function start() {
  const only = state.option === 'b'; const cloud = only || state.place === 'cloud';
  const picks = [pick('folder', 'Project', PROJECTS.map((name) => [name, name]), state.project, 'project'), pick(state.engine, 'Agent and account', Object.entries(AGENTS), state.engine, 'engine', state.engine),
    cloud ? (state.engine === 'codex' ? pick('panel', 'Codex environment', [['w', 'Environment: website']], 'w', 'environment') : '') : pick('shield', 'What it may do', [['ask', 'Ask first'], ['edits', 'Allow edits']], 'edits', 'level'),
    only ? '' : pick(cloud ? 'cloud' : 'copy', 'Where it works', [['folder', 'Project folder'], ['copy', 'Its own copy'], ['cloud', 'In the cloud']], state.place, 'place')];
  const kinds = only ? '' : `<div class="tr-seg tr-new-kinds" role="radiogroup" aria-label="Kind of channel">${[['chat', 'Chat'], ['shell', 'Terminal'], ['table', 'Round Table']].map(([name, label], index) => `<button role="radio" aria-checked="${index === 0}">${icon(name)}${label}</button>`).join('')}</div>`;
  return `<section class="tr-new"><div class="tr-new-in"><h1>What should it work on?</h1>${kinds}<div class="tr-new-box"><textarea rows="3" aria-label="What should it work on?" placeholder="Describe the job, or paste an error"></textarea><div class="tr-new-foot"><div class="tr-new-picks">${picks.join('')}</div><button class="button primary" data-act="start" ${cloud && state.engine === 'gemini' ? 'disabled' : ''}>Start${icon('up')}</button></div></div>
  ${cloud ? `<p class="cloud-note">${icon('info')}<span>${NOTES[state.engine]}</span></p>${only ? '' : `<div class="tr-new-hint"><button class="quiet-button" data-act="link" style="margin-left:-8px">${icon('link')}Add a session you already started</button></div>`}` : ''}</div></section>`;
}
function stage() {
  const item = CHANNELS.find((channel) => channel.id === state.view);
  if (item && !item.cloud) return `${`<div class="cloud-bar"><div><h1>${item.title}</h1><p>${AGENTS[item.engine]} on this Mac, on ${item.project}.</p></div></div>`}<div class="chat-view"><div class="chat-thread"><div class="chat-empty"><strong>A channel on this Mac</strong><p>Nothing changes here. Open one with a cloud beside it.</p></div></div></div>`;
  const main = item ? session(item) : start();
  if (state.option === 'a') return main;
  return `<div class="cloud-page"><div class="cloud-list"><header><h1>Cloud</h1><button class="button small" data-new-cloud>${icon('plus')}New session</button></header>${PROJECTS.map((project) => { const mine = CHANNELS.filter((channel) => channel.cloud && channel.project === project); return mine.length ? `<h2>${project}</h2>${mine.map(row).join('')}` : ''; }).join('')}<button class="quiet-button" data-act="link">${icon('link')}Add a session you already started</button></div><section>${main}</section></div>`;
}
function draw() {
  const look = (label, view, engine = 'claude') => `<button class="quiet-button small" data-look="${view}" data-engine="${engine}">${label}</button>`;
  document.getElementById('bar').innerHTML = `<div class="tr-seg" role="group" aria-label="Versions">${Object.entries(OPTIONS).map(([id, [label]]) => `<button aria-pressed="${state.option === id}" data-option="${id}">${label}</button>`).join('')}</div><p>${OPTIONS[state.option][1]}</p><div class="looks">Look at: ${look('A Claude session', 'claude')}${look('A Codex task', 'codex')}${look('Starting one', 'new')}${look('Starting one with Codex', 'new', 'codex')}${look('Gemini', 'new', 'gemini')}</div>`;
  document.getElementById('side').innerHTML = side(); document.getElementById('stage').innerHTML = stage();
}
const ACTS = {
  open: () => 'This would open the session in your browser. Requests for permission are answered there, not in Trace.',
  here: () => 'This would open a new chat on this Mac with the conversation so far. It is a copy: the cloud session goes on by itself, and new work here does not go back to it.',
  apply: () => 'This would put the two changed files into the Website folder, for you to look over under Changes.',
  link: () => 'This would ask for the session’s link, copied from claude.ai or chatgpt.com.',
  start: () => (state.option === 'b' || state.place === 'cloud' ? 'This would start the session in the cloud and open it here.' : 'This would start a chat on this Mac, as today.'),
  check: () => { const item = CHANNELS.find((channel) => channel.id === state.view); item.checkedAt = now(); if (item.engine !== 'claude') return 'Read again: the task is finished.'; state.checks += 1; return state.checks === 1 ? 'Read again: one new reply.' : 'Read again: nothing new yet.'; },
  send: () => { const text = document.querySelector('.chat-composer textarea').value.trim(); if (!text) return ''; state.sent.push(text); return 'Sent. Its answer shows the next time the session is read.'; } };
document.addEventListener('click', (event) => {
  const at = event.target.closest('button, a'); if (!at) return; if (at.matches('a')) event.preventDefault();
  const data = at.dataset;
  if (data.option) { state.option = data.option; if (!CHANNELS.find((item) => item.id === state.view)?.cloud && state.view !== 'new') state.view = 'claude'; }
  else if (data.look) Object.assign(state, { view: data.look, engine: data.engine, place: 'cloud', project: data.engine === 'codex' ? 'Website' : 'Coding-Hub' });
  else if ('new' in data) { if (state.option === 'b') return say('In B, New channel stays as it is today, for work on this Mac.'); Object.assign(state, { view: 'new', place: 'folder', engine: 'claude' }); }
  else if ('newCloud' in data) Object.assign(state, { view: 'new', engine: 'claude' });
  else if ('cloud' in data) state.view = 'claude';
  else if (data.view) state.view = data.view;
  else if (data.act) { const text = ACTS[data.act](); if (text) say(text); if (!['check', 'send'].includes(data.act)) return; }
  else return;
  draw(); const thread = document.querySelector('.chat-thread'); if (thread && data.act) thread.scrollTop = thread.scrollHeight;
});
document.addEventListener('change', (event) => { const what = event.target.dataset.pick; if (!['project', 'engine', 'place'].includes(what)) return; const typed = document.querySelector('.tr-new textarea').value; state[what] = event.target.value; draw(); document.querySelector('.tr-new textarea').value = typed; });
document.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.shiftKey && event.target.matches('.chat-composer textarea')) { event.preventDefault(); document.querySelector('[data-act="send"]').click(); } });
draw();
