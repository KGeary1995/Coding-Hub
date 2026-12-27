// The mock-up's behaviour. Every number is made up and moves by chance; nothing here reads this computer.
const OPTIONS = {
  a: ['A: graphs', '<b>A, my pick.</b> One line says whether the computer is fine, then four live graphs, then what is using the memory and what you can stop.'],
  b: ['B: answer first', '<b>B.</b> Leads with what fills the memory and what you can stop. One graph, and the other readings are plain numbers.'] };
const query = new URLSearchParams(location.search);
const state = { option: query.get('v') ?? 'a', computer: query.get('on') ?? 'mac', mood: query.get('mood') ?? 'fine', range: 'live', stopped: new Set() };
const icon = (name, more = '') => `<svg class="i ${more}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
const mark = (name, glyph = name) => `<span class="ui-avatar small ${name}" aria-hidden="true">${icon(glyph)}</span>`;
let timer; const say = (text) => { document.getElementById('said').textContent = text; clearTimeout(timer); timer = setTimeout(() => { document.getElementById('said').textContent = ''; }, 4000); };
const COLORS = { claude: 'var(--tr-ch-claude)', codex: 'var(--tr-ch-codex)', gemini: 'var(--tr-ch-gemini)', model: 'var(--tr-ch-planner)', trace: '#b9c6de', other: '#66758f', free: 'transparent' };
const NAMES = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini', model: 'Local model', trace: 'Trace itself', other: 'Other apps and the system', free: 'Free' };
/** What runs, in GB. Tight: more of everything. */
function users() {
  const tight = state.mood === 'tight'; const pc = state.computer === 'pc';
  return [
    { id: 'a', kind: 'claude', name: 'Speed up opening long chats', at: 'Claude Code in Coding-Hub', now: 'Working', gb: tight ? 1.9 : .9, cpu: 14 },
    { id: 'b', kind: 'codex', name: 'Review the release notes', at: 'Codex in Coding-Hub', now: 'Idle for 40 min', idle: true, gb: tight ? 1.2 : .5, cpu: .3 },
    { id: 'c', kind: 'gemini', name: 'Tidy up the contact page', at: 'Gemini in Website', now: 'Idle for 1 h', idle: true, gb: tight ? .9 : .4, cpu: .2 },
    ...(pc ? [{ id: 'm', kind: 'model', name: 'A model run by Strata', at: 'On this computer', now: 'Loaded', gb: tight ? 6.1 : 2.2, cpu: 3 }] : []),
    { id: 't', kind: 'trace', name: 'Trace itself', at: 'Its window and background work', now: '', gb: .7, cpu: 2 },
    { id: 'o', kind: 'other', name: 'Other apps and the system', at: 'Everything outside Trace', now: '', gb: pc ? (tight ? 18.2 : 9.4) : (tight ? 10 : 6.6), cpu: 9 },
  ].filter((user) => !state.stopped.has(user.id));
}
const total = () => state.computer === 'pc' ? 32 : 16;
const POINTS = 60; let lines; let wobble;
const near = (value, by) => value + (Math.random() - .5) * by;
const target = () => { const tight = state.mood === 'tight'; const pc = state.computer === 'pc'; return { memory: users().reduce((sum, user) => sum + user.gb, 0), cpu: tight ? 71 : 26, gpu: tight ? 63 : 18, vram: pc ? (tight ? 11.2 : 5.4) : (tight ? 2.1 : .9) }; };
function restart() { const aim = target(); wobble = Object.fromEntries(users().map((user) => [user.id, user.gb])); lines = Object.fromEntries(Object.entries(aim).map(([key, value]) => { let at = value; return [key, Array.from({ length: POINTS }, () => (at = near(at + (value - at) * .3, value * (key === 'cpu' || key === 'gpu' ? .5 : .03))))]; })); }
function step() { const aim = target(); for (const [key, list] of Object.entries(lines)) { const last = list.at(-1); list.push(Math.max(0, near(last + (aim[key] - last) * .3, aim[key] * (key === 'cpu' || key === 'gpu' ? .5 : .03)))); list.shift(); } for (const user of users()) wobble[user.id] = near(user.gb, user.gb * .04); lines.memory[POINTS - 1] = sum(); }
const sum = () => users().reduce((all, user) => all + (wobble[user.id] ?? user.gb), 0);
const gb = (value) => value < .95 ? `${Math.round(value * 1000 / 10) * 10} MB` : `${value.toFixed(1)} GB`;
const cards = () => { const pc = state.computer === 'pc'; const last = (key) => lines[key].at(-1); const tight = state.mood === 'tight'; return {
  memory: { label: 'Memory (RAM)', icon: 'memory', max: total(), value: gb(last('memory')), more: `of ${total()} GB. ${tight ? (pc ? '4.1' : '3.4') : (pc ? '0' : '0.4')} GB moved to disk${tight ? ', which slows everything' : ''}`, say: gb },
  cpu: { label: 'Processor', icon: 'cpu', max: 100, value: `${Math.round(last('cpu'))}%`, more: `${pc ? '16' : '10'} cores. Trace and its channels use ${tight ? '31' : '9'}%`, say: (v) => `${Math.round(v)}%` },
  gpu: { label: 'Graphics', icon: 'gpu', max: 100, value: `${Math.round(last('gpu'))}%`, more: pc ? `Graphics card at ${tight ? '78' : '46'} °C` : 'Heat: normal', say: (v) => `${Math.round(v)}%` },
  vram: { label: 'Graphics memory (VRAM)', icon: 'gpu', max: pc ? 12 : total(), value: gb(last('vram')), more: pc ? 'of 12 GB on the graphics card' : 'Shared with RAM: a Mac has no separate graphics memory', say: gb } }; };
const AGO = { live: [2, 'seconds'], hour: [1, 'minutes'], day: [24, 'minutes'] };
function plot(key) {
  const card = cards()[key]; const y = (v) => 100 - Math.min(100, v / card.max * 100); const points = lines[key].map((v, i) => `${(i / (POINTS - 1) * 600).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  return `<svg viewBox="0 0 600 100" preserveAspectRatio="none" role="img" aria-label="${card.label}: now ${card.value}">${[0, 50, 100].map((at) => `<line class="grid" x1="0" x2="600" y1="${at}" y2="${at}"/>`).join('')}<polygon class="area" points="0,100 ${points} 600,100"/><polyline class="line" points="${points}"/></svg>`;
}
const box = (key) => { const card = cards()[key]; return `<section class="box"><div class="box-top">${icon(card.icon)}<span>${card.label}</span><b data-value="${key}">${card.value}</b></div><div class="plot" data-plot="${key}">${plot(key)}</div><small data-more="${key}">${card.more}</small></section>`; };
const ranges = () => `<div class="tr-seg" role="group" aria-label="Time shown">${[['live', '2 minutes'], ['hour', '1 hour'], ['day', 'Today']].map(([id, label]) => `<button aria-pressed="${state.range === id}" data-range="${id}">${label}</button>`).join('')}</div>`;
function parts() { const all = {}; for (const user of users()) all[user.kind] = (all[user.kind] ?? 0) + wobble[user.id]; all.free = Math.max(0, total() - sum()); return Object.entries(all); }
const fillBar = () => `<div class="fill" role="img" aria-label="${parts().map(([kind, size]) => `${NAMES[kind]} ${gb(size)}`).join(', ')}">${parts().map(([kind, size]) => `<i class="${kind}" style="--c:${COLORS[kind]};flex:${size.toFixed(3)} 1 0" title="${NAMES[kind]}: ${gb(size)}, ${Math.round(size / total() * 100)}%"></i>`).join('')}</div>`;
const legend = () => `<ul class="legend">${parts().map(([kind, size]) => `<li><i class="${kind}" style="--c:${COLORS[kind]}"></i>${NAMES[kind]} <b>${gb(size)}</b></li>`).join('')}</ul>`;
const table = () => `<table class="who"><thead><tr><th>What is running</th><th class="n">Memory</th><th class="n">Processor</th><th></th></tr></thead><tbody>${users().sort((a, b) => (a.kind === 'other') - (b.kind === 'other') || b.gb - a.gb).map((user) => `<tr><td><span>${mark(user.kind === 'trace' ? 'health' : user.kind === 'other' ? 'grid' : user.kind, user.kind === 'model' ? 'brain' : user.kind === 'trace' ? 'health' : user.kind === 'other' ? 'grid' : user.kind)}<span><strong>${user.name}</strong><small>${user.at}${user.now ? ` · ${user.now}` : ''}</small></span></span></td><td class="n" data-gb="${user.id}">${gb(wobble[user.id])}</td><td class="n">${user.cpu}%</td><td class="act">${'abc'.includes(user.id) ? `<button class="button small" data-stop="${user.id}">Stop</button>` : ''}</td></tr>`).join('')}</tbody></table>`;
const freezes = () => `<section class="block"><div class="block-head"><h2>Trace stopped responding</h2><small>${state.mood === 'tight' ? '3 times today, 2 while memory was full' : 'Not today'}</small></div>${state.mood === 'tight' ? '<ul class="freezes"><li><time>10:45 AM</time>2.8 seconds, memory was full</li><li><time>10:39 AM</time>0.6 seconds, memory was full</li><li><time>8:12 AM</time>0.3 seconds</li></ul>' : ''}</section>`;
function verdict(big) {
  const what = state.computer === 'pc' ? 'This PC' : 'This Mac'; const idle = users().filter((user) => user.idle); const tight = sum() / total() > .85;
  const text = !tight ? [`${what} has room to spare`, `${gb(total() - sum())} of memory is free. You could open several more channels.`]
    : [`${what} is almost out of memory`, idle.length ? `Stopping ${idle.length === 1 ? 'the idle channel' : `the ${idle.length} idle channels`} frees about ${gb(idle.reduce((all, user) => all + user.gb, 0))}. Their chats stay, and you can go on with them later.` : 'What is left is in use. Close other apps, or wait for a channel to finish.'];
  return `<div class="verdict ${tight ? 'tight' : ''} ${big ? 'big' : ''}">${icon(tight ? 'warn' : 'ok')}<div><strong>${text[0]}</strong><p>${text[1]}</p></div>${tight && idle.length ? `<button class="button primary" data-stop="idle">Stop ${idle.length === 1 ? 'it' : `these ${idle.length}`}</button>` : ''}</div>`;
}
function stage() {
  const pc = state.computer === 'pc'; const tight = state.mood === 'tight'; const head = `<header class="ui-page-head"><span class="ui-page-icon">${icon('health')}</span><div><h1>System health</h1><p>What this computer is using right now, and what is using it. Updates every 2 seconds while this page is open.</p></div></header>`;
  const by = `<section class="block"><div class="block-head"><h2>What fills the memory</h2><small>Amounts per channel are close, not exact</small></div><div id="fill">${fillBar()}${legend()}</div></section>`;
  const list = `<section class="block">${table()}</section>`;
  if (state.option === 'a') return `<div class="page">${head}<div id="verdict">${verdict(false)}</div><div class="range"><h2>Live readings</h2>${ranges()}</div><div class="charts">${['memory', 'vram', 'cpu', 'gpu'].map(box).join('')}</div>${by}${list}${freezes()}</div>`;
  const fact = (label, key, more) => `<div><span>${label}</span><b data-value="${key}">${cards()[key]?.value ?? key}</b><small>${more}</small></div>`;
  return `<div class="page">${head}<div id="verdict">${verdict(true)}</div><div id="fill">${fillBar()}${legend()}</div>${list}
    <div class="facts">${fact('Processor', 'cpu', cards().cpu.more.split('. ')[0])}${fact('Graphics', 'gpu', cards().gpu.more)}${fact('Graphics memory (VRAM)', 'vram', pc ? 'of 12 GB' : 'Shared with RAM on a Mac')}<div><span>Disk space free</span><b>${pc ? '812 GB' : tight ? '41 GB' : '188 GB'}</b><small>${pc ? 'of 2 TB' : 'of 494 GB'}</small></div></div>
    <div class="range"><h2>Memory over time</h2>${ranges()}</div>${box('memory')}${freezes()}</div>`;
}
function side() {
  const tight = sum() / total() > .85; const page = (name, label, more = '') => `<a href="#" onclick="return false" ${more}>${icon(name)}<span>${label}</span></a>`;
  const row = (id, engine, title, end) => `<button class="tr-side-row one">${icon(engine, engine)}<span class="tr-side-title">${title}</span><span class="tr-side-end"><span class="tr-side-when">${state.stopped.has(id) ? 'stopped' : end}</span></span></button>`;
  return `<div class="tr-side-top"><a class="tr-wordmark" href="#" onclick="return false"><span>Trace</span></a><button class="icon-button" aria-label="Search">${icon('search')}</button><button class="icon-button" aria-label="See all channels at once">${icon('grid')}</button><button class="icon-button" aria-label="Hide the sidebar">${icon('panel')}</button></div>
  <div class="tr-side-new"><button class="tr-side-start">${icon('plus')}<span>New channel</span></button></div>
  <nav class="tr-side-pages" aria-label="Pages">${page('tasks', 'Tasks')}${page('changes', 'Changes')}${page('files', 'Files')}${page('bots', 'Bots')}${page('usage', 'Usage')}${page('history', 'History')}<a href="#" class="wide" onclick="return false" aria-current="page">${icon('health')}<span>System health</span>${tight ? `<span class="sideword">${icon('warn')}Low memory</span>` : ''}</a></nav>
  <nav class="tr-side-list" aria-label="Projects and channels"><section class="tr-side-group"><div class="tr-side-head"><h3><button class="tr-side-name">${icon('right')}<span>Coding-Hub</span></button></h3></div>${row('a', 'claude', 'Speed up opening long chats', 'now')}${row('b', 'codex', 'Review the release notes', '40 min')}</section><section class="tr-side-group"><div class="tr-side-head"><h3><button class="tr-side-name">${icon('right')}<span>Website</span></button></h3></div>${row('c', 'gemini', 'Tidy up the contact page', '1 h')}</section></nav>
  <div class="tr-side-foot"><button class="quiet-button">${icon('more')}<span>More</span></button></div>`;
}
const choice = (name, options) => `<div class="pickrow" role="group" aria-label="${name}">${options.map(([id, label]) => `<button aria-pressed="${state[name] === id}" data-set="${name}:${id}">${label}</button>`).join('')}</div>`;
function draw() {
  document.getElementById('bar').innerHTML = `<div class="rows">${choice('option', Object.entries(OPTIONS).map(([id, [label]]) => [id, label]))}${choice('computer', [['mac', 'On a Mac'], ['pc', 'On a PC']])}${choice('mood', [['fine', 'Fine'], ['tight', 'Low memory']])}</div><p>${OPTIONS[state.option][1]} Example numbers.</p>`;
  document.getElementById('side').innerHTML = side(); document.getElementById('stage').innerHTML = stage();
}
/** New numbers in place, so a button or a tooltip under the pointer stays. */
function tick() {
  if (state.range !== 'live') return; step(); const now = cards();
  for (const [key, card] of Object.entries(now)) { document.querySelectorAll(`[data-value="${key}"]`).forEach((at) => { at.textContent = card.value; }); const at = document.querySelector(`[data-plot="${key}"] svg`); if (at) at.outerHTML = plot(key); }
  for (const user of users()) { const at = document.querySelector(`[data-gb="${user.id}"]`); if (at) at.textContent = gb(wobble[user.id]); }
  const bars = document.querySelectorAll('.fill > i'); parts().forEach(([kind, size], at) => { if (bars[at]) { bars[at].style.flexGrow = size.toFixed(3); bars[at].title = `${NAMES[kind]}: ${gb(size)}, ${Math.round(size / total() * 100)}%`; } }); const words = document.querySelector('.legend'); if (words) words.outerHTML = legend();
}
document.addEventListener('click', (event) => {
  const data = event.target.closest('button')?.dataset ?? {};
  if (data.set) { const [name, value] = data.set.split(':'); state[name] = value; if (name !== 'option') { state.stopped.clear(); restart(); } }
  else if (data.range) { state.range = data.range; restart(); }
  else if (data.stop) { const ids = data.stop === 'idle' ? users().filter((user) => user.idle).map((user) => user.id) : [data.stop]; ids.forEach((id) => state.stopped.add(id)); step(); say(ids.length > 1 ? `${ids.length} channels stopped. Their chats stay.` : 'Channel stopped. Its chat stays.'); }
  else return; draw();
});
document.addEventListener('pointermove', (event) => {
  const at = event.target.closest?.('.plot'); document.querySelectorAll('.hair, .tip').forEach((old) => old.remove()); if (!at) return;
  const box = at.getBoundingClientRect(); const i = Math.max(0, Math.min(POINTS - 1, Math.round((event.clientX - box.left) / box.width * (POINTS - 1)))); const [size, unit] = AGO[state.range]; const ago = (POINTS - 1 - i) * size; const x = i / (POINTS - 1) * box.width;
  at.insertAdjacentHTML('beforeend', `<span class="hair" style="left:${x}px"></span><span class="tip ${i > POINTS / 2 ? 'left' : ''}" style="left:${x}px">${cards()[at.dataset.plot].say(lines[at.dataset.plot][i])}, ${ago ? `${ago} ${unit} ago` : 'now'}</span>`);
});
restart(); draw(); setInterval(tick, 2000);
