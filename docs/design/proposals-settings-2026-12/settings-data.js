/* The Settings proposals' shared content and behaviour: every section and setting, with Trace's real labels and copy
   (inventory.md says where each comes from), drawn by the same small renderers in all three options, so they differ in
   structure and layout only. Mock data: Claude Code, Codex and Gemini CLI built in, Hermes Agent added; a Windows PC (this
   computer) linked with a MacBook Air; one iPhone paired. Nothing here talks to Trace. */
(function () {
  'use strict';
  const SPRITE = `<svg width="0" height="0" style="position:absolute" aria-hidden="true">
  <symbol id="keycap" viewBox="34 33 188 188">
    <path fill="#b4833b" transform="translate(0 16)" fill-rule="evenodd" d="M101 35H155c19.570 0 29.354 0 37.073 3.197a42 42 0 0 1 22.730 22.730c3.197 7.718 3.197 17.503 3.197 37.073V140.000c0 19.570 0 29.354 -3.197 37.073a42 42 0 0 1 -22.730 22.730c-7.718 3.197 -17.503 3.197 -37.073 3.197H101c-19.570 0 -29.354 0 -37.073 -3.197a42 42 0 0 1 -22.730 -22.730c-3.197 -7.718 -3.197 -17.503 -3.197 -37.073V98.000c0 -19.570 0 -29.354 3.197 -37.073a42 42 0 0 1 22.730 -22.730c7.718 -3.197 17.503 -3.197 37.073 -3.197ZM76 50H180A8 8 0 0 1 188 58V78A8 8 0 0 1 180 86H154A6 6 0 0 0 148 92V150A8 8 0 0 1 140 158H116A8 8 0 0 1 108 150V92A6 6 0 0 0 102 86H76A8 8 0 0 1 68 78V58A8 8 0 0 1 76 50Z"/>
    <path fill="#ffb547" fill-rule="evenodd" d="M101 35H155c19.570 0 29.354 0 37.073 3.197a42 42 0 0 1 22.730 22.730c3.197 7.718 3.197 17.503 3.197 37.073V140.000c0 19.570 0 29.354 -3.197 37.073a42 42 0 0 1 -22.730 22.730c-7.718 3.197 -17.503 3.197 -37.073 3.197H101c-19.570 0 -29.354 0 -37.073 -3.197a42 42 0 0 1 -22.730 -22.730c-3.197 -7.718 -3.197 -17.503 -3.197 -37.073V98.000c0 -19.570 0 -29.354 3.197 -37.073a42 42 0 0 1 22.730 -22.730c7.718 -3.197 17.503 -3.197 37.073 -3.197ZM76 66H180A8 8 0 0 1 188 74V94A8 8 0 0 1 180 102H154A6 6 0 0 0 148 108V166A8 8 0 0 1 140 174H116A8 8 0 0 1 108 166V108A6 6 0 0 0 102 102H76A8 8 0 0 1 68 94V74A8 8 0 0 1 76 66Z"/>
  </symbol>
  <symbol id="i-sliders" viewBox="0 0 24 24"><path d="M21 4h-7M10 4H3M21 12h-9M8 12H3M21 20h-5M12 20H3M14 2v4M8 10v4M16 18v4"/></symbol>
  <symbol id="i-bot" viewBox="0 0 24 24"><rect x="4" y="8" width="16" height="12" rx="2"/><path d="M12 8V4H8M2 14h2M20 14h2M9 13v2M15 13v2"/></symbol>
  <symbol id="i-user" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="10" r="3"/><path d="M7 20.7a6 6 0 0 1 10 0"/></symbol>
  <symbol id="i-book" viewBox="0 0 24 24"><path d="M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2zM22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z"/></symbol>
  <symbol id="i-shield" viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/></symbol>
  <symbol id="i-plug" viewBox="0 0 24 24"><path d="M12 22v-5M9 8V2M15 8V2M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8z"/></symbol>
  <symbol id="i-sparkles" viewBox="0 0 24 24"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/></symbol>
  <symbol id="i-checks" viewBox="0 0 24 24"><path d="M3 17l2 2 4-4M3 7l2 2 4-4M13 6h8M13 12h8M13 18h8"/></symbol>
  <symbol id="i-bell" viewBox="0 0 24 24"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.9 1.9 0 0 0 3.4 0"/></symbol>
  <symbol id="i-phone" viewBox="0 0 24 24"><rect x="6" y="2" width="12" height="20" rx="2"/><path d="M11 18h2"/></symbol>
  <symbol id="i-monitor" viewBox="0 0 24 24"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></symbol>
  <symbol id="i-laptop" viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="11" rx="2"/><path d="M2 19h20"/></symbol>
  <symbol id="i-type" viewBox="0 0 24 24"><path d="M4 7V4h16v3M9 20h6M12 4v16"/></symbol>
  <symbol id="i-power" viewBox="0 0 24 24"><path d="M12 2v10M18.4 6.6a9 9 0 1 1-12.8 0"/></symbol>
  <symbol id="i-update" viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5"/></symbol>
  <symbol id="i-database" viewBox="0 0 24 24"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14c0 1.7 4 3 9 3s9-1.3 9-3V5M3 12c0 1.7 4 3 9 3s9-1.3 9-3"/></symbol>
  <symbol id="i-buoy" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="4"/><path d="M4.9 4.9l4.3 4.3M14.8 14.8l4.3 4.3M14.8 9.2l4.3-4.3M4.9 19.1l4.3-4.3"/></symbol>
  <symbol id="i-search" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></symbol>
  <symbol id="i-check" viewBox="0 0 24 24"><path d="M20 6L9 17l-5-5"/></symbol>
  <symbol id="i-chev" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></symbol>
  <symbol id="i-right" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></symbol>
  <symbol id="i-left" viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></symbol>
  <symbol id="i-plus" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></symbol>
  <symbol id="i-x" viewBox="0 0 24 24"><path d="M18 6L6 18M6 6l12 12"/></symbol>
  <symbol id="i-info" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></symbol>
  <symbol id="i-alert" viewBox="0 0 24 24"><path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01"/></symbol>
  <symbol id="i-gear" viewBox="0 0 24 24"><path d="M20 7h-9M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/></symbol>
  <symbol id="i-term" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M7 11l2-2-2-2M11 13h4"/></symbol>
  <symbol id="i-code" viewBox="0 0 24 24"><path d="M16 18l6-6-6-6M8 6l-6 6 6 6"/></symbol>
  <symbol id="i-zap" viewBox="0 0 24 24"><path d="M13 2L3 14h9l-1 8 10-12h-9z"/></symbol>
  <symbol id="i-pr" viewBox="0 0 24 24"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="18" r="3"/><path d="M6 9v6M13 6h3a2 2 0 0 1 2 2v7"/></symbol>
  <symbol id="i-branch" viewBox="0 0 24 24"><circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="8" r="2.5"/><path d="M6 8.5v7M18 10.5c0 4-4 5-10 6"/></symbol>
  <symbol id="i-cloud" viewBox="0 0 24 24"><path d="M17.5 19H9a7 7 0 1 1 6.7-9h1.8a4.5 4.5 0 1 1 0 9z"/></symbol>
  <symbol id="i-coins" viewBox="0 0 24 24"><circle cx="8" cy="8" r="6"/><path d="M18.1 10.4A6 6 0 1 1 10.3 18M7 6h1v4"/></symbol>
  <symbol id="i-keyboard" viewBox="0 0 24 24"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M7 15h10"/></symbol>
  <symbol id="i-help" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01"/></symbol>
  <symbol id="i-folder" viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></symbol>
  <symbol id="i-menu" viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16"/></symbol>
  <symbol id="i-out" viewBox="0 0 24 24"><path d="M15 3h6v6M10 14L21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></symbol>
  <symbol id="i-chart" viewBox="0 0 24 24"><path d="M3 3v18h18M8 17V9M13 17V5M18 17v-6"/></symbol>
  <symbol id="i-pencil" viewBox="0 0 24 24"><path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z"/></symbol>
  <symbol id="i-github" viewBox="0 0 24 24"><path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.1-1.3-.3-2.5-1-3.5.3-1.2.3-2.4 0-3.5 0 0-1 0-3 1.5a10.4 10.4 0 0 0-6 0C8 2 7 2 7 2c-.3 1.1-.3 2.3 0 3.5A5.4 5.4 0 0 0 6 9c0 3.5 3 5.5 6 5.5-.4.5-.7 1-.8 1.7-.2.6-.3 1.2-.2 1.8v4M9 18c-4.5 2-5-2-7-2"/></symbol>
  <symbol id="e-claude" viewBox="0 0 24 24"><path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6L5.6 18.4" stroke-width="2.4"/></symbol>
  <symbol id="e-codex" viewBox="0 0 24 24"><path d="M12 2.5l8.2 4.75v9.5L12 21.5l-8.2-4.75v-9.5z"/><path d="M9 10l2.5 2L9 14M13 14.5h3"/></symbol>
  <symbol id="e-gemini" viewBox="0 0 24 24"><path fill="currentColor" stroke="none" d="M12 2c.6 5.4 4.6 9.4 10 10-5.4.6-9.4 4.6-10 10-.6-5.4-4.6-9.4-10-10 5.4-.6 9.4-4.6 10-10z"/></symbol>
</svg>`;
  const I = (id, extra = '') => `<svg class="i ${extra}" aria-hidden="true"><use href="#${id.startsWith('e-') ? id : 'i-' + id}"/></svg>`;
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  /* ---------- The mock's data ---------- */
  const AGENTS = [
    { id: 'claude', name: 'Claude Code', kind: 'Built in', glyph: 'e-claude', on: true, account: 'Signed in · profiles Default and Work', short: 'Signed in', version: '2.1.337', note: 'Terminal and chat channels, Round Tables, usage and memory.', channels: 2, limits: [['Session', 34], ['Week', 61]], model: 'Opus (the CLI\u2019s default)', models: ['Opus (the CLI\u2019s default)', 'Sonnet', 'Haiku'], safe: true },
    { id: 'codex', name: 'Codex', kind: 'Built in', glyph: 'e-codex', on: true, account: 'Signed in with ChatGPT', short: 'Signed in', version: '0.98.0', note: 'Terminal and chat channels, Round Tables, usage and memory.', channels: 1, limits: [['5 hours', 12], ['Week', 78]], model: 'gpt-5.5-codex (the CLI\u2019s default)', models: ['gpt-5.5-codex (the CLI\u2019s default)', 'gpt-5.5', 'gpt-5.5-mini'], safe: null },
    { id: 'gemini', name: 'Gemini CLI', kind: 'Built in', glyph: 'e-gemini', on: true, account: 'Signed in with Google', short: 'Signed in', version: 'agy 0.21.0', note: 'Terminal and chat channels and Round Tables (agy).', channels: 0, limits: [], model: 'The CLI\u2019s default', models: ['The CLI\u2019s default', 'gemini-3-pro', 'gemini-3-flash'], safe: true },
    { id: 'hermes', name: 'Hermes Agent', kind: 'Added', letter: 'H', on: true, account: 'Signs in on its own (Nous Portal)', short: 'Nous Portal', version: '0.9.2', note: 'Nous Research\u2019s agent: one sign-in for Claude, GPT, Gemini and other models. Terminal and chat channels, and Round Table seats.', program: 'hermes chat --cli', channels: 1, limits: [['Nous plan', 22]], model: 'Chosen per channel', models: ['Chosen per channel'], safe: null },
  ];
  const avatar = (a, size = '') => `<span class="avatar ${size} c-${a.id}" aria-hidden="true">${a.glyph ? I(a.glyph) : a.letter}</span>`;
  const level = (pct, n = 10) => { const lit = Math.ceil(pct / (100 / n)); return `<span class="level ${pct >= 75 ? 'warn' : ''}" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">${Array.from({ length: n }, (_, i) => `<i class="${i < lit ? 'on' : ''}"></i>`).join('')}</span>`; };

  /* ---------- Renderers: one setting, one card ---------- */
  let uid = 0;
  const saved = `<span class="saved" aria-live="polite">${I('check')}<span>Saved</span></span>`;
  const advMark = (o) => o.adv ? ' <span class="adv">Advanced</span>' : '';
  const newMark = (o) => o.isNew ? ' <span class="new">New</span>' : '';
  const searchText = (label, o) => esc(`${label} ${o.hint || ''} ${o.words || ''}`.toLowerCase());
  const helpAttr = (o) => o.help ? ` data-help="${esc(o.help)}"` : '';
  const rowAttrs = (label, o, cls) => `class="s-row ${cls}${o.adv ? ' is-adv' : ''}" data-s="${searchText(label, o)}" data-label="${esc(label)}" data-applies="${esc(o.applies || 'At once')}"${helpAttr(o)}${o.id ? ` id="row-${o.id}"` : ''}${o.dep ? ` data-dep="${o.dep}"` : ''}`;
  /** A switch before its words; `restart` adds the inline restart line, `applies` a quiet line about when it reaches channels. */
  function sw(k, label, o = {}) {
    const id = `sw-${k}-${++uid}`;
    return `<div ${rowAttrs(label, { ...o, id: o.id || k }, 's-switch')}>
      <button class="sw" role="switch" id="${id}" data-k="${k}" aria-checked="${o.on !== false}"${o.restart ? ' data-restart="1"' : ''}${o.disabled ? ' disabled' : ''} aria-describedby="${id}-h"></button>
      <div class="s-text"><div class="s-line"><label class="s-label" for="${id}">${label}</label>${advMark(o)}${newMark(o)}${saved}</div>
      ${o.hint ? `<p class="s-hint" id="${id}-h">${o.hint}</p>` : ''}${o.applies && o.applies !== 'At once' ? `<p class="s-hint applies">${o.applies}.</p>` : ''}
      ${o.restart ? `<p class="restart" hidden>${I('alert')}<span>Restart Trace to use this.</span><button class="button secondary small" type="button">${I('update')}Restart now</button></p>` : ''}</div></div>`;
  }
  function field(k, label, control, o = {}) {
    const id = `f-${k}-${++uid}`;
    return `<div ${rowAttrs(label, { ...o, id: o.id || k }, 's-field')}><div class="s-line"><label class="s-label" for="${id}">${label}</label>${advMark(o)}${newMark(o)}${saved}</div>
      <div class="s-control">${control(id)}</div>${o.hint ? `<p class="s-hint">${o.hint}</p>` : ''}${o.applies && o.applies !== 'At once' ? `<p class="s-hint applies">${o.applies}.</p>` : ''}</div>`;
  }
  const num = (k, label, o = {}) => field(k, label, (id) => `<input id="${id}" type="number" data-k="${k}" value="${o.value ?? ''}" placeholder="${o.placeholder || ''}"${o.min != null ? ` min="${o.min}"` : ''}${o.max != null ? ` max="${o.max}"` : ''}>${o.unit ? `<span class="unit">${o.unit}</span>` : ''}`, o);
  const sel = (k, label, options, o = {}) => field(k, label, (id) => `<select id="${id}" data-k="${k}">${options.map((v) => `<option${v === o.value ? ' selected' : ''}>${v}</option>`).join('')}</select>`, o);
  const seg = (k, label, options, o = {}) => field(k, label, (id) => `<div class="seg" role="group" id="${id}" aria-label="${esc(label)}" data-k="${k}">${options.map((v) => `<button type="button" aria-pressed="${v === o.value}">${v}</button>`).join('')}</div>`, o);
  const path = (k, label, o = {}) => field(k, label, (id) => `<input id="${id}" class="wide mono" type="text" data-k="${k}" value="${esc(o.value || '')}"><button class="button secondary" type="button">${I('folder')}${o.button || 'Choose folder'}</button>`, o);
  /** Something that is not one value (a list, facts, buttons) under a label: found by search all the same. */
  const block = (label, body, o = {}) => `<div ${rowAttrs(label, o, 's-block')}>${label ? `<div class="s-line"><span class="s-label">${label}</span>${advMark(o)}${saved}</div>` : ''}${o.hint ? `<p class="s-hint">${o.hint}</p>` : ''}${body}</div>`;
  const how = (paras) => paras && paras.length ? `<details class="how"><summary>${I('right')}How this works</summary>${paras.map((p) => `<p>${p}</p>`).join('')}</details>` : '';
  function card(c) {
    return `<article class="card${c.adv ? ' is-adv' : ''}" id="card-${c.id}" data-card="${c.id}"${c.help ? ` data-help="${esc(c.help)}"` : ''}>
      <div class="card-head">${I(c.icon)}<h3>${c.title}</h3>${c.badge || ''}${c.adv ? '<span class="adv">Advanced</span>' : ''}${c.actions ? `<div class="head-actions">${c.actions}</div>` : ''}</div>
      ${c.caption ? `<p class="card-caption">${c.caption}</p>` : ''}<div class="rows">${c.rows.join('')}</div>${how(c.how)}</article>`;
  }
  const item = (main, end, o = {}) => `<li class="item${o.adv ? ' is-adv' : ''}"${o.s ? ` data-s="${esc(o.s.toLowerCase())}"` : ''}>${o.lead || ''}<span class="item-main">${main}</span>${end ? `<span class="item-end">${end}</span>` : ''}</li>`;
  const btn = (label, kind = 'secondary', icon = '') => `<button type="button" class="button ${kind} small">${icon ? I(icon) : ''}${label}</button>`;

  /* ---------- The agents, as each option draws them ---------- */
  function agentItem(a, o = {}) {
    const state = a.on ? `<span class="word ok">${a.short}</span>` : '<span class="word off">Off</span>';
    return `<li class="item agent-item" data-agent="${a.id}" data-s="${esc(`${a.name} ${a.kind} use turn on off engine ${a.account}`.toLowerCase())}" data-label="${esc(a.name)}" data-applies="At once: new channels offer it, or stop offering it"><button class="sw" role="switch" data-k="use-${a.id}" aria-checked="${a.on}" aria-label="Use ${a.name}"></button>${avatar(a)}
      <span class="item-main"><strong>${a.name} <span class="badge">${a.kind}</span></strong><small>${a.program ? `<code>${a.program}</code> · ` : ''}${a.account} · ${a.version}</small></span>
      <span class="item-end">${saved}${state}${o.open ? `<button type="button" class="quiet" data-open-agent="${a.id}">${o.open}${I('right')}</button>` : ''}</span></li>`;
  }
  const agentList = (o) => `<ul class="list agents-list">${AGENTS.map((a) => agentItem(a, o)).join('')}</ul>
    <div class="row-actions"><button type="button" class="button secondary">${I('plus')}Add an agent</button><button type="button" class="quiet">${I('sparkles')}Ready-made agents</button><button type="button" class="quiet">${I('github')}Shared on GitHub</button></div>`;

  /* ---------- Every setting, in the proposed grouping (inventory.md) ---------- */
  const mayDo = (o = {}) => [
    sw('safe', 'Let agents run safe commands without asking', { hint: 'Look-only commands, tests and builds skip the prompt.', applies: 'New channels use this', words: 'permissions approvals prompts allow', help: 'At Allow edits, Claude Code and Gemini run commands that only look at the project (git status, diff and log, ls) or run its own tests, checks and build (npm test, npm run typecheck, lint and build, cargo, go, pytest, dotnet) without asking you first. Anything else still asks: installing, deleting, pushing, other programs. Codex already works this way.' }),
    sw('suggest', 'Suggest your next message after each reply', { hint: 'In chats, a suggestion shows above the message box: press Tab or click it to edit or send it. Claude Code makes it with one more small request per reply.', applies: 'New Claude chats use this', words: 'suggestions predicted prompt reply chat tab autocomplete', help: 'Claude Code makes the suggestion with one more small request per reply, which uses a little of your plan\u2019s usage that Trace does not show.' }),
    sw('suggest-others', 'Also in Codex and Gemini chats', { on: false, hint: 'About 24,000 tokens (under $0.002) a reply with Codex, about 16,500 (about $0.03) with Gemini. Counted in the chat\u2019s usage.', dep: 'suggest', words: 'suggestions predicted prompt reply small model cost', help: 'Trace asks a small model through the same CLI, with only the last message and reply.' }),
    sw('task-tools', 'Let agents read and update Tasks', { hint: 'Agents can\u2019t move a task to Done or remove it: you do, or Trace once its pull request is merged.', applies: 'New channels use this', words: 'task board tools', help: 'Each Claude Code and Codex channel gets three tools for the Tasks board of the project it works in: list its tasks, add one to To do, and move one to Working or Ready for review with a note signed by the channel. Turning it off stops the tools at once.' }),
    sw('channel-tools', 'Let agents see and message other channels', { on: false, adv: true, hint: 'Each tool asks first unless at Full access.', applies: 'New channels use this', words: 'channel tools talk', help: 'Each Claude Code and Codex channel gets four tools: list this computer\u2019s channels, read another\u2019s last replies, send another a message (marked as from that channel\u2019s agent, not from you), and wait for another\u2019s turn to end.' }),
  ];
  const memoryCard = () => card({ id: 'memory', title: 'Shared memory', icon: 'book', caption: 'Decisions, checks and remaining work, carried between Claude Code and Codex channels.', rows: [
    sw('memory', 'Automatic shared memory for every project', { hint: 'Agents get recent handoff notes and save a summary.', applies: 'New channels use this', words: 'handoff notes remember', help: 'Each Claude Code and Codex channel started here gets the project\u2019s recent handoff notes and the memory tools, and a summary note is saved when it ends. Project files are not changed.' }),
    field('memkey', 'Shared project key', (id) => `<input id="${id}" type="text" class="wide mono" data-k="memkey" value="coding-hub-d0627d0a2d"><button type="button" class="button secondary">Use automatic key</button>`, { hint: 'Use the same project key on each computer to share its handoffs.', words: 'memory key project sync', help: 'Clones with the same Git remote share this key on every computer.' }),
    block('Notes for Coding-Hub', `<ul class="list">${item('<strong>3 pinned decisions · 2 open items · 148 handoffs</strong><small>Newest: \u201c1.64.0: start, restart and update Trace on a linked computer\u201d, today</small>', btn('Open notes', 'secondary', 'out'), { s: 'notes handoffs decisions open items' })}</ul>`, { words: 'handoffs decisions open items notes pinned', help: 'The notes are what agents wrote, not settings: they open as their own page, as Needs you opens them today.' }),
    block('Memory for CLIs run outside Trace', `<div class="row-actions">${btn('Enable memory for both CLIs', 'secondary')}</div>`, { adv: true, hint: 'Only for CLIs run outside Trace; channels here have memory already.', words: 'install mcp memory server claude.md agents.md' }),
  ] });
  const rulesCard = () => card({ id: 'rules', title: 'Shared rules', icon: 'shield', caption: 'One set of project instructions for Claude Code and Codex.', actions: btn('Edit rules', 'secondary', 'pencil'), rows: [
    block('Apply to projects', `<ul class="list">${item('<strong>Coding-Hub</strong><small><code>C:\\Users\\you\\Projects\\Coding-Hub</code></small>', '<span class="word ok">Applied</span>', { s: 'coding-hub' })}${item('<strong>sm-ui</strong><small>A worktree of Coding-Hub</small>', '<span class="word ok">Applied</span>', { s: 'sm-ui' })}${item('<strong>Ophthalmology modules</strong><small>Saved rules changed since: apply again</small>', btn('Apply', 'secondary'), { s: 'ophthalmology' })}</ul><div class="row-actions">${btn('Add project', 'secondary', 'plus')}</div>`, { hint: 'The same rules go into each project\u2019s CLAUDE.md and AGENTS.md; their other text stays intact.', words: 'rules instructions claude.md agents.md apply', help: 'Before starting a channel, Trace checks that both instruction files hold the current rules. Restart running channels after applying changes. Rules guide the agents; only tests, permissions, hooks and CI enforce anything.' }),
  ] });
  const accountRows = () => [
    block('', `<ul class="list">${AGENTS.slice(0, 3).map((a) => item(`<strong>${a.name}</strong><small>Connected through local CLI · ${a.version}</small>`, `<span class="word ok">Signed in</span>${btn('Reconnect', 'secondary')}`, { lead: avatar(a), s: `${a.name} sign in account login connect` })).join('')}${item('<strong>GitHub</strong><small>For pull requests and cloning. Connecting GitHub never pushes or publishes a project by itself.</small>', `<span class="word ok">Signed in</span>${btn('Reconnect', 'secondary')}`, { lead: `<span class="avatar c-github" aria-hidden="true">${I('github')}</span>`, s: 'github gh sign in pull requests' })}</ul>`, { words: 'sign in login connect credentials cli accounts', help: 'Existing logins are found automatically. Credentials stay with each CLI on this computer. A login does not prove billing, model access or repository rights.' }),
  ];
  const profilesCard = () => card({ id: 'profiles', title: 'Claude account profiles', icon: 'user', caption: 'Several Claude logins on this computer; each channel chooses one in its settings.', rows: [
    block('', `<ul class="list">${item('<strong>Default</strong><small>Existing CLI login</small>', '<span class="word ok">Connected</span>', { s: 'default profile' })}${item('<strong>Work</strong><small>Its own settings, skills and user MCP configuration</small>', `<span class="word ok">Connected</span><button class="quiet" type="button">${I('pencil')}Rename</button>`, { s: 'work profile' })}</ul>
      <div class="s-control"><input type="text" aria-label="New Claude profile name" placeholder="Personal, Work, Client\u2026" style="width:220px">${btn('Add Claude profile', 'secondary', 'plus')}</div>`, { words: 'claude profiles accounts several logins', help: 'Default uses your existing CLI account; each named profile starts with an empty configuration folder. Two profiles can run side by side. Reconnecting requires stopping the channels that use that profile.' }),
  ] });
  const toolsCards = () => [
    card({ id: 'mcp', title: 'MCP servers', icon: 'plug', caption: 'The servers Claude Code and Codex use. Channels started after a change use it.', actions: btn('Add server', 'secondary', 'plus'), rows: [block('', `<ul class="list">
      ${item('<strong>coding-hub-memory</strong><small>Trace adds it to every channel · shared memory</small>', '<span class="badge">Trace</span>', { s: 'coding-hub-memory memory mcp' })}
      ${item('<strong>trace-channels</strong><small>Trace adds it while Let agents see and message other channels is on</small>', '<span class="badge">Trace</span>', { s: 'trace-channels mcp' })}
      ${item('<strong>playwright</strong><small><code>npx @playwright/mcp</code> · Claude Code · User</small>', `<span class="word ok">Enabled</span><button class="quiet" type="button">${I('x')}Remove</button>`, { s: 'playwright mcp stdio' })}
      ${item('<strong>github</strong><small><code>https://api.githubcopilot.com/mcp/</code> · Codex · User</small>', `<span class="word ok">Enabled</span><button class="quiet" type="button">${I('x')}Remove</button>`, { s: 'github mcp http' })}</ul>`, { words: 'mcp servers connectors stdio http', help: 'Enabled means configured; the CLI checks connection and permissions when it starts. Changes keep unknown fields and make private backups.' })] }),
    card({ id: 'skills', title: 'Skills and plugins', icon: 'sparkles', caption: 'The instructions, skills, plugins and hooks your local agents can use.', rows: [
      block('Skills your agents found', `<ul class="list">${item('<strong>14 skills · 3 plugins</strong><small>From Claude Code and Codex on this computer and in Coding-Hub</small>', btn('Look at them', 'secondary'), { s: 'skills extensions local' })}</ul>`, { words: 'skills extensions plugins local claude codex' }),
      block('Trace plugins', `<ul class="list">${item('<strong>No Trace plugins yet</strong><small>Plugins add actions to the command menu and run on events in Trace.</small>', `${btn('Link a folder', 'secondary')}${btn('Install from GitHub', 'secondary', 'github')}`, { s: 'trace plugins install' })}</ul>`, { words: 'trace plugin install github', hint: 'Plugins run as you, on this computer, and nobody reviews them: add only ones you trust.' }),
    ] }),
    card({ id: 'vscode', title: 'VS Code', icon: 'code', badge: '<span class="badge success dot">Connected</span>', rows: [block('', '<p class="s-hint">Select code in VS Code, right-click it and choose Send to a Trace channel.</p>', { words: 'vs code editor extension visual studio send' })] }),
    card({ id: 'hooks', title: 'Event hooks', icon: 'zap', adv: true, caption: 'Run a program of your own when a channel needs you, ends its turn, or fails.', rows: [block('', `<ul class="list">${item('<strong>When a channel needs you</strong><small><code>C:\\Tools\\notify.exe</code></small>', `${btn('Test', 'secondary')}<button class="quiet" type="button">${I('x')}Remove</button>`, { s: 'hook notify' })}</ul><div class="row-actions">${btn('Add event hook', 'secondary', 'plus')}</div>`, { adv: true, words: 'event hooks script program run notify sound webhook', help: 'It runs as you, without a shell, at most every 10 seconds per channel, for up to 30 seconds. Trace asks you to confirm the exact command before saving it.' })] }),
  ];
  const tasksCard = () => card({ id: 'tasks', title: 'Tasks and pull requests', icon: 'pr', caption: 'What Trace does by itself around a task\u2019s work.', rows: [
    sw('checks', 'Check the project after each agent turn', { hint: 'Runs the project\u2019s own checks, as you, and sends a failure back to the agent, up to 3 times.', words: 'tests typecheck automatic checks build', help: 'When an agent ends a turn that changed files, Trace runs the project\u2019s typecheck and test scripts in package.json, or cargo test, or go test, and shows the result on the channel. A project without such scripts is not checked.' }),
    sw('worktree-setup', 'Set up new worktrees before their agent starts', { hint: 'Installs a new worktree\u2019s dependencies from its lockfile (npm ci, pnpm, yarn or bun), as you, without asking.', words: 'install dependencies npm ci pnpm yarn bun node_modules lockfile' }),
    sw('prs', 'Open a pull request when a task is ready for review', { hint: 'Commits all changes and pushes a new branch to GitHub, never to main and never forced.', words: 'github pr push commit branch', help: 'When a task moves to Ready for review in a project on GitHub, Trace waits for the project\u2019s checks to pass, then commits, pushes to a new branch and opens a pull request with a summary for you to merge. It needs GitHub signed in.' }),
    sw('watch-prs', 'Watch each task\u2019s pull request', { hint: 'Every 2 minutes: failing checks go back to the agent to fix; passing checks, reviews and a merge come to you.', words: 'github pr checks ci review merge notify' }),
    sw('cleanup', 'Clean up finished work by itself', { hint: 'When a task\u2019s pull request is merged, the task moves to Done and its worktree is removed if nothing in it would be lost.', words: 'cleanup tidy worktree remove merged done archive' }),
  ] });
  const worktreesCard = () => card({ id: 'worktrees', title: 'Managed Git worktrees', icon: 'branch', adv: true, rows: [block('', `<ul class="list">${item('<strong>sm-ui</strong><small><code>small-ui</code> · bound to no channel · clean</small>', btn('Remove', 'secondary'), { s: 'sm-ui worktree' })}${item('<strong>review-162-look</strong><small><code>review-162-look</code> · CH2 works in it</small>', '<span class="badge">In use</span>', { s: 'review worktree' })}</ul>`, { adv: true, words: 'branch worktree remove managed git', help: 'Removal refuses worktrees with changes, ignored files, or channel bindings and preserves branches and committed work.' })] });

  const SECTIONS = [
    { id: 'agents', group: 'Agents', title: 'Agents', icon: 'bot', about: 'The coding agents your channels run, and what they may do by themselves.', glance: '4 on · 4 signed in', cards: () => [
      card({ id: 'agents-list', title: 'Your agents', icon: 'bot', caption: 'Switch one off and it is not offered for new channels, Round Table seats or plan limits. Its open channels keep working.', rows: [block('', agentList({}), { words: 'engines agents use claude codex gemini hermes add custom', help: 'An engine you switch off is not offered for new channels, Round Table seats or Accounts, and Trace stops running it for plan limits, suggested replies and version checks. Its history, usage and transcripts stay. On this computer only.' })] }),
      card({ id: 'may-do', title: 'What agents may do', icon: 'shield', rows: mayDo() }),
    ] },
    { id: 'accounts', group: 'Agents', title: 'Accounts', icon: 'user', about: 'Sign in to the CLIs, and choose a Claude account for each channel.', glance: '4 of 4 signed in', cards: () => [
      card({ id: 'signins', title: 'Sign-ins', icon: 'user', caption: 'Login status only. Starting a channel and model access are checked separately.', actions: btn('Refresh', 'secondary', 'update'), rows: accountRows() }), profilesCard(),
    ] },
    { id: 'memory', group: 'Agents', title: 'Memory and rules', icon: 'book', about: 'What every agent remembers between channels, and the instructions they all follow.', glance: 'Memory on · rules in 3 projects', cards: () => [memoryCard(), rulesCard()] },
    { id: 'tools', group: 'Agents', title: 'Tools', icon: 'plug', about: 'MCP servers, skills, plugins and VS Code: what your agents can reach.', glance: '4 servers · 14 skills', cards: toolsCards },
    { id: 'tasks', group: 'Agents', title: 'Tasks and checks', icon: 'checks', about: 'Checks after each turn, pull requests, and tidying up when work is merged.', glance: 'Checks and pull requests on', cards: () => [tasksCard(), worktreesCard()] },
    { id: 'devices', group: 'Trace', title: 'Phone and computers', icon: 'phone', about: 'Use Trace from your phone, and share settings and channels between your computers.', glance: '1 phone · MacBook Air linked', cards: () => [
      card({ id: 'phone', title: 'Phone access', icon: 'phone', badge: '<span class="badge success dot">Ready</span>', caption: 'Phones connect through Tailscale, your private network; nothing is opened to the internet.', rows: [
        sw('phone', 'Allow paired phones to read and type into channels', { words: 'mobile iphone android remote tailscale', help: 'Tailscale is a private network for your own devices. Each phone must also be paired here, and can be removed at any time.' }),
        block('Paired phones', `<ul class="list">${item('<strong>iPhone</strong><small>Paired 3 Dec · last seen 4 minutes ago</small>', `<label class="mini">Can start and stop agents <button class="sw small" role="switch" data-k="phone-start" aria-checked="true" aria-label="Can start and stop agents"></button></label>${btn('Send test alert', 'secondary')}<button class="quiet" type="button">${I('x')}Remove</button>`, { s: 'iphone phone paired test alert remove can start and stop agents' })}</ul><div class="row-actions">${btn('Pair a phone', 'secondary', 'plus')}</div>`, { words: 'pair qr code phone devices test alert', help: 'Can start and stop agents lets a phone start, stop, restart and add channels, write handoff notes and, on Windows with Share this screen on, see and control this screen. Either way, a paired phone can type into running channels and answer approvals.' }),
      ] }),
      card({ id: 'computers', title: 'Other computers', icon: 'laptop', caption: 'Watch, type into, start and stop the channels on your other computers, each in its own tab.', rows: [
        block('', `<ul class="list">${item('<strong>MacBook Air</strong><small>Connected · Trace 1.64.0 · 2 channels</small>', `<span class="word ok">Linked</span>${btn('Open', 'secondary')}<button class="quiet" type="button">Unlink</button>`, { lead: `<span class="avatar c-accent" aria-hidden="true">${I('laptop')}</span>`, s: 'macbook air mac linked' })}${item('<strong>Windows PC</strong><small>This computer</small>', '<span class="badge">This computer</span>', { lead: `<span class="avatar c-accent" aria-hidden="true">${I('monitor')}</span>`, s: 'windows pc this computer' })}</ul><div class="row-actions">${btn('Show link code', 'secondary')}</div>`, { words: 'link mac pc laptop remote other computers link code', help: 'The other computer reaches this one the same way your phone does. Every link needs a code made on the computer being linked to.' }),
        sw('remote-start', 'Let my other computers start Trace here', { hint: 'A Trace service starts when you sign in to Windows, so it works while Trace is closed.', words: 'start trace remote restart update' }),
        sw('share-screen', 'Let linked computers see and control this screen', { on: false, hint: 'To share this screen, this computer must be on, awake and unlocked.', words: 'share this screen screen sharing remote control' }),
        sw('share-admin', 'Also control apps running as administrator', { on: false, adv: true, dep: 'share-screen', words: 'administrator admin elevated' }),
      ] }),
      card({ id: 'sync', title: 'Sync between computers', icon: 'cloud', badge: '<span class="badge success dot">Synced 2 minutes ago</span>', caption: 'Settings, rules, templates, custom agents and usage follow you through Google Drive. Running channels and recorded output stay on each computer.', rows: [
        sw('sync', 'Sync settings, rules, templates and usage between computers', { hint: 'Turn it on with the same folder on each computer.', words: 'google drive sync' }),
        path('drive', 'Local Drive folder', { value: 'G:\\My Drive\\Coding Hub', hint: 'Trace mirrors handoff notes into a subfolder; Drive for desktop uploads them.', words: 'google drive choose folder memory sync' }),
        field('folder-id', 'Drive folder ID', (id) => `<input id="${id}" type="text" class="wide mono" data-k="folder-id" value="1aB2cD3eF4gH5iJ6kL7mN8oP">`, { adv: true, hint: 'For reference only.', words: 'google drive id' }),
        block('', `<div class="row-actions">${btn('Sync now', 'secondary', 'update')}</div>`, { words: 'sync now status' }),
      ] }),
    ] },
    { id: 'alerts', group: 'Trace', title: 'Alerts and budget', icon: 'bell', about: 'When Trace tells you something, and how much you want to spend in a day.', glance: '$8.40 of $20 today', cards: () => [
      card({ id: 'alerts', title: 'Alerts', icon: 'bell', rows: [sw('alerts', 'Desktop notifications', { hint: 'When a channel needs you or fails while Trace is not in front, or a limit gets close.', words: 'alerts notify needs you' })] }),
      card({ id: 'budget', title: 'Daily budget', icon: 'coins', caption: 'Today: 1.24M tokens, $8.40 on this computer.', rows: [
        num('tokens', 'Daily token budget', { value: 2000000, placeholder: 'For example 2000000', unit: 'tokens', hint: 'New tokens on this computer. Leave empty for none.', words: 'limit usage spend' }),
        num('cost', 'Daily cost budget', { value: 20, placeholder: 'For example 20', unit: 'USD', hint: 'Uses your model rates. Leave empty for none.', words: 'money dollars limit spend price usd' }),
        num('warn', 'Warn at this share of a budget or plan limit', { value: 80, min: 50, max: 99, unit: '%', hint: 'Trace warns once at that share and again when it is reached. Plan limits are Claude\u2019s and Codex\u2019s own session and weekly limits.', words: 'warning percent alert' }),
      ] }),
      card({ id: 'pricing', title: 'Model pricing', icon: 'coins', adv: true, caption: 'Your own rates, in USD per million tokens. Without them, costs come from the published prices (checked 1 Dec 2026).', rows: [block('', `<table class="table"><thead><tr><th>Model ID</th><th class="n">Input</th><th class="n">Output</th><th class="n">Cache read</th><th class="n">Cache write</th></tr></thead><tbody><tr><td><code>claude-opus-5-5</code></td><td class="n">5.00</td><td class="n">25.00</td><td class="n">0.50</td><td class="n">6.25</td></tr></tbody></table><div class="row-actions">${btn('Add my own rate', 'secondary', 'plus')}</div>`, { adv: true, words: 'rates price cost per million tokens model pricing' })] }),
    ] },
    { id: 'appearance', group: 'Trace', title: 'Appearance and keyboard', icon: 'type', about: 'How big Trace draws, its terminals, and its keys.', glance: '100% · comfortable', cards: () => [
      card({ id: 'display', title: 'Display', icon: 'monitor', rows: [
        seg('scale', 'Interface scale', ['80%', '90%', '100%', '110%', '125%'], { value: '100%', hint: 'On small windows, lower the scale or use compact density. Ctrl+= and Ctrl+- change it too.', words: 'zoom size bigger smaller display text theme appearance look' }),
        seg('density', 'Information density', ['Comfortable', 'Compact'], { value: 'Comfortable', words: 'compact comfortable spacing display' }),
        sw('contrast', 'Higher contrast', { on: false, hint: 'Draws every frame and raises the dimmest marks.', words: 'accessibility colour color display theme' }),
        sw('advanced', 'Show advanced tools', { hint: 'Off, Trace shows only what you need day to day. On, it also shows AI coaching, verification profiles, MCP servers, event hooks, worktree details, model pricing and more settings.', words: 'simple mode hidden more settings coaching verification memory rules mcp advanced' }),
      ] }),
      card({ id: 'terminal', title: 'Terminal', icon: 'term', rows: [
        num('font', 'Terminal font size', { value: 13, min: 10, max: 22, unit: 'px', words: 'text size letters' }),
        sw('font-fit', 'Smaller on a laptop\u2019s screen', { hint: 'Left at 13, terminals show at 12 on a laptop\u2019s screen, for more lines.', words: 'terminal font size laptop' }),
        sw('webgl', 'Enable terminal WebGL acceleration', { on: false, adv: true, restart: true, hint: 'Off (software rendering) is steadier.', words: 'gpu graphics rendering' }),
      ] }),
      card({ id: 'keys', title: 'Keyboard shortcuts', icon: 'keyboard', rows: [block('', `<dl class="keys"><dt><kbd>Ctrl+1\u20268</kbd></dt><dd>Focuses a channel</dd><dt><kbd>F1</kbd></dt><dd>Opens help</dd><dt><kbd>Ctrl+=</kbd> <kbd>Ctrl+-</kbd></dt><dd>Makes all of Trace bigger or smaller; <kbd>Ctrl+0</kbd> goes back to 100%</dd><dt><kbd>Ctrl+Shift+F</kbd></dt><dd>Searches local context</dd><dt><kbd>Ctrl+Shift+P</kbd></dt><dd>Opens commands</dd></dl>`, { words: 'keys hotkeys keyboard shortcuts' })] }),
    ] },
    { id: 'starting', group: 'Trace', title: 'Starting and quitting', icon: 'power', about: 'What Trace does when it opens, when its window closes, and when it quits.', glance: 'Channels keep running', cards: () => [
      card({ id: 'start', title: 'Starting and quitting', icon: 'power', rows: [
        sw('tray', 'Keep running when the window is closed', { hint: 'Closing the window hides Trace in the tray (the menu bar on a Mac); channels keep going.', words: 'tray menu bar background close hide' }),
        sw('login', 'Open Trace when you sign in', { hint: 'Starts in the tray so your devices reach it after a restart. Set on each computer.', words: 'startup start login boot autostart' }),
        sw('quit-warn', 'Ask before quitting while other devices use this computer', { hint: 'Quitting cuts off your phones and other computers until Trace opens again here.', words: 'quit exit warning confirm' }),
        sw('runner', 'Keep channels running after Trace quits', { hint: 'Terminal channels, in the installed app.', applies: 'New channels use this', words: 'background quit exit crash runner' }),
        sw('chats-runner', 'Keep chats running after Trace quits too', { on: false, dep: 'runner', hint: 'New Claude Code and Codex chats, not Round Tables. Trace picks each one up where it is when it opens again.', words: 'background quit exit crash chat' }),
        sw('resume', 'Start channels again when Trace opens', { hint: 'Agents resume their saved conversations; shells start afresh, without the programs in them.', words: 'resume restore restart conversations' }),
      ], how: ['While Trace is in the tray, channels, the phone and alerts keep going. Quit in the tray, or with the app menu on a Mac, stops them; with that setting off, closing the window stops every channel.', 'Terminal channels can run in a small background part of Trace, so quitting, closing by mistake, a crash or an update does not stop them: Trace picks them up, with their screens, when it opens.'] }),
    ] },
    { id: 'updates', group: 'This computer', title: 'Updates and support', icon: 'update', about: 'This copy of Trace: its version, its updates, and reports for when something goes wrong.', glance: 'Trace 1.64.0 · up to date', cards: () => [
      card({ id: 'app-updates', title: 'Application updates', icon: 'update', badge: '<span class="badge success dot">Up to date</span>', rows: [
        sw('auto-update', 'Automatically check for and download stable releases', { hint: 'Checks contact GitHub every four hours, without your files or channels.', words: 'updates version upgrade download automatic' }),
        sw('install-quit', 'Install a downloaded update when Trace quits', { words: 'install update quit' }),
        block('', `<div class="row-actions">${btn('Check for updates', 'secondary', 'update')}<button type="button" class="quiet">${I('out')}Open downloads page</button></div>`, { words: 'check for updates new release' }),
      ] }),
      card({ id: 'running', title: 'Running application', icon: 'monitor', rows: [block('', '<dl class="facts"><dt>Version</dt><dd>Trace 1.64.0 · Electron 39.2.4</dd><dt>Executable</dt><dd><code>C:\\Users\\you\\AppData\\Local\\Programs\\ai-coding-hub\\Trace.exe</code></dd><dt>Active local data</dt><dd><code>C:\\Users\\you\\.coding-hub</code></dd></dl>', { words: 'version executable folder edition about running application' })] }),
      card({ id: 'support', title: 'Support', icon: 'buoy', rows: [
        block('Export a support report', `<div class="s-control"><select aria-label="Support report engine"><option>Codex</option><option>Claude</option></select>${btn('Export diagnostic report', 'secondary')}</div>`, { hint: 'Versions and redacted CLI checks only; no output, prompts, credentials, environment or settings.', words: 'diagnostic help problem support report' }),
        block('Application stability & crash diagnostics', `<div class="row-actions">${btn('Show crash diagnostics', 'secondary')}</div>`, { hint: 'Lifecycle records help distinguish an application crash from a normal CLI exit.', words: 'crashes stalls freeze hang lifecycle' }),
        block('Release integrity', `<div class="row-actions">${btn('Check running executable signature', 'secondary')}</div>`, { words: 'signature publisher signed installer' }),
      ] }),
    ] },
    { id: 'data', group: 'This computer', title: 'Backup and data', icon: 'database', about: 'Copies of what Trace keeps on this computer, and where it keeps it.', glance: 'Last backup yesterday', cards: () => [
      card({ id: 'backup', title: 'Local backup and recovery', icon: 'database', caption: 'Holds settings, history, usage, rules, memory, tasks and verification profiles. Never CLI credentials or project files.', rows: [
        sw('backup-logs', 'Include session output logs', { on: false, words: 'backup logs output' }),
        block('', `<div class="row-actions">${btn('Create local backup', 'primary')}${btn('Import and restore backup', 'secondary')}</div><ul class="list">${item('<strong>7 Dec 2026, 18:02</strong><small>12.4 MiB · verified</small>', `<button class="quiet" type="button">Export</button><button class="quiet" type="button">Restore</button>`, { s: 'backup' })}${item('<strong>1 Dec 2026, 09:40</strong><small>11.9 MiB · verified</small>', `<button class="quiet" type="button">Export</button><button class="quiet" type="button">Restore</button>`, { s: 'backup' })}</ul>`, { words: 'backups restore export import copy local backup and recovery', help: 'Stop channels and verification first. Backups are unencrypted, up to 64 MiB and 10,000 files, 50 kept. Restore makes a new copy; current data stays.' }),
      ] }),
      card({ id: 'storage', title: 'Local storage', icon: 'folder', badge: '<span class="badge success dot">Workspace saved</span>', rows: [block('', '<dl class="facts"><dt>SQLite database</dt><dd><code>C:\\Users\\you\\.coding-hub\\hub.sqlite</code></dd><dt>Session output</dt><dd><code>C:\\Users\\you\\.coding-hub\\logs</code></dd><dt>Retention</dt><dd>Up to 200 completed runs for 30 days · 8 MiB per run</dd></dl>', { words: 'database sqlite logs session output retention where data folder storage' })] }),
    ] },
  ];
  const GROUPS = ['Agents', 'Trace', 'This computer'];

  /* ---------- The frame: Trace's top bar and status bar, with one Settings button where Agent setup was ---------- */
  function frame(inner) {
    return `<div class="app"><header class="topbar">
      <span class="tb-brand"><svg aria-hidden="true"><use href="#keycap"/></svg>Trace</span>
      <button class="tb-project tb-hide-s" type="button">${I('folder')}Coding-Hub${I('chev')}</button>
      <nav class="tb-tabs" aria-label="Views"><button class="tb-tab" type="button">Workspace</button><button class="tb-tab" type="button">Changes</button><button class="tb-tab" type="button">Tasks</button><button class="tb-tab" type="button">Bots</button><button class="tb-tab" type="button">Projects</button><button class="tb-tab" type="button">Insight${I('chev')}</button></nav>
      <div class="tb-right"><span class="tb-cmd">${I('search')}<span>Commands</span><kbd>Ctrl+Shift+P</kbd></span><button class="tb-icon" type="button" aria-label="Help">${I('help')}</button>
      <button class="tb-settings on" type="button" aria-current="page">${I('gear')}<span class="tb-hide-s">Settings</span></button><button class="button primary" type="button">${I('plus')}Channel</button></div></header>
      <main class="main">${inner}</main>
      <footer class="statusbar"><span class="sb-chip" style="color:var(--tr-ch-claude)"><span class="sb-dot"></span><b>CH1</b> Working</span><span class="sb-chip" style="color:var(--tr-fg-dim)"><span class="sb-dot"></span><b>CH2</b> Idle</span><span class="sb-chip" style="color:var(--tr-st-waiting)"><span class="sb-dot"></span><b>CH3</b> Needs you</span><span class="sb-chip sb-hide-s" style="color:var(--tr-ch-hermes)"><span class="sb-dot"></span><b>CH4</b> Working</span>
      <span class="sb-right"><span class="sb-chip sb-hide-s">Saved</span><span class="sb-chip"><b>1.24M</b> tok · <b>$8.40</b></span><span class="sb-chip sb-hide-s">Claude ${level(61, 5)} 61%</span><span class="sb-chip sb-hide-s">Codex ${level(78, 5)} 78%</span></span></footer></div>`;
  }

  /* ---------- Behaviour: switches, segments and fields save at once and say so ---------- */
  function flash(from) {
    const scope = from.closest('.s-row, .item, .agent-panel-head, [data-saved-scope]'); const note = scope && scope.querySelector('.saved'); if (!note) return;
    note.classList.add('show'); clearTimeout(note._t); note._t = setTimeout(() => note.classList.remove('show'), 2500);
  }
  function syncDeps(root) {
    root.querySelectorAll('[data-dep]').forEach((row) => { const on = root.querySelector(`.sw[data-k="${row.dataset.dep}"]`); const off = on && on.getAttribute('aria-checked') !== 'true'; const sw = row.querySelector('.sw'); if (sw) sw.disabled = off; row.style.opacity = off ? '.6' : ''; });
  }
  function bind(root, hooks = {}) {
    root.querySelectorAll('.sw[data-restart]').forEach((b) => { b.dataset.was = b.getAttribute('aria-checked'); });
    root.addEventListener('click', (e) => {
      const sw = e.target.closest('.sw');
      if (sw && !sw.disabled) {
        const on = sw.getAttribute('aria-checked') !== 'true'; root.querySelectorAll(`.sw[data-k="${sw.dataset.k}"]`).forEach((s) => s.setAttribute('aria-checked', String(on)));
        if (sw.dataset.restart) { const line = sw.closest('.s-row').querySelector('.restart'); if (line) line.hidden = String(on) === sw.dataset.was; }
        if (sw.dataset.k === 'advanced') document.body.classList.toggle('simple', !on);
        syncDeps(root); flash(sw); hooks.change && hooks.change(sw.dataset.k, on); return;
      }
      const seg = e.target.closest('.seg button');
      if (seg) { seg.parentElement.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === seg))); flash(seg); }
    });
    root.addEventListener('change', (e) => { if (e.target.matches('input, select')) flash(e.target); });
    root.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input[type=number], input[type=text]')) { e.target.blur(); } });
    syncDeps(root);
  }

  /* ---------- Search: every typed word in a setting's words ---------- */
  const words = (q) => q.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (el, q) => { const w = words(q); const text = (el.dataset.s || '') + ' ' + (el.textContent || '').toLowerCase(); return w.length > 0 && w.every((x) => text.includes(x)); };
  /** Marks the typed words in a setting's label (and puts the label back as it was when the search changes). */
  function mark(el, q) {
    const label = el.querySelector('.s-label, .item-main strong'); if (!label) return;
    if (label.dataset.orig == null) label.dataset.orig = label.innerHTML;
    let html = label.dataset.orig; if (q) words(q).forEach((w) => { html = html.replace(new RegExp(`(?![^<]*>)(${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'), '<mark>$1</mark>'); });
    label.innerHTML = html;
  }
  const params = new URLSearchParams(location.search);
  function start(build) { document.body.insertAdjacentHTML('afterbegin', SPRITE); document.body.classList.toggle('shot', params.has('shot')); build(); }
  window.TS = { I, esc, AGENTS, SECTIONS, GROUPS, card, sw, field, num, sel, seg, block, item, btn, avatar, level, agentItem, agentList, mayDo, memoryCard, rulesCard, accountRows, profilesCard, toolsCards, tasksCard, worktreesCard, frame, bind, flash, matches, mark, words, params, start };
})();
