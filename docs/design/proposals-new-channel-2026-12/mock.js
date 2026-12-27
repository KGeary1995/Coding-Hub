// The mock-up's behaviour. Projects and channels are made up, and nothing is started or saved.
const PROJECTS = ['Coding-Hub', 'Website', 'Recipes'];
const CHANNELS = [
  { id: 'a', project: 'Coding-Hub', engine: 'claude', title: 'Speed up opening long chats', end: 'Working', word: 'working claude' },
  { id: 'b', project: 'Coding-Hub', engine: 'codex', title: 'Review the release notes', end: '6 min' },
  { id: 'c', project: 'Website', engine: 'gemini', title: 'Tidy up the contact page', end: '1 h' },
  { id: 'd', project: 'Recipes', engine: 'claude', title: 'Add a shopping list', end: 'yesterday' }];
const AGENTS = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini' };
const OPTIONS = {
  now: ['Today', '<b>Today.</b> Two controls side by side. The button opens the start screen, for a chat. The arrow has terminals, empty chats and Round Table. Which is where is not obvious.'],
  a: ['A: one button', '<b>A, my pick.</b> One button and no arrow. The start screen asks what kind of channel: Chat, Terminal or Round Table. It always opens on Chat, so a new chat takes as many clicks as today. A terminal takes one more. The empty chat goes: you type first.'],
  b: ['B: button opens a menu', '<b>B.</b> One button that opens a menu with everything in it. A terminal takes as many clicks as today. A chat takes one more, unless you use the shortcut. The empty chat goes here too.'],
  c: ['C: joined', '<b>C.</b> The smallest change: the button and the arrow share one outline, and the menu says what it is for. No extra clicks, but still two things to press.'] };
