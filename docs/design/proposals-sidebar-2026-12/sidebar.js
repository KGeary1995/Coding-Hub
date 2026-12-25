// The mock-up's behaviour. Conversations are made up; a "reply" is a timer. Nothing is saved.
const PROJECTS = ['Coding-Hub', 'Sightline', 'Ophthalmic Academy', 'RC-referrals'];
const AGENTS = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini' };
const ACCOUNTS = { claude: ['Work', 'Personal'], codex: ['Default', 'Work'], gemini: ['Default'] };
const LEVELS = ['Ask first', 'Allow edits', 'Auto', 'Full access'];
const WORDS = { needs: 'Needs you', working: 'Working', replied: 'Replied', ready: 'Ready', finished: 'Finished' };
const FILES = [['src/components/Sidebar.tsx', 148, 12], ['src/state/projects.ts', 61, 4], ['src/shell.css', 37, 90], ['src/components/Sidebar.test.tsx', 84, 0]];
const start = () => [
  { id: 'c1', project: 'Coding-Hub', engine: 'claude', account: 'Work', level: 'Allow edits', state: 'working', when: 'now', title: 'Speed up opening long chats', changes: 3, msgs: [['you', 'Opening a long chat takes a few seconds. Find out why and fix it.'], ['did', 'Read 14 files and ran the chat tests'], ['agent', 'The whole conversation is drawn at once. I am changing it to draw the newest messages first and the rest as you scroll up.']] },
  { id: 'c2', project: 'Coding-Hub', engine: 'codex', account: 'Default', level: 'Allow edits', state: 'replied', when: '6 min', title: 'Review the release notes', changes: 0, msgs: [['you', 'Read the release notes as a new user. What is unclear?'], ['agent', 'Two things. “Checkpoint” is never explained, and the step to do once after updating is easy to miss. I would move that step to the top.']] },
  { id: 'c3', project: 'Sightline', engine: 'claude', account: 'Personal', level: 'Ask first', state: 'needs', when: '2 min', title: 'Add an export button to reports', changes: 4, ask: 'npm install papaparse', msgs: [['you', 'Add a button that exports the report as a spreadsheet file.'], ['did', 'Read 6 files, changed 4'], ['agent', 'The button is in place. To write the file I would like to add one small package.']] },
  { id: 'c4', project: 'Ophthalmic Academy', engine: 'gemini', account: 'Default', level: 'Allow edits', state: 'ready', when: '1 h', title: 'Tidy up the quiz page layout', changes: 2, msgs: [['you', 'The quiz page feels cramped on a laptop. Give it more room.'], ['agent', 'Done. Questions now sit in one column with the answers below, and the timer stays in view.']] },
  { id: 'f1', project: 'Coding-Hub', engine: 'claude', account: 'Work', level: 'Allow edits', state: 'finished', when: 'yesterday', title: 'Name the account in sign-in errors', changes: 0, msgs: [['you', 'When a sign-in runs out, say which account it was.'], ['agent', 'Sign-in errors now name the account and say where to connect it.']] },
  { id: 'f2', project: 'Coding-Hub', engine: 'gemini', account: 'Default', level: 'Allow edits', state: 'finished', when: 'yesterday', title: 'Check the phone page on a small screen', changes: 0, msgs: [['you', 'Check the phone page at 360 pixels wide.'], ['agent', 'Everything fits. One label wrapped, and I shortened it.']] },
  { id: 'f3', project: 'Sightline', engine: 'codex', account: 'Work', level: 'Allow edits', state: 'finished', when: 'Tuesday', title: 'Fix the date filter', changes: 0, msgs: [['you', 'The date filter skips the last day.'], ['agent', 'Fixed. The last day is now included, and there is a test for it.']] },
];
const fresh = () => ({ all: start(), at: 'new', project: 'Coding-Hub', last: { agent: 'claude·Work', level: 'Allow edits', where: 'here' }, draft: '', drafts: {}, folded: new Set(), tucked: new Set(), by: 'project', panel: false });
let S = fresh(); let made = 0; let undo = null; let toastTimer;
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const icon = (name, more = '') => `<svg class="i ${more}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
const byId = (id) => S.all.find((c) => c.id === id); const narrow = () => matchMedia('(max-width: 860px)').matches;
const stateWord = (c) => `<span class="st ${c.state} ${c.engine}">${WORDS[c.state]}</span>`;

/* ---- the sidebar ---- */
/** `withProject`: under a heading that already says its state, so its line names the project instead. */
function row(c, withProject, sayState = !withProject) {
  const on = [withProject ? c.project : null, `${AGENTS[c.engine]}, ${c.account}`].filter(Boolean).join(' · ');
  return `<button class="row ${['needs', 'replied'].includes(c.state) ? 'unread' : ''}" data-open="${c.id}" ${S.at === c.id ? 'aria-current="page"' : ''} title="${esc(c.title)}">${icon(c.engine, c.engine)}<span class="t">${esc(c.title)}</span><span class="m">${sayState ? stateWord(c) : ''}<span class="on">${esc(on)}</span><span class="w">${esc(c.when)}</span></span></button>`;
}
function projectGroup(name) {
  const own = S.all.filter((c) => c.project === name); const open = !S.folded.has(name); const live = own.filter((c) => c.state !== 'finished' && c.state !== 'needs'); const done = own.filter((c) => c.state === 'finished'); const needs = own.filter((c) => c.state === 'needs').length;
  const working = live.filter((c) => c.state === 'working').length; const note = open ? '' : working ? `<span class="group-note">${working} working</span>` : live.length ? `<span class="group-note">${live.length}</span>` : '';
  return `<section class="group"><div class="group-head"><h2><button class="group-name" data-fold="${esc(name)}" aria-expanded="${open}">${icon('chevron')}<span class="nm">${esc(name)}</span></button></h2>${note}<button class="icon-btn" data-new="${esc(name)}" aria-label="New channel in ${esc(name)}" title="New channel in ${esc(name)}">${icon('plus')}</button></div>${!open ? '' : `${live.map((c) => row(c)).join('')}${!live.length ? `<p class="empty-group">${needs ? 'Waiting for you, above' : 'No open channels'}</p>` : ''}${done.length ? `<button class="tucked" data-tuck="${esc(name)}" aria-expanded="${S.tucked.has(name)}">${S.tucked.has(name) ? 'Hide finished' : `${done.length} finished`}</button>${S.tucked.has(name) ? done.map((c) => row(c)).join('') : ''}` : ''}`}</section>`;
}
function stateGroup(title, list, key) { return list.length ? `<section class="group"><div class="group-head"><h2><button class="group-name" data-fold="${key}" aria-expanded="${!S.folded.has(key)}">${icon('chevron')}<span class="nm">${title}</span></button></h2><span class="group-note">${list.length}</span></div>${S.folded.has(key) ? '' : list.map((c) => row(c, true)).join('')}</section>` : ''; }
function drawSide() {
  const needs = S.all.filter((c) => c.state === 'needs'); const keep = $('.list')?.scrollTop ?? 0; const focus = focusKey();
  const top = needs.length ? `<section class="group"><h2 class="needs-title">Needs you</h2>${needs.map((c) => row(c, true)).join('')}</section>` : '';
  const rest = S.by === 'project' ? PROJECTS.map(projectGroup).join('') : stateGroup('Your turn', S.all.filter((c) => ['replied', 'ready'].includes(c.state)), 'turn') + stateGroup('Working', S.all.filter((c) => c.state === 'working'), 'working') + stateGroup('Finished', S.all.filter((c) => c.state === 'finished'), 'finished');
  $('#side').innerHTML = `<div class="side-top"><span class="brand">Trace</span><button class="icon-btn" data-do="grid" aria-pressed="${S.at === 'grid'}" aria-label="See all channels at once" title="See all channels at once">${icon('grid')}</button><button class="icon-btn" data-do="shut" aria-label="Hide the sidebar" title="Hide the sidebar">${icon('panel')}</button></div>
    <button class="new" data-new="" ${S.at === 'new' ? 'aria-current="page"' : ''}>${icon('plus')}<span>New channel</span><kbd>⌘N</kbd></button>
    <nav class="list" aria-label="Channels">${top}${rest}</nav>
    <div class="side-foot"><button class="foot-btn" data-do="more" aria-haspopup="menu" aria-expanded="false">${icon('more')}More</button><button class="icon-btn" data-do="settings" aria-label="Settings" title="Settings">${icon('settings')}</button></div>`;
  $('.list').scrollTop = keep; if (focus) $(focus)?.focus();
}
/** The sidebar button that had the focus, found again after it is drawn anew. */
function focusKey() { const el = document.activeElement; if (!el || !$('#side').contains(el)) return null; for (const key of ['open', 'fold', 'tuck', 'do', 'new']) if (el.dataset[key] !== undefined) return `#side [data-${key}="${CSS.escape(el.dataset[key])}"]${key === 'new' && !el.dataset.new ? '.new' : ''}`; return null; }

