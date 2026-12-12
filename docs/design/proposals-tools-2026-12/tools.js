/* The Tools redesign proposals (2026-12-12): Settings → Tools as a list of what your agents get, in the approved A+B
   Settings frame (../proposals-settings-2026-12). Loaded after settings-data.js; it replaces the Tools section and adds
   Extend Trace (Trace plugins, event hooks, VS Code), which the owner moved out of Tools. window.TOOLS_LAYOUT picks the
   list: 'list' (A, grouped by where each tool comes from) or 'grid' (B, tools by agent). Mock data only: the owner's own
   mix on 2026-12-12 (a few MCP servers, about 150 skills, most of them from plugins). Nothing here talks to Trace. */
(function () {
  'use strict';
  const { I, esc, card, block, item, btn, SECTIONS, params } = TS;
  const LAYOUT = window.TOOLS_LAYOUT || 'list';
  const ENGINES = [['claude', 'Claude Code', 'e-claude'], ['codex', 'Codex', 'e-codex'], ['gemini', 'Gemini CLI', 'e-gemini']];
  const KIND = { mcp: ['plug', 'MCP server'], skill: ['sparkles', 'Skill'], plugin: ['bot', 'Plugin'] };
  /** Where a tool comes from, and who else gets it: the honest location line the old page got right. */
  const FROM = {
    trace: { title: 'Trace', where: 'Switched by Trace’s own settings', short: 'Trace' },
    project: { title: 'This project · Coding-Hub', where: 'Saved in .mcp.json and .claude, for everyone who opens it', short: 'Coding-Hub' },
    mine: { title: 'Only me', where: 'Saved on this computer, for every project', short: 'Only me' },
    plugin: { title: 'Plugins', where: 'Installed in Claude Code; each brings its own skills and servers', short: 'Plugin' },
  };
  /** agents: true on, false off, null not set up for that agent. health: ok, signin, failed, unchecked (only MCP servers are checked). */
  const TOOLS = [
    { id: 'memory', name: 'Shared memory', code: 'coding-hub-memory', kind: 'mcp', from: 'trace', what: 'Handoff notes every agent reads and writes', agents: { claude: true, codex: true, gemini: true }, health: 'ok', setting: 'Automatic shared memory', file: 'Added by Trace when a channel starts' },
    { id: 'channels', name: 'Channel tools', code: 'trace-channels', kind: 'mcp', from: 'trace', what: 'Lets agents list, read and message other channels', agents: { claude: true, codex: true, gemini: true }, health: 'ok', setting: 'Let agents see and message other channels', file: 'Added by Trace while a channel runs' },
    { id: 'release', name: 'release-checklist', kind: 'skill', from: 'project', what: 'Steps for cutting a Trace release', agents: { claude: true, codex: null, gemini: null }, file: '.claude/skills/release-checklist/SKILL.md' },
    { id: 'playwright', name: 'playwright', kind: 'mcp', from: 'mine', cmd: 'npx -y @playwright/mcp', agents: { claude: true, codex: false, gemini: null }, health: 'ok', file: '~/.claude.json · ~/.codex/config.toml' },
    { id: 'github', name: 'github', kind: 'mcp', from: 'mine', cmd: 'https://api.githubcopilot.com/mcp/', agents: { claude: null, codex: true, gemini: null }, health: 'signin', file: '~/.codex/config.toml' },
    { id: 'context7', name: 'context7', kind: 'mcp', from: 'mine', cmd: 'npx -y @upstash/context7-mcp', agents: { claude: true, codex: null, gemini: null }, health: 'unchecked', changed: true, file: '~/.claude.json' },
    { id: 'impeccable', name: 'impeccable', kind: 'skill', from: 'mine', what: 'Design, critique and polish a frontend', agents: { claude: true, codex: null, gemini: null }, file: '~/.claude/skills/impeccable' },
    { id: 'uupm', name: 'ui-ux-pro-max', kind: 'skill', from: 'mine', what: 'UI styles, palettes and UX guidelines to search', agents: { claude: true, codex: null, gemini: null }, file: '~/.claude/skills/ui-ux-pro-max' },
    { id: 'dsys', name: 'design-system', kind: 'skill', from: 'mine', what: 'Design tokens and component specifications', agents: { claude: true, codex: null, gemini: null }, file: '~/.claude/skills/design-system' },
    { id: 'amplify', name: 'aws-amplify', kind: 'skill', from: 'mine', what: 'Build and deploy with AWS Amplify', agents: { claude: true, codex: null, gemini: null }, file: '~/.claude/skills/aws-amplify' },
    { id: 'observ', name: 'aws-observability', kind: 'skill', from: 'mine', what: 'CloudWatch logs, metrics and alarms', agents: { claude: true, codex: null, gemini: null }, file: '~/.claude/skills/aws-observability' },
    { id: 'reviewer', name: 'code-reviewer', kind: 'skill', from: 'mine', what: 'Reviews a diff before you commit', agents: { claude: false, codex: true, gemini: null }, file: '~/.agents/skills/code-reviewer' },
    { id: 'figma', name: 'figma', kind: 'plugin', from: 'plugin', what: '17 skills · 1 MCP server', agents: { claude: true, codex: null, gemini: null }, file: 'claude-plugins-official' },
    { id: 'codesign', name: 'codesign', kind: 'plugin', from: 'plugin', what: '15 skills · 1 MCP server', agents: { claude: true, codex: null, gemini: null }, file: 'img.ly' },
    { id: 'smb', name: 'small-business', kind: 'plugin', from: 'plugin', what: '50 skills · 22 MCP servers', agents: { claude: false, codex: null, gemini: null }, file: 'claude-plugins-official' },
    { id: 'tracking', name: 'product-tracking-skills', kind: 'plugin', from: 'plugin', what: '8 skills', agents: { claude: true, codex: null, gemini: null }, file: 'product-tracking' },
  ];
  /** Skills on this computer past the first six: shown as "Show 30 more" (a list stays scannable at 150 tools). */
  const MORE_MINE = 30;
  const tool = (id) => TOOLS.find((t) => t.id === id);
  const checking = params.has('check');
  const HEALTH = { ok: ['ok', 'Working'], signin: ['warn', 'Needs sign-in'], failed: ['bad', 'Failed to start'], unchecked: ['off', 'Not checked'] };
  const health = (t) => t.kind !== 'mcp' ? '' : checking && t.from !== 'trace' ? '<span class="word off t-checking">Checking</span>' : `<span class="word ${HEALTH[t.health][0]}">${HEALTH[t.health][1]}</span>`;
  const set = (t) => ENGINES.filter(([e]) => t.agents[e] !== null);
  const on = (t) => set(t).some(([e]) => t.agents[e]);
  const glyphs = (t) => `<span class="t-agents" aria-label="${esc(set(t).map(([e, n]) => `${n} ${t.agents[e] ? 'on' : 'off'}`).join(', '))}">${set(t).map(([e, n, g]) => `<span class="t-glyph c-${e}${t.agents[e] ? '' : ' off'}" title="${n}: ${t.agents[e] ? 'on' : 'off'}">${I(g)}</span>`).join('')}</span>`;
  const meta = (t) => t.cmd ? `<code>${esc(t.cmd)}</code>` : esc(t.what);
  const restartMark = (t) => t.changed ? '<span class="badge warning t-restart-mark">Restart to apply</span>' : '';
  const kindIcon = (t) => `<span class="t-kind" title="${KIND[t.kind][1]}">${I(KIND[t.kind][0])}</span>`;
  const search = (t) => `${t.name} ${t.code || ''} ${KIND[t.kind][1]} ${FROM[t.from].short} ${t.what || ''} ${t.cmd || ''} ${set(t).map(([, n]) => n).join(' ')}`.toLowerCase();
  const rowAttrs = (t) => `data-tool="${t.id}" data-find data-s="${esc(search(t))}" data-label="${esc(t.name)}" data-help="${esc(`${KIND[t.kind][1]} · ${FROM[t.from].title}. ${t.file}.`)}"`;

  /* ---------- The toolbar, the chips and the restart bar: the same in both layouts ---------- */
  const counts = { all: 162, mcp: 7, skill: 151, plugin: 4, off: 3 };
  const chips = () => `<div class="t-chips" role="group" aria-label="Show">
    ${[['all', 'All', counts.all], ['mcp', 'MCP servers', counts.mcp], ['skill', 'Skills', counts.skill], ['plugin', 'Plugins', counts.plugin], ['off', 'Off', counts.off]].map(([k, l, n], i) => `<button type="button" class="t-chip" data-chip="${k}" aria-pressed="${i === 0}">${l} <span>${n}</span></button>`).join('')}
    <span class="t-chip-sep" aria-hidden="true"></span>
    ${ENGINES.map(([e, n, g]) => `<button type="button" class="t-chip t-chip-agent c-${e}" data-chip="${e}" aria-pressed="false">${I(g)}${n}</button>`).join('')}</div>`;
  const toolbar = () => `<div class="t-bar">
    <label class="t-scope"><span>Showing</span><select aria-label="Showing"><option>Coding-Hub: this project and mine</option><option>Only mine, every project</option></select></label>
    <div class="find t-filter">${I('search')}<input type="search" placeholder="Filter tools" aria-label="Filter tools"></div>
    <div class="t-bar-actions"><button type="button" class="button secondary" data-check>${I(checking ? 'update' : 'checks')}${checking ? 'Checking…' : 'Check'}</button><button type="button" class="button primary" data-add aria-expanded="${params.has('add')}">${I('plus')}Add</button></div></div>`;
  const restartBar = () => params.has('clean') ? '' : `<div class="t-restart" role="status">${I('update')}<span><b>1 change waiting</b> · context7 for Claude Code. CH1 and CH3 started before it.</span><span class="t-restart-actions"><button type="button" class="button primary small">${I('update')}Restart 2 channels</button><button type="button" class="quiet">Later</button></span></div>`;

  /* ---------- Add: paste anything, Trace works out the rest and says where it saves ---------- */
  const addPanel = () => !params.has('add') ? '' : `<div class="t-add" role="region" aria-label="Add a tool">
    <label class="s-label" for="t-paste">Paste a command, URL or JSON</label>
    <textarea id="t-paste" class="mono" rows="2" spellcheck="false">npx -y @upstash/context7-mcp</textarea>
    <p class="s-hint">An MCP server’s command or address, a <code>claude mcp add</code> line, or an <code>mcpServers</code> block. A skill or plugin: its GitHub repository.</p>
    <dl class="facts t-parsed"><dt>Name</dt><dd><input type="text" value="context7" aria-label="Name"></dd><dt>Kind</dt><dd>MCP server, run on this computer</dd><dt>Runs</dt><dd><code>npx -y @upstash/context7-mcp</code></dd></dl>
    <div class="t-add-row"><span class="s-label">For</span>${ENGINES.map(([e, n, g], i) => `<label class="t-check c-${e}"><input type="checkbox"${i === 0 ? ' checked' : ''}>${I(g)}${n}</label>`).join('')}</div>
    <div class="t-add-row"><span class="s-label">Who gets it</span><div class="seg" role="group" aria-label="Who gets it"><button type="button" aria-pressed="true">Only me</button><button type="button" aria-pressed="false">Everyone who opens Coding-Hub</button></div></div>
    <p class="s-hint t-where">${I('folder')}Saved in <code>~/.claude.json</code>, on this computer only. Choosing everyone saves it in <code>.mcp.json</code>, which anyone who clones Coding-Hub gets.</p>
    <div class="row-actions"><button type="button" class="button primary small">${I('plus')}Add context7</button><button type="button" class="button secondary small" data-add-cancel>Cancel</button></div></div>`;

  /* ---------- Layout A: grouped by where each tool comes from ---------- */
  const listRow = (t) => `<li class="t-row${on(t) ? '' : ' is-off'}" ${rowAttrs(t)} tabindex="0" aria-selected="${params.get('sel') === t.id}">
    ${kindIcon(t)}<span class="t-main"><strong>${esc(t.name)}</strong><small>${meta(t)}</small></span><span class="t-cell-mark">${restartMark(t)}</span>${glyphs(t)}<span class="t-cell-state">${health(t)}</span>
    <button class="sw" role="switch" data-k="tool-${t.id}" aria-checked="${on(t)}" aria-label="${esc(t.name)} on"${t.setting ? ` title="Trace setting: ${esc(t.setting)}"` : ''}></button></li>`;
  const group = (key, extra = '') => { const rows = TOOLS.filter((t) => t.from === key); const n = key === 'mine' ? rows.length + MORE_MINE : rows.length;
    return `<section class="t-group" aria-labelledby="g-${key}"><header class="t-ghead"><h4 id="g-${key}">${FROM[key].title}</h4><span class="t-count">${n}</span><span class="t-gwhere">${FROM[key].where}</span></header>
      <ul class="t-rows">${rows.map(listRow).join('')}</ul>${extra}</section>`; };
  const accounts = () => `<section class="t-group t-accounts" aria-labelledby="g-acct"><header class="t-ghead"><h4 id="g-acct">From your accounts</h4><span class="t-gwhere">Turned on outside Trace; the CLI loads them when you sign in that way</span></header>
    <ul class="t-rows">
      <li class="t-row t-acct" data-find data-s="claude.ai connectors skills account" data-label="Claude.ai account" data-help="Connectors and skills you turned on at claude.ai. Claude Code loads them when it is signed in with that account."><span class="t-kind">${I('cloud')}</span><span class="t-main"><strong>Claude.ai</strong><small>12 connectors · 18 skills · Claude Code</small></span><button type="button" class="quiet">${I('out')}Open claude.ai</button></li>
      <li class="t-row t-acct" data-find data-s="chatgpt apps codex account" data-label="ChatGPT account" data-help="Apps you connect in ChatGPT. Codex can use them when it is signed in with ChatGPT; Codex does not list them, so Trace cannot."><span class="t-kind">${I('cloud')}</span><span class="t-main"><strong>ChatGPT</strong><small>Codex does not list these apps · Codex</small></span><button type="button" class="quiet">${I('out')}Open ChatGPT</button></li>
    </ul></section>`;
  const listLayout = () => `${group('trace')}${group('project')}${group('mine', `<button type="button" class="t-more">${I('chev')}Show ${MORE_MINE} more skills</button>`)}${group('plugin')}${accounts()}`;

  /* ---------- Layout B: tools by agent, one switch per agent, so "this server for Codex too" is one click ---------- */
  const cell = (t, e, n) => t.agents[e] === null
    ? `<td class="t-cell t-none"><button type="button" class="t-add-agent" aria-label="Add ${esc(t.name)} for ${n}" title="Not set up for ${n}">${t.kind === 'mcp' && t.from === 'mine' ? I('plus') : '<span aria-hidden="true">–</span>'}</button></td>`
    : `<td class="t-cell"><button class="sw" role="switch" data-k="tool-${t.id}-${e}" aria-checked="${t.agents[e]}" aria-label="${esc(t.name)} for ${n}"></button></td>`;
  const gridRow = (t) => `<tr class="t-grow${on(t) ? '' : ' is-off'}" ${rowAttrs(t)} tabindex="0" aria-selected="${params.get('sel') === t.id}">
    <th scope="row"><span class="t-gname">${kindIcon(t)}<span class="t-main"><strong>${esc(t.name)}</strong><small>${meta(t)}</small></span>${restartMark(t)}</span></th>
    <td class="t-from"><span class="badge${t.from === 'trace' ? ' accent' : ''}">${FROM[t.from].short}</span></td>${ENGINES.map(([e, n]) => cell(t, e, n)).join('')}<td class="t-status">${health(t)}</td></tr>`;
  const gridSection = (label, kind, extra = '') => { const rows = TOOLS.filter((t) => t.kind === kind);
    return `<tbody class="t-gsec"><tr class="t-gsec-head"><th colspan="6" scope="colgroup">${I(KIND[kind][0])}${label} <span class="t-count">${counts[kind]}</span></th></tr>${rows.map(gridRow).join('')}${extra}</tbody>`; };
  const gridLayout = () => `<div class="t-grid-wrap"><table class="t-grid"><caption class="sr">What each agent gets</caption>
    <thead><tr><th scope="col">Tool</th><th scope="col">From</th>${ENGINES.map(([e, n, g]) => `<th scope="col" class="t-ehead c-${e}">${I(g)}<span>${n}</span></th>`).join('')}<th scope="col">Status</th></tr></thead>
    ${gridSection('MCP servers', 'mcp')}${gridSection('Skills', 'skill', `<tr class="t-more-row"><td colspan="6"><button type="button" class="t-more">${I('chev')}Show ${MORE_MINE + 108} more skills</button></td></tr>`)}${gridSection('Plugins', 'plugin')}
    <tbody class="t-gsec"><tr class="t-gsec-head"><th colspan="6" scope="colgroup">${I('cloud')}From your accounts</th></tr>
      <tr class="t-grow t-acct" data-find data-s="claude.ai connectors skills account" data-label="Claude.ai account"><th scope="row"><span class="t-gname"><span class="t-kind">${I('cloud')}</span><span class="t-main"><strong>Claude.ai</strong><small>12 connectors · 18 skills</small></span></span></th><td class="t-from"><span class="badge">Account</span></td><td class="t-cell"><span class="word ok">On</span></td><td class="t-cell t-none">–</td><td class="t-cell t-none">–</td><td class="t-status"><button type="button" class="quiet">${I('out')}claude.ai</button></td></tr>
      <tr class="t-grow t-acct" data-find data-s="chatgpt apps codex account" data-label="ChatGPT account"><th scope="row"><span class="t-gname"><span class="t-kind">${I('cloud')}</span><span class="t-main"><strong>ChatGPT</strong><small>Codex does not list these apps</small></span></span></th><td class="t-from"><span class="badge">Account</span></td><td class="t-cell t-none">–</td><td class="t-cell"><span class="word off">Unknown</span></td><td class="t-cell t-none">–</td><td class="t-status"><button type="button" class="quiet">${I('out')}ChatGPT</button></td></tr></tbody></table></div>`;

  /* ---------- One tool, in the side column: everything about it, and the way to remove it (with a way back) ---------- */
  function detail(t) {
    const removing = params.get('remove') === t.id;
    const agentRows = set(t).map(([e, n, g]) => `<li class="t-drow c-${e}"><span class="t-glyph c-${e}">${I(g)}</span><span>${n}</span><button class="sw" role="switch" data-k="tool-${t.id}-${e}" aria-checked="${t.agents[e]}" aria-label="${esc(t.name)} for ${n}"></button></li>`).join('');
    const healthNote = t.kind !== 'mcp' ? '' : t.health === 'signin' ? '<p class="t-note warn">Codex said the server asked it to sign in. Open a Codex channel and sign in there; Trace never sees the token.</p>' : t.health === 'unchecked' ? '<p class="t-note">Not checked yet. Check starts each agent briefly and asks it.</p>' : '<p class="t-note ok">Claude Code connected to it at the last check, 2 minutes ago.</p>';
    const remove = t.from === 'trace' ? `<p class="s-hint">Trace adds this to every channel. Turn it off with <b>${esc(t.setting)}</b>; it cannot be removed.</p>`
      : t.from === 'plugin' ? `<div class="row-actions"><button type="button" class="button secondary small">${I('x')}Uninstall plugin</button></div>`
      : removing ? `<div class="t-confirm" role="alertdialog" aria-label="Remove ${esc(t.name)}"><p><b>Remove ${esc(t.name)} from <code>${esc(t.file.split(' · ')[0])}</code>?</b> Claude Code channels stop getting it when they next start. A backup is kept.</p><div class="row-actions"><button type="button" class="button danger small">Remove ${esc(t.name)}</button><button type="button" class="button secondary small">Keep</button></div></div>`
      : `<div class="row-actions">${t.kind === 'mcp' ? btn('Check', 'secondary', 'checks') : ''}<button type="button" class="button secondary small">${I('x')}Remove</button></div>`;
    return `<div class="a-help-title">${I(KIND[t.kind][0])}${KIND[t.kind][1]}</div><h3 class="t-dname">${esc(t.name)}${t.code ? ` <code>${t.code}</code>` : ''}</h3>
      <p>${t.what ? esc(t.what) : `Runs <code>${esc(t.cmd)}</code>`}</p>${t.kind === 'mcp' ? `<p>${health(t)}</p>` : ''}${healthNote}
      <ul class="t-dagents">${agentRows}</ul>
      <dl class="facts t-dfacts"><dt>From</dt><dd>${FROM[t.from].title}</dd><dt>Saved in</dt><dd><code>${esc(t.file)}</code></dd></dl>${remove}`;
  }

  /* ---------- The two sections ---------- */
  const toolsCard = () => `<article class="card t-card" id="card-tools-${LAYOUT}">${toolbar()}${chips()}${restartBar()}${addPanel()}${LAYOUT === 'grid' ? gridLayout() : listLayout()}</article>`;
  const extendCards = () => [
    card({ id: 'trace-plugins', title: 'Trace plugins', icon: 'zap', caption: 'Add-ons for Trace itself: commands in the command menu and actions on Trace’s events. Your agents don’t load them.', rows: [
      block('', `<div class="nothing t-empty"><span class="ring">${I('zap')}</span><strong>No Trace plugins yet</strong><div class="row-actions"><button type="button" class="button primary small">${I('plus')}Add a Trace plugin</button></div></div>
        <ul class="list t-choose">${item(`<strong>From GitHub</strong><small>A repository, or a folder in one; Trace shows every command before you install</small>`, '', { lead: `<span class="t-kind">${I('github')}</span>`, s: 'github install plugin' })}${item('<strong>Shared plugins</strong><small>Repositories tagged trace-plugin</small>', '', { lead: `<span class="t-kind">${I('search')}</span>`, s: 'browse shared plugins' })}${item('<strong>A folder on this computer</strong><small>One holding a trace-plugin.json</small>', '', { lead: `<span class="t-kind">${I('folder')}</span>`, s: 'link folder plugin' })}</ul>`,
        { words: 'trace plugins install github folder command menu events', hint: 'Plugins run as you, on this computer, and nobody reviews them: add only ones you trust.' }),
    ] }),
    card({ id: 'hooks', title: 'Event hooks', icon: 'bell', caption: 'Run a program of your own when a channel needs you, ends its turn, or fails.', rows: [block('', `<ul class="list">${item('<strong>When a channel needs you</strong><small><code>/usr/local/bin/notify</code></small>', `${btn('Test', 'secondary')}<button class="quiet" type="button">${I('x')}Remove</button>`, { s: 'hook notify' })}</ul><div class="row-actions">${btn('Add event hook', 'secondary', 'plus')}</div>`, { words: 'event hooks program notify', help: 'It runs as you, without a shell, at most every 10 seconds per channel, for up to 30 seconds.' })] }),
    card({ id: 'vscode', title: 'VS Code', icon: 'code', badge: '<span class="badge success dot">Connected</span>', rows: [block('', '<p class="s-hint">Select code in VS Code, right-click it and choose Send to a Trace channel.</p>', { words: 'vs code editor extension send' })] }),
  ];
  const tools = SECTIONS.find((s) => s.id === 'tools');
  Object.assign(tools, { about: 'What your agents load when a channel starts: MCP servers, skills and plugins.', glance: '7 servers · 151 skills', cards: () => [toolsCard()] });
  const at = SECTIONS.findIndex((s) => s.id === 'appearance');
  SECTIONS.splice(at, 0, { id: 'extend', group: 'Trace', title: 'Extend Trace', icon: 'zap', about: 'Add to Trace itself: Trace plugins, event hooks and the VS Code connection.', glance: 'No plugins · 1 hook', cards: extendCards });

  /** After the page is built: chips, the filter, the side column's tool detail, Add and its Cancel. */
  window.TOOLS_AFTER = function (about, aboutSection) {
    const root = document.querySelector('.t-card'); if (!root) return;
    const rows = [...root.querySelectorAll('[data-tool]')];
    const pick = (row) => { rows.forEach((r) => r.setAttribute('aria-selected', String(r === row))); about.innerHTML = detail(tool(row.dataset.tool)); about.dataset.pinned = '1'; };
    root.addEventListener('click', (e) => { if (e.target.closest('.sw, button, input, select, textarea')) return; const row = e.target.closest('[data-tool]'); if (row) pick(row); });
    root.addEventListener('keydown', (e) => { const row = e.target.closest('[data-tool]'); if (row && (e.key === 'Enter' || e.key === ' ') && e.target === row) { e.preventDefault(); pick(row); } });
    const filter = root.querySelector('.t-filter input'); let chip = 'all';
    const apply = () => { const q = filter.value.trim().toLowerCase();
      rows.forEach((r) => { const t = tool(r.dataset.tool); const kindOk = chip === 'all' || chip === t.kind || (chip === 'off' && !set(t).every(([e]) => t.agents[e])) || (t.agents[chip] !== undefined && t.agents[chip] !== null); r.hidden = !(kindOk && (!q || r.dataset.s.includes(q))); });
      root.querySelectorAll('.t-group, .t-gsec').forEach((g) => { const has = g.querySelector('[data-tool]'); if (has) g.hidden = ![...g.querySelectorAll('[data-tool]')].some((r) => !r.hidden); }); };
    filter.addEventListener('input', apply);
    root.querySelector('.t-chips').addEventListener('click', (e) => { const b = e.target.closest('.t-chip'); if (!b) return; chip = b.getAttribute('aria-pressed') === 'true' && b.dataset.chip !== 'all' ? 'all' : b.dataset.chip; root.querySelectorAll('.t-chip').forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.chip === chip))); apply(); });
    if (params.get('filter')) { filter.value = params.get('filter'); apply(); }
    if (params.get('chip')) root.querySelector(`.t-chip[data-chip="${params.get('chip')}"]`)?.click();
    const sel = params.get('sel') || params.get('remove'); if (sel) { const row = rows.find((r) => r.dataset.tool === sel); if (row) pick(row); }
    root.querySelector('[data-add]').addEventListener('click', () => { const u = new URL(location.href); if (params.has('add')) u.searchParams.delete('add'); else u.searchParams.set('add', '1'); location.href = u; });
    root.querySelector('[data-add-cancel]')?.addEventListener('click', () => root.querySelector('[data-add]').click());
  };
})();