const query = new URLSearchParams(location.search);
const state = { option: query.get('v') ?? 'a', view: query.get('view') ?? 'c', kind: query.get('kind') ?? 'chat', menu: query.has('menu'), project: query.get('project') ?? 'Website', text: '' };
const icon = (name, more = '') => `<svg class="i ${more}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
const mark = (name) => `<span class="ui-avatar small ${name}" aria-hidden="true">${icon(name)}</span>`;
const key = /Mac/.test(navigator.platform) ? '⌘N' : 'Ctrl+N';
let timer; const say = (text) => { document.getElementById('said').textContent = text; clearTimeout(timer); timer = setTimeout(() => { document.getElementById('said').textContent = ''; }, 3500); };

function menu() {
  if (!state.menu) return '';
  const two = (name, label, detail, ways) => `<div class="tr-menu-row" role="group" aria-label="${label}">${mark(name)}<span class="tr-menu-row-label"><span>${label}</span>${detail ? `<small>${detail}</small>` : ''}</span><span class="tr-menu-choices">${ways.map((way) => `<button role="menuitem" data-start="${label}: ${way}">${way}</button>`).join('')}</span></div>`;
  const shell = `<button role="menuitem" data-start="Terminal">${mark('shell')}<span>Terminal</span><small>Your own shell, no agent</small></button>`;
  const table = two('table', 'Round Table', state.option === 'b' ? '' : 'Two or more agents on one question', ['Discuss', 'Plan and build']);
  if (state.option === 'b') return `<div class="tr-menu-list over" role="menu"><div class="menu-head">New channel in ${state.project}</div>
    <button role="menuitem" class="tall" data-go="new">${mark('chat')}<span>Chat<small>Say what you want done</small></span><kbd>${key}</kbd></button><div class="menu-line"></div>
    ${shell}${Object.entries(AGENTS).map(([engine, name]) => `<button role="menuitem" data-start="${name} in a terminal">${mark(engine)}<span>${name}</span><small>In a terminal</small></button>`).join('')}<div class="menu-line"></div>${table}</div>`;
  const head = state.option === 'c' ? `<div class="menu-head">Start another way in ${state.project}</div>` : '';
  return `<div class="tr-menu-list" role="menu">${head}${shell}${Object.entries(AGENTS).map(([engine, name]) => two(engine, name, '', ['Terminal', 'Chat'])).join('')}${table}</div>`;
}
function newButton() {
  const start = (what, more = '') => `<button class="tr-side-start" ${what} title="New channel in ${state.project}" ${state.view === 'new' && !state.menu ? 'aria-current="page"' : ''}>${icon('plus')}<span>New channel</span><kbd aria-hidden="true">${key}</kbd>${more}</button>`;
  if (state.option === 'a') return start('data-go="new"');
  if (state.option === 'b') return start(`data-menu aria-haspopup="menu" aria-expanded="${state.menu}"`) + menu();
  const arrow = (name) => `<button class="${name}" data-menu aria-haspopup="menu" aria-expanded="${state.menu}" aria-label="Other ways to start a channel">${icon('down')}</button>`;
  return (state.option === 'c' ? `<div class="joined">${start('data-go="new"')}${arrow('arrow')}</div>` : start('data-go="new"') + arrow('icon-button')) + menu();
}
function side() {
  const page = (name, label) => `<a href="#" onclick="return false">${icon(name)}<span>${label}</span></a>`;
  return `<div class="tr-side-top"><a class="tr-wordmark" href="#" onclick="return false"><span>Trace</span></a><button class="icon-button" aria-label="Search">${icon('search')}</button><button class="icon-button" aria-label="See all channels at once">${icon('grid')}</button><button class="icon-button" aria-label="Hide the sidebar">${icon('panel')}</button></div>
  <div class="tr-side-new">${newButton()}</div>
  <nav class="tr-side-pages" aria-label="Pages">${page('tasks', 'Tasks')}${page('changes', 'Changes')}${page('files', 'Files')}${page('bots', 'Bots')}${page('usage', 'Usage')}${page('history', 'History')}</nav>
  <nav class="tr-side-list" aria-label="Projects and channels"><div class="tr-side-head tr-side-projects"><h2><a href="#" onclick="return false">Projects</a></h2><button class="icon-button" aria-label="Open a project folder">${icon('folderPlus')}</button></div>
  ${PROJECTS.map((project) => `<section class="tr-side-group"><div class="tr-side-head"><h3><button class="tr-side-name" aria-expanded="true">${icon('right')}<span>${project}</span></button></h3><button class="icon-button" data-project="${project}" aria-label="New channel in ${project}" title="New channel in ${project}">${icon('plus')}</button></div>
    ${CHANNELS.filter((item) => item.project === project).map((item) => `<button class="tr-side-row one" data-view="${item.id}" ${state.view === item.id ? 'aria-current="page"' : ''}>${icon(item.engine, item.engine)}<span class="tr-side-title">${item.title}</span><span class="tr-side-end">${item.word ? `<span class="tr-side-word ${item.word}">${item.end}</span>` : `<span class="tr-side-when">${item.end}</span>`}</span></button>`).join('')}</section>`).join('')}</nav>
  <div class="tr-side-foot"><button class="quiet-button">${icon('more')}<span>More</span></button></div>`;
}
const pick = (name, label, options, chosen, more = '') => `<label class="tr-pick">${icon(name, more)}<select aria-label="${label}" ${label === 'Project' ? 'data-pick' : ''}>${options.map((item) => `<option ${item === chosen ? 'selected' : ''}>${item}</option>`).join('')}</select></label>`;
function stage() {
  const channel = CHANNELS.find((item) => item.id === state.view);
  if (channel) return `<section class="open"><h1>${channel.title}</h1><p>${AGENTS[channel.engine]} in ${channel.project}</p><div>This is an open channel in ${channel.project}. Press New channel at the top left: the new one starts in ${channel.project}. Click a channel of another project and try again.</div></section>`;
  const kinds = state.option !== 'a' ? '' : `<div class="pickrow kinds" role="radiogroup" aria-label="Kind of channel">${[['chat', 'Chat', 'chat'], ['terminal', 'Terminal', 'shell'], ['table', 'Round Table', 'table']].map(([kind, label, name]) => `<button role="radio" aria-checked="${state.kind === kind}" data-kind="${kind}">${icon(name)}${label}</button>`).join('')}</div>`;
  const where = pick('folder', 'Project', PROJECTS, state.project); const place = pick('copy', 'Where it works', ['Project folder', 'Its own copy'], 'Project folder');
  const way = (name, title, text) => `<button data-start="${title}">${mark(name)}<span><strong>${title}</strong><small>${text}</small></span>${icon('right')}</button>`;
  const foot = `<div class="tr-new-foot"><div class="tr-new-picks">${where}</div></div>`;
  if (state.option === 'a' && state.kind === 'terminal') return `<section class="tr-new ${state.option === 'a' ? 'steady' : ''}"><div class="tr-new-in"><h1>Open a terminal</h1>${kinds}<div class="ways">${way('shell', 'Plain terminal', 'Your own shell, no agent')}${Object.entries(AGENTS).map(([engine, name]) => way(engine, name, 'In its own terminal screen')).join('')}${foot}</div><div class="tr-new-hint"><span>One click opens it in ${state.project}.</span></div></div></section>`;
  if (state.option === 'a' && state.kind === 'table') return `<section class="tr-new ${state.option === 'a' ? 'steady' : ''}"><div class="tr-new-in"><h1>Bring agents together</h1>${kinds}<div class="ways">${way('table', 'Discuss', 'The agents talk your question over in rounds, then one makes the changes')}${way('table', 'Plan and build', 'One agent plans, you approve the plan, others build and review it')}${foot}</div><div class="tr-new-hint"><span>Next you choose who takes part, as today.</span></div></div></section>`;
  return `<section class="tr-new ${state.option === 'a' ? 'steady' : ''}"><div class="tr-new-in"><h1>What should it work on?</h1>${kinds}<div class="tr-new-box"><textarea rows="3" aria-label="What should it work on?" placeholder="Describe the job, or paste an error">${state.text}</textarea><div class="tr-new-foot"><div class="tr-new-picks">${where}${pick('claude', 'Agent and account', Object.values(AGENTS), 'Claude Code', 'claude')}${pick('shield', 'What it may do', ['Ask first', 'Allow edits', 'Auto', 'Full access'], 'Allow edits')}${place}</div><button class="icon-button" aria-label="Attach files">${icon('clip')}</button><button class="button primary" data-start="Chat">Start${icon('up')}</button></div></div>
    <div class="tr-new-hint"><span>Enter starts it. Shift+Enter adds a line.</span>${state.option === 'a' ? '' : '<button class="quiet-button" data-start="Terminal">Open a plain terminal instead</button>'}</div></div></section>`;
}
function draw() {
  document.getElementById('bar').innerHTML = `<div class="pickrow" role="group" aria-label="Versions">${Object.entries(OPTIONS).map(([id, [label]]) => `<button aria-pressed="${state.option === id}" data-option="${id}">${label}</button>`).join('')}</div><p>${OPTIONS[state.option][1]}</p>`;
  document.getElementById('side').innerHTML = side(); document.getElementById('stage').innerHTML = stage();
}
const showNew = (project) => { const channel = CHANNELS.find((item) => item.id === state.view); state.project = project ?? channel?.project ?? state.project; state.view = 'new'; state.kind = 'chat'; state.menu = false; draw(); document.querySelector('textarea')?.focus(); };
document.addEventListener('click', (event) => {
  const at = event.target.closest('button'); const data = at?.dataset ?? {};
  if (data.option) Object.assign(state, { option: data.option, menu: false, kind: 'chat' });
  else if ('menu' in data) { const channel = CHANNELS.find((item) => item.id === state.view); if (channel) state.project = channel.project; state.menu = !state.menu; }
  else if (data.go) return showNew(); else if (data.project) return showNew(data.project);
  else if (data.view) Object.assign(state, { view: data.view, menu: false, project: CHANNELS.find((item) => item.id === data.view).project });
  else if (data.kind) state.kind = data.kind;
  else if (data.start) { state.menu = false; say(`${data.start} would open in ${state.project}.`); }
  else if (state.menu && !event.target.closest('.tr-menu-list')) state.menu = false; else return;
  draw();
});
document.addEventListener('change', (event) => { if ('pick' in event.target.dataset) { state.project = event.target.value; draw(); } });
document.addEventListener('input', (event) => { if (event.target.matches('textarea')) state.text = event.target.value; });
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && state.menu) { state.menu = false; draw(); } });
draw();