/* ---- the message box ---- */
const pick = (name, label, glyph, options, value, tone = '') => `<label class="pick">${icon(glyph, tone)}<span class="sr">${label}</span><select data-pick="${name}">${options}</select>${icon('chevron', 'down')}</label>`;
const option = (value, text, now) => `<option value="${esc(value)}" ${value === now ? 'selected' : ''}>${esc(text)}</option>`;
function newBox() {
  const [engine] = S.last.agent.split('·');
  return `<div class="box"><label class="sr" for="say">What should it work on?</label><textarea id="say" rows="3" placeholder="Describe the job, or paste an error">${esc(S.draft)}</textarea><div class="foot">
    ${pick('project', 'Project', 'folder', PROJECTS.map((p) => option(p, p, S.project)).join(''))}
    ${pick('agent', 'Agent and account', engine, Object.keys(AGENTS).map((e) => `<optgroup label="${AGENTS[e]}">${ACCOUNTS[e].map((a) => option(`${e}·${a}`, `${AGENTS[e]}, ${a}`, S.last.agent)).join('')}</optgroup>`).join(''), '', engine)}
    ${pick('level', 'What it may do', 'shield', LEVELS.map((l) => option(l, l, S.last.level)).join(''))}
    ${pick('where', 'Where it works', 'copy', option('here', 'In the project folder', S.last.where) + option('copy', 'In its own copy', S.last.where))}
    <span class="gap"></span><button class="btn go" data-do="send" ${S.draft.trim() ? '' : 'disabled'}>Start${icon('send')}</button></div></div>`;
}
const panelButton = () => $('#app').classList.contains('shut') ? `<button class="icon-btn" data-do="shut" aria-label="Show the sidebar" title="Show the sidebar">${icon('panel')}</button>` : '';

/* ---- the main area ---- */
function drawMain(focus) {
  const main = $('#main'); const c = byId(S.at); const wasDown = (() => { const t = $('.thread'); return !t || t.scrollHeight - t.scrollTop - t.clientHeight < 60; })();
  if (S.at === 'new') {
    const done = S.all.filter((x) => x.project === S.project && x.state === 'finished').slice(0, 3);
    main.innerHTML = `${panelButton() ? `<div class="bar">${panelButton()}</div>` : ''}<div class="start"><div><h1>What should it work on?</h1>${newBox()}<div class="hint"><span>Enter starts it. Shift+Enter adds a line.</span><button data-do="terminal">Open a plain terminal instead</button></div>${done.length ? `<section class="recent"><h2>Pick up again in ${esc(S.project)}</h2>${done.map((x) => row(x)).join('')}</section>` : ''}</div></div>`;
  } else if (S.at === 'grid') {
    const live = S.all.filter((x) => x.state !== 'finished').sort((a, b) => (b.state === 'needs') - (a.state === 'needs'));
    main.innerHTML = `<div class="bar">${panelButton()}<div class="who"><h1>All channels</h1><p class="sub">${live.length} open in ${new Set(live.map((x) => x.project)).size} projects</p></div></div><div class="tiles">${live.map((x) => `<button class="tile ${x.state}" data-open="${x.id}"><span class="hd">${icon(x.engine, x.engine)}<span class="t">${esc(x.title)}</span>${stateWord(x)}</span><span class="m">${esc(`${x.project} · ${AGENTS[x.engine]}, ${x.account}`)}</span><span class="last">${x.msgs.slice(-2).map(([who, text]) => `<span class="${who === 'you' ? 'mine' : ''}">${esc(who === 'you' ? `You: ${text}` : text)}</span>`).join('')}${x.state === 'needs' ? `<span class="st needs">Wants to run ${esc(x.ask)}</span>` : ''}</span></button>`).join('')}</div>`;
  } else if (c) {
    const body = c.msgs.map(([who, text]) => who === 'you' ? `<div class="you"><p>${esc(text)}</p></div>` : who === 'did' ? `<p class="did">${icon('check')}${esc(text)}</p>` : `<p class="agent">${esc(text)}</p>`).join('');
    const ask = c.state === 'needs' ? `<section class="ask" aria-label="${AGENTS[c.engine]} asks"><h2>May ${AGENTS[c.engine]} run this command?</h2><code>${esc(c.ask)}</code><div class="acts"><button class="btn" data-do="deny">Don’t run it</button><button class="btn go" data-do="allow">Run it</button></div></section>` : '';
    const busy = c.state === 'working' ? `<p class="busy ${c.engine}">Working…</p>` : '';
    main.innerHTML = `<div class="bar">${panelButton()}${icon(c.engine, c.engine)}<div class="who"><h1>${esc(c.title)}</h1><p class="sub">${esc([c.project, `${AGENTS[c.engine]}, ${c.account}`, c.where === 'copy' ? 'in its own copy' : null].filter(Boolean).join(' · '))}</p></div>
      ${c.changes ? `<button class="btn" data-do="panel" aria-pressed="${S.panel}" aria-label="${c.changes} changed files">${icon('diff')}${c.changes}<span class="lbl">${c.changes === 1 ? 'change' : 'changes'}</span></button>` : ''}
      ${c.state === 'finished' ? '' : `<button class="btn" data-do="finish" aria-label="Mark finished" title="Move it out of the way. A new message brings it back.">${icon('circle')}<span class="lbl">Mark finished</span></button>`}</div>
      <div class="work ${S.panel && c.changes ? 'split' : ''}"><div class="talk"><div class="thread" tabindex="0" aria-label="Conversation">${body}${ask}${busy}</div>
      <div class="dock"><div class="box"><label class="sr" for="say">Message ${AGENTS[c.engine]}</label><textarea id="say" rows="1" placeholder="${c.state === 'finished' ? 'Send a message to bring it back' : `Message ${AGENTS[c.engine]}`}">${esc(S.drafts[c.id] ?? '')}</textarea><div class="foot">${pick('own-level', 'What it may do', 'shield', LEVELS.map((l) => option(l, l, c.level)).join(''))}<span class="gap"></span><button class="btn go" data-do="send" ${(S.drafts[c.id] ?? '').trim() ? '' : 'disabled'}>Send${icon('send')}</button></div></div></div></div>
      ${S.panel && c.changes ? `<aside class="files" aria-label="Changes"><h2>${c.changes} changed ${c.changes === 1 ? 'file' : 'files'}</h2>${FILES.slice(0, c.changes).map(([p, a, d]) => `<div class="file"><span class="p">${p}</span><span class="add">+${a}</span><span class="del">−${d}</span></div>`).join('')}<button class="btn" data-do="review">Review and commit</button></aside>` : ''}</div>`;
    const thread = $('.thread'); if (wasDown || focus) thread.scrollTop = thread.scrollHeight;
  }
  const box = $('#say'); if (box) { grow(box); if (focus && !narrow()) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); } }
}
const grow = (box) => { box.style.height = 'auto'; box.style.height = `${box.scrollHeight}px`; };
function draw(focus) { drawSide(); drawMain(focus); }

/* ---- what the controls do ---- */
function open(id) { S.at = id; S.panel = false; const c = byId(id); if (c?.state === 'replied') c.state = 'ready'; if (narrow()) $('#app').classList.add('shut'); draw(true); }
function reply(id, text) { setTimeout(() => { const c = byId(id); if (!c || c.state !== 'working') return; c.msgs.push(['agent', text]); c.state = S.at === id ? 'ready' : 'replied'; c.when = 'now'; keepTyping(); }, 3200); }
/** Draws again without taking the words, the caret or the focus from someone typing. */
function keepTyping() { const box = document.activeElement?.id === 'say' ? document.activeElement : null; const at = box && [box.selectionStart, box.selectionEnd]; draw(false); if (at) { const now = $('#say'); now?.focus(); now?.setSelectionRange(...at); } }
const titleOf = (text) => { const line = text.trim().split('\n')[0]; return line.length > 52 ? `${line.slice(0, 50).trimEnd()}…` : line; };
function send() {
  const made_up = 'This is a mock-up, so no agent is running. In Trace the reply would appear here as it is written.';
  if (S.at === 'new') { const text = S.draft.trim(); if (!text) return; const [engine, account] = S.last.agent.split('·'); const c = { id: `n${++made}`, project: S.project, engine, account, level: S.last.level, where: S.last.where, state: 'working', when: 'now', title: titleOf(text), changes: 0, msgs: [['you', text]] }; S.all.unshift(c); S.folded.delete(S.project); S.draft = ''; S.at = c.id; draw(true); reply(c.id, made_up); return; }
  const c = byId(S.at); const text = (S.drafts[c.id] ?? '').trim(); if (!text) return; c.msgs.push(['you', text]); S.drafts[c.id] = ''; if (c.state !== 'needs') c.state = 'working'; c.when = 'now'; draw(true); if (c.state === 'working') reply(c.id, made_up);
}
function toast(text, back) { clearTimeout(toastTimer); undo = back ?? null; $('#toast').innerHTML = `<div><span>${esc(text)}</span>${back ? '<button data-do="undo">Undo</button>' : ''}</div>`; toastTimer = setTimeout(() => { $('#toast').innerHTML = ''; }, 5000); }
function closeMenu(back) { const menu = $('.menu'); if (!menu) return; menu.remove(); const button = $('[data-do="more"]'); button?.setAttribute('aria-expanded', 'false'); if (back) button?.focus(); }
function openMenu(button) {
  if ($('.menu')) return closeMenu(true); const items = [['folder', 'Files'], ['tasks', 'Tasks'], ['history', 'Past conversations'], ['usage', 'Usage'], ['phone', 'Phone and assistants'], ['bots', 'Bots']]; const menu = document.createElement('div'); menu.className = 'menu'; menu.setAttribute('role', 'menu');
  menu.innerHTML = `${items.map(([i, t]) => `<button role="menuitem" data-page="${t}">${icon(i)}${t}</button>`).join('')}<p>Pages you never use could be hidden from here.</p>`; document.body.append(menu); const at = button.getBoundingClientRect(); menu.style.left = `${at.left}px`; menu.style.bottom = `${innerHeight - at.top + 6}px`; button.setAttribute('aria-expanded', 'true'); $('button', menu).focus();
}
const DO = {
  send, grid: () => { S.at = S.at === 'grid' ? 'new' : 'grid'; if (narrow()) $('#app').classList.add('shut'); draw(); }, shut: () => { $('#app').classList.toggle('shut'); draw(); $('[data-do="shut"]:not(#side *)')?.focus(); }, panel: () => { S.panel = !S.panel; drawMain(); $('[data-do="panel"]')?.focus(); },
  more: (el) => openMenu(el), settings: () => toast('Settings opens here, as it does now.'), terminal: () => toast('A plain terminal opens here, as it does now.'), review: () => toast('Changes opens here, as it does now.'),
  finish: () => { const c = byId(S.at); const was = c.state; c.state = 'finished'; S.at = 'new'; S.project = c.project; draw(true); toast(`“${c.title}” is finished.`, () => { c.state = was; S.at = c.id; draw(true); }); },
  undo: () => { const back = undo; $('#toast').innerHTML = ''; back?.(); },
  allow: () => { const c = byId(S.at); c.state = 'working'; c.msgs.push(['did', `Ran ${c.ask}`]); draw(true); reply(c.id, 'That worked. The rest is done, and the tests pass.'); }, deny: () => { const c = byId(S.at); c.state = 'ready'; c.msgs.push(['did', `You did not let it run ${c.ask}`], ['agent', 'Understood. Tell me how you would like to do it instead.']); draw(true); },
  // The mock-up's own buttons.
  asks: () => { const c = S.all.find((x) => x.state !== 'needs' && x.state !== 'finished' && x.id !== S.at) ?? S.all.find((x) => x.state !== 'needs' && x.state !== 'finished'); if (!c) return toast('Every open channel already waits for you.'); c.state = 'needs'; c.ask = 'npm run build'; c.when = 'now'; keepTyping(); },
  by: () => { S.by = S.by === 'project' ? 'state' : 'project'; draw(); drawTry(); }, reset: () => { S = fresh(); draw(true); drawTry(); },
};
function drawTry() { $('#try').innerHTML = `<p>Mock-up: made-up conversations, no agents run. These three buttons are not part of Trace.</p><button class="btn" data-do="by">Sort the sidebar by ${S.by === 'project' ? 'state' : 'project'}</button><button class="btn" data-do="asks">Have an agent ask you</button><button class="btn" data-do="reset">Start over</button>`; }

document.addEventListener('click', (event) => {
  const el = event.target.closest('button'); if (!el) { closeMenu(); return; } const d = el.dataset;
  if (d.page) { closeMenu(true); toast(`${d.page} opens here, as it does now.`); return; } if (d.do !== 'more') closeMenu();
  if (el.id === 'scrim') DO.shut(); else if (d.open) open(d.open); else if (d.new !== undefined) { S.project = d.new || byId(S.at)?.project || S.project; open('new'); } else if (d.fold) { S.folded.has(d.fold) ? S.folded.delete(d.fold) : S.folded.add(d.fold); drawSide(); } else if (d.tuck) { S.tucked.has(d.tuck) ? S.tucked.delete(d.tuck) : S.tucked.add(d.tuck); drawSide(); } else if (d.do) DO[d.do]?.(el);
});
document.addEventListener('input', (event) => { if (event.target.id !== 'say') return; const text = event.target.value; if (S.at === 'new') S.draft = text; else S.drafts[S.at] = text; grow(event.target); $('#main [data-do="send"]').disabled = !text.trim(); });
document.addEventListener('change', (event) => { const { pick: name } = event.target.dataset; if (!name) return; const { value } = event.target; if (name === 'project') S.project = value; else if (name === 'own-level') byId(S.at).level = value; else S.last[name] = value; if (name === 'project' || name === 'agent') { drawMain(); $(`[data-pick="${name}"]`).focus(); } });
document.addEventListener('keydown', (event) => {
  if (event.target.id === 'say' && event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); send(); return; }
  const menu = $('.menu'); if (menu && ['Escape', 'ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); if (event.key === 'Escape') return closeMenu(true); const items = [...menu.querySelectorAll('button')]; items[(items.indexOf(document.activeElement) + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus(); return; }
  if (event.key === 'Escape' && narrow() && !$('#app').classList.contains('shut')) DO.shut();
});
if (narrow()) $('#app').classList.add('shut');
draw(true); drawTry();
