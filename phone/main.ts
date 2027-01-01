// The desktop's fonts, shipped with the app (src/fonts): the phone never fetches one.
import '../src/fonts/fonts.css';
import '@xterm/xterm/css/xterm.css';
import '../src/tokens.css';
import './phone.css';
import { undoQuestion, undoSaid, type UndoPreview, type UndoResult, type UndoStatus } from '../shared/undo';
import { ENGINE_ICON, iconSvg } from './icons';
import type { PhoneScreen, ScreenLinks } from './screens';
import { closeSheets, openSheet } from './sheets';
import { drawKeyed } from './keyed';
import { answerAsk, askFacts, askWords, assistantsLine, pauseAssistants } from './assistants';
import { askLength, CONNECTOR_ARM_MS, type RemoteAssistants } from '../shared/connector';
import { followTextScale } from './text-scale';
import type { Terminal } from '@xterm/xterm';
import type { FitAddon } from '@xterm/addon-fit';
import { measureLikeTheCLIs } from '../shared/terminal-width';
import { ENGINE_CURSOR, TERMINAL_FONT, TERMINAL_THEME } from '../src/runtime/terminal-theme';
import { lockChecker, unlockScreen, type KeyStroke } from '../src/runtime/screen-channel';
import { typedKeys } from './typing';
import type RFB from '@novnc/novnc';
import type { ChannelEngine, SeatEngine } from '../shared/types';
import { BOT_CHAT_LIMIT, type RemoteBotChat } from '../shared/bot-chat';
import { PAIRING_PREFIX, START_TEXT, type RemoteStart, type ChannelTranscript, type RemoteChannel, type RemoteChannelFactsMap, type RemoteChannelChange, type RemoteMe, type RemoteProject, type RemoteTask, type RunContext } from '../shared/remote';
import { type ModelChoice, defaultReasoningLabel, effortChoices, effortFor, effortLabel, LIVE_NOTE, modelLabel } from '../shared/model-name';
import { previewLabel } from '../shared/app-preview';
import { askProjects, addChannel, changeChannel, channelSettings, projects, startModels, chat, control, meOn, whoAmI, activeTarget, alertReplies, alertsNow, alertsSupported, startWork, makeCopy, aside, openRoundTable, roundTables, undoTurn, api, collectKeys, releaseChannel, seeChannel, sizeChannel, disableAlerts, enableAlerts, follow, homeName, INPUT_LIMIT, pair, revive, send, token, unpair, Unpaired, type StreamEvent, type Target } from './api';
import { draftStore } from './drafts';
import { NewWork, offered, offeredEfforts } from './new-work';
import { OwnCopies, type AskedCopy } from './copies';
import { joinMessages } from '../shared/attached-files';
import { betweenTurns } from '../shared/channel-state';
import { dismissedRuns, dismissRuns, restartLabel, restartWarning, updatedWords } from '../src/runtime/updated-agents';
import { atPhoneSize, FIT_KEY, replayAsks, takenBack } from './size';
import { switcherOrder } from './switcher';
import { ANSWERED, approvalKeys } from '../shared/terminal-approval';
import { PHONE_ACCESS_PLACE, WATCH_ONLY } from '../shared/settings-index';
import { BOT_CHATS_EVENT, chosenFolder, folderOptions, channelState, pruneAnswered, repliesSeen, waitingAnswer, needsFullAccessConfirm, fullAccessWords, contextOf, changeable, duplicates, factWords, pastesPicture, pictureProblem, stateTone, STATE_WORD, tabOutdated, taskFlag, watchesOnly } from './state';
import { dictationSupported, listenInto, withSpoken } from '../src/runtime/dictation';
import { openSimpleTable } from '../src/runtime/remote-table';

/** The phone has no Higher contrast switch: it follows the phone's own setting (iOS Increase Contrast), as it changes. */
const moreContrast = matchMedia('(prefers-contrast: more)');
const followContrast = () => { document.documentElement.dataset.contrast = moreContrast.matches ? 'high' : 'normal'; };
followContrast(); moreContrast.addEventListener('change', followContrast);
followTextScale();

/** Keys a CLI prompt usually needs, which a phone keyboard does not offer. */
/** In three rows, all in view without scrolling and each key at least 44 px wide: the named keys, the arrows, the usual answers. */
type Key = { label: string; name?: string; data: string };
/** The keys always shown: one row, so the terminal keeps the screen (herdr gives a phone's screen to the panes). */
const MAIN_KEYS: Key[] = [{ label: 'Enter', data: '\r' }, { label: 'Esc', data: '\x1b' }, { label: 'Ctrl C', data: '\x03' }, { label: '↑', name: 'Up', data: '\x1b[A' }, { label: '↓', name: 'Down', data: '\x1b[B' }];
/** Under More. Shift+Tab switches Claude Code's mode (plan, auto-accept); a phone keyboard has neither it nor a reliable Backspace here. */
const MORE_KEYS: Key[][] = [
  [{ label: 'Tab', data: '\t' }, { label: 'Shift Tab', data: '\x1b[Z' }, { label: '⌫', name: 'Backspace', data: '\x7f' }, { label: '←', name: 'Left', data: '\x1b[D' }, { label: '→', name: 'Right', data: '\x1b[C' }],
  [{ label: '1', data: '1' }, { label: '2', data: '2' }, { label: '3', data: '3' }, { label: 'y', data: 'y' }, { label: 'n', data: 'n' }],
];
const MORE_KEY = 'trace-remote-more';
const ENGINE = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini', custom: 'Agent', shell: 'Terminal' } as const;

type Child = Node | string | false | null | undefined;
/** A DOM element with properties (`className`, `onclick`, …), `data-` and `aria-` attributes, and children. */
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: { dataset?: Record<string, string>; aria?: Record<string, string>; [property: string]: unknown } = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const { dataset, aria, ...rest } = props; const element = Object.assign(document.createElement(tag), rest);
  for (const [key, value] of Object.entries(dataset ?? {})) element.dataset[key] = value;
  for (const [key, value] of Object.entries(aria ?? {})) element.setAttribute(key === 'role' ? 'role' : `aria-${key}`, value);
  element.append(...children.filter((child): child is Node | string => Boolean(child)));
  return element;
}

const app = document.getElementById('app')!;
/** iOS can overlay the keyboard without resizing the page. Use its visible height only while editing.
 * On blur or restore, let CSS follow the window even if the last viewport event was for an open keyboard. */
{
  const view = window.visualViewport;
  if (view) {
    const sync = () => {
      const style = document.documentElement.style;
      if (view.scale === 1 && view.height > 0 && document.activeElement?.matches('.chat-host :is(textarea, input, [contenteditable="true"])')) {
        style.setProperty('--keyboard-height-limit', Math.round(view.height) + 'px');
      } else style.removeProperty('--keyboard-height-limit');
    };
    view.addEventListener('resize', sync); window.addEventListener('resize', sync);
    window.addEventListener('pageshow', sync); document.addEventListener('focusin', sync);
    document.addEventListener('focusout', () => document.documentElement.style.removeProperty('--keyboard-height-limit'));
  }
}
/** Why the computer did not answer when last asked; '' while connected, or when a connection has only just dropped. */
let unreachable = '';
let channels: RemoteChannel[] = []; let current: string | null = null; let run: string | null = null;
/**
 * xterm and the chat view load when a channel first needs them, not before the channel list (the bundle was one 683 kB
 * file: audit P2), and are fetched in the background once the list is shown (preloadChannels), so a channel still opens at once.
 */
type ChatModule = typeof import('./chat'); type XtermModule = { Terminal: typeof import('@xterm/xterm').Terminal; FitAddon: typeof import('@xterm/addon-fit').FitAddon };
let chatModule: ChatModule | null = null; let xtermModule: XtermModule | null = null;
const loadChat = () => import('./chat').then((module) => { if (!chatModule) module.keepDrafts(drafts.under('chat:'), (key, text) => drafts.set(`chat:${key}`, text)); chatModule = module; return module; });
const loadXterm = () => Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')]).then(([xterm, fit]) => { xtermModule = { Terminal: xterm.Terminal, FitAddon: fit.FitAddon }; return xtermModule; });
/** Usage, Tasks, History and More (React) load when a tab first opens them, not with the channel list (audit A6: React was a third of the first file). */
type ScreensModule = typeof import('./screens'); let screensModule: ScreensModule | null = null;
const loadScreens = () => import('./screens').then((module) => { screensModule = module; return module; });
let preloaded = false;
function preloadChannels() { if (preloaded) return; preloaded = true; setTimeout(() => { void loadXterm().catch(() => {}); void loadChat().catch(() => {}); void loadScreens().catch(() => {}); }, 2000); }
let stop: (() => void) | null = null; let terminal: Terminal | null = null; let fit: FitAddon | null = null; let connected = false;
/** The other computer the phone is talking to directly while this app's own computer is off, if any. */
let via: string | null = null;
/** Unsent messages, kept on this phone until they are sent: a terminal's by its channel, a chat's after `chat:` (loadChat), and work not started yet (NEW_WORK). */
const drafts = draftStore(() => localStorage); const NEW_WORK = 'new';
/** A channel an alert asked to open that the phone has not heard of yet: opened when the next channel list has it. */
let opening: string | null = null;
/** Who this phone is to the computer: whether it may start and stop agents (null until asked). */
let me: RemoteMe | null = null;
/** Removes the chat view shown for a chat channel, when there is one. */
let unmountChat: (() => void) | null = null;
const closeChat = () => { unmountChat?.(); unmountChat = null; };
/** Removes the React screen shown under a tab (Usage, Tasks, History, More), when there is one. */
let unmountScreen: (() => void) | null = null;
/**
 * The tab's screen as mounted: whether this phone could start agents then, and how to mount it again. A screen opened
 * before the computer said (a bot's alert opening the app), or shown while the setting changed there, stayed watch-only
 * until the person left the tab: nothing drew it again.
 */
let shownTab: { canRun: boolean; again: () => void } | null = null;
const closeScreen = () => { unmountScreen?.(); unmountScreen = null; shownTab = null; };
/** What this phone may do became known or changed: the tab shown is mounted again, only when that differs from what it was mounted with (it loses what was typed in it). */
function tabAgain() { if (shownTab && tabOutdated(shownTab.canRun, me)) shownTab.again(); }

/** The phone's sections, along the bottom as on the redesign: each a stroke icon and a word. */
type Tab = 'channels' | 'usage' | 'tasks' | 'history' | 'more';
const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: 'channels', label: 'Channels', icon: '<rect x="3" y="4" width="18" height="16"/><path d="M7 9l3 3-3 3M12 15h5"/>' },
  { id: 'usage', label: 'Usage', icon: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>' },
  { id: 'tasks', label: 'Tasks', icon: '<path d="M9 6h11M9 12h11M9 18h11M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2"/>' },
  { id: 'history', label: 'History', icon: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>' },
  { id: 'more', label: 'More', icon: '<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>' },
];
/** A bot may be waiting in a different team. Refresh on reconnect and on bot chat changes, including answers elsewhere. */
let botWaits = 0; let botRead = 0;
function showBotCount(node: HTMLElement) {
  node.hidden = !botWaits; node.textContent = botWaits ? String(botWaits) : '';
  node.parentElement?.setAttribute('title', botWaits ? (botWaits === 1 ? '1 bot needs you' : botWaits + ' bots need you') : '');
  return node;
}
function botCount() { return showBotCount(h('span', { className: 'bot-attention-count', aria: { hidden: 'true' } })); }
async function readBotAttention() {
  const ticket = ++botRead;
  try {
    const list = await (await api('/api/bot-chats')).json() as RemoteBotChat[];
    if (ticket !== botRead || !Array.isArray(list)) return;
    botWaits = list.filter((chat) => chat.running && chat.waiting).length;
  } catch { if (ticket !== botRead) return; botWaits = 0; }
  document.querySelectorAll<HTMLElement>('.bot-attention-count').forEach(showBotCount);
}
function tabBar(active: Tab) {
  return h('nav', { className: 'tabbar', aria: { label: 'Sections' } }, ...TABS.map((tab) => {
    const button = h('button', { type: 'button', className: tab.id === active ? 'active' : '', aria: { current: tab.id === active ? 'page' : 'false' }, onclick: () => { if (tab.id === 'channels') showList(); else showTab(tab.id); } });
    // Fixed markup: the icon is ours, not data.
    button.innerHTML = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">${tab.icon}</svg>`;
    button.append(h('span', {}, tab.label));
    if (tab.id === 'more') button.append(botCount());
    return button;
  }));
}
/** More holds three pages, Memory, Bots (docs/bots.md) and Settings: the one shown is pressed. */
type MorePage = 'memory' | 'bots' | 'project' | 'settings';
const MORE_PAGES: { id: MorePage; label: string }[] = [{ id: 'memory', label: 'Memory' }, { id: 'bots', label: 'Bots' }, { id: 'project', label: 'Project' }, { id: 'settings', label: 'Settings' }];
function morePages(shown: MorePage) {
  // Underlined tabs, as the computer's (Midnight, section 3), not three outlined buttons.
  const page = (item: { id: MorePage; label: string }) => h('button', { type: 'button', className: item.id === shown ? 'active' : '', aria: { current: item.id === shown ? 'page' : 'false' }, onclick: () => { if (item.id !== shown) showTab('more', item.id); } }, item.label, item.id === 'bots' ? botCount() : null);
  return h('nav', { className: 'more-pages', aria: { label: 'More' } }, ...MORE_PAGES.map(page));
}
/** Usage, Tasks, History or More: a screen of this computer's state (phone/screens.tsx) above the tabs. */
/** `bot`: the bot an alert was about, shown first on the Bots page (docs/bots.md, section 14). */
function showTab(tab: Exclude<Tab, 'channels'>, page: MorePage = 'memory', bot: string | null = null) {
  closeSheets(); leaveScreen(); leaveChannel(); disposeTerminal(); closeChat(); closeScreen(); current = null; run = null; shownChat = null;
  const label = TABS.find((item) => item.id === tab)!.label;
  const screen = h('div', { className: 'screen-host' });
  // With more than one computer, which one these are from: the one the phone is connected to, whichever the channel
  // list is showing (before 1.31.6 nothing said so, and picking another computer for the list did not change them).
  const from = activeTarget().name ?? homeName(); const many = new Set(channels.flatMap((channel) => channel.computer ? [channel.computer.id] : [])).size > 1;
  const main = h('main', { className: 'list' }, h('h1', {}, label), tab === 'more' ? morePages(page) : '', many && from ? h('p', { className: 'dim tab-computer' }, `From ${from}, the computer this phone is connected to`) : '', directNotice(), screen);
  app.replaceChildren(header(), main, tabBar(tab));
  // A bot's chat opens as any channel does, once the channel list has it.
  const which: PhoneScreen = tab !== 'more' ? tab : page;
  const links: ScreenLinks = { hasChannel: (sessionId) => channels.some((channel) => channel.sessionId === sessionId), channelChoices: () => channels.filter((channel) => !channel.computer || channel.computer.id === me?.computer).map((channel) => ({ sessionId: channel.sessionId, label: `CH${channel.channel} · ${channel.title}` })), openAlerts: () => { showList(); requestAnimationFrame(() => document.getElementById('alerts-title')?.scrollIntoView({ block: 'center' })); } };
  const mount = (module: ScreensModule) => {
    const canRun = me?.canRun ?? false;
    unmountScreen = module.mountScreen(screen, which, canRun, (sessionId) => { if (channels.some((channel) => channel.sessionId === sessionId)) showChannel(sessionId); }, bot, links, (botId, name) => void showBotChat(botId, name));
    shownTab = { canRun, again: () => { if (!screen.isConnected) return; closeScreen(); mount(module); } };
  };
  if (screensModule) mount(screensModule);
  else {
    screen.append(h('p', { className: 'dim', aria: { role: 'status' } }, 'Loading…'));
    void loadScreens().then((module) => { if (screen.isConnected && !unmountScreen) { screen.replaceChildren(); mount(module); } }, () => { if (screen.isConnected) screen.replaceChildren(h('p', { className: 'error', aria: { role: 'alert' } }, 'This page could not be opened. Check the connection, then try again.')); });
  }
  listen(null);
}
/** The chat shown, as it was when it was drawn: it is drawn again when that chat starts, stops or restarts. */
let shownChat: string | null = null;
/** What a shown chat is drawn for: its run, whether it runs, and whether this phone may only watch (a change draws it again). */
const chatKey = (channel: RemoteChannel) => `${channel.sessionId}:${channel.runId}:${channel.running}:${watchesOnly(me)}`;

/** The card's state class: Working and Ready both draw the running edge in the engine's colour (phone.css). */
const state = (channel: RemoteChannel) => { const now = channelState(channel); return now === 'working' || now === 'ready' ? `running ${now}` : now; };
/** The state as one coloured word with its dot (Midnight: a word, not a badge), the same in the list, a channel's header and the switcher. */
const badge = (channel: RemoteChannel, className = '') => h('span', { className: `badge tag ${stateTone(channel)} ${className}` }, STATE_WORD[channelState(channel)]);
/**
 * Showing a channel marked Done, with the phone in front, is looking at it: its Done clears on the computer and every
 * other screen (herdr's shared "seen"). Once per run while it stays Done; a failed request is tried at the next change.
 */
let seenAsked = '';
function seenHere() {
  const channel = current ? channels.find((item) => item.sessionId === current) : undefined;
  if (!channel?.done || document.visibilityState !== 'visible') { if (!channel?.done) seenAsked = ''; return; }
  const key = `${channel.sessionId}:${channel.runId}`; if (key === seenAsked) return; seenAsked = key;
  void seeChannel(channel.sessionId).catch(() => { seenAsked = ''; });
}
/** An engine's avatar, as on the computer's tiles. The SVG is fixed markup, not data. */
/** A custom agent's is its initials on its colour (1.40.0), as on the computer's tiles; text, never markup. */
function avatar(engine: RemoteChannel['engine'], agent?: RemoteChannel['agent']) {
  const element = h('span', { className: `avatar ${engine}`, aria: { hidden: 'true' } });
  if (engine === 'custom') { element.textContent = agent?.initials ?? '?'; if (agent) element.style.setProperty('--tone', agent.color); return element; }
  element.innerHTML = iconSvg(ENGINE_ICON[engine]); return element;
}

/** Trace's mark: the keycap (as on the desktop's top bar) and the name. The SVG is fixed markup, not data. */
function mark(big = false) {
  const element = h('span', { className: `mark ${big ? 'big' : ''}` });
  // The app icon's keycap (scripts/make-icon.cjs, its 32 px drawing), the same as the desktop top bar's.
  element.innerHTML = '<svg width="20" height="20" viewBox="34 33 188 188" aria-hidden="true"><path transform="translate(0 16)" fill-rule="evenodd" class="mark-lip" d="M101 35H155c19.570 0 29.354 0 37.073 3.197a42 42 0 0 1 22.730 22.730c3.197 7.718 3.197 17.503 3.197 37.073V140.000c0 19.570 0 29.354 -3.197 37.073a42 42 0 0 1 -22.730 22.730c-7.718 3.197 -17.503 3.197 -37.073 3.197H101c-19.570 0 -29.354 0 -37.073 -3.197a42 42 0 0 1 -22.730 -22.730c-3.197 -7.718 -3.197 -17.503 -3.197 -37.073V98.000c0 -19.570 0 -29.354 3.197 -37.073a42 42 0 0 1 22.730 -22.730c7.718 -3.197 17.503 -3.197 37.073 -3.197ZM76 50H180A8 8 0 0 1 188 58V78A8 8 0 0 1 180 86H154A6 6 0 0 0 148 92V150A8 8 0 0 1 140 158H116A8 8 0 0 1 108 150V92A6 6 0 0 0 102 86H76A8 8 0 0 1 68 78V58A8 8 0 0 1 76 50Z"/><path class="mark-face" fill-rule="evenodd" d="M101 35H155c19.570 0 29.354 0 37.073 3.197a42 42 0 0 1 22.730 22.730c3.197 7.718 3.197 17.503 3.197 37.073V140.000c0 19.570 0 29.354 -3.197 37.073a42 42 0 0 1 -22.730 22.730c-7.718 3.197 -17.503 3.197 -37.073 3.197H101c-19.570 0 -29.354 0 -37.073 -3.197a42 42 0 0 1 -22.730 -22.730c-3.197 -7.718 -3.197 -17.503 -3.197 -37.073V98.000c0 -19.570 0 -29.354 3.197 -37.073a42 42 0 0 1 22.730 -22.730c7.718 -3.197 17.503 -3.197 37.073 -3.197ZM76 66H180A8 8 0 0 1 188 74V94A8 8 0 0 1 180 102H154A6 6 0 0 0 148 108V166A8 8 0 0 1 140 174H116A8 8 0 0 1 108 166V108A6 6 0 0 0 102 102H76A8 8 0 0 1 68 94V74A8 8 0 0 1 76 66Z"/></svg><span>Trace</span>';
  return element;
}
function header(back?: () => void, title?: Node, ...tools: Node[]) {
  return h('header', { className: 'bar' },
    back ? h('button', { className: 'icon', onclick: back, aria: { label: 'Back to channels' } }, '‹') : mark(),
    title ?? h('span'), ...tools,
    // The word is its own box: beside a channel's buttons only the dot shows, and the word stays for screen readers
    // (phone.css) instead of a box clipped 8 px wide with its word running past it.
    h('span', { className: `link ${connected ? 'on' : ''}`, aria: { live: 'polite' } }, h('span', { className: 'link-text' }, linkText())));
}

/** The version this app was built with (vite.phone.config.ts); '' in a build that does not say. */
declare const __TRACE_VERSION__: string | undefined;
const OWN_VERSION = typeof __TRACE_VERSION__ === 'string' ? __TRACE_VERSION__ : '';
const RELOADED_KEY = 'trace-remote-reloaded';
/**
 * The computer that served this app runs another version of Trace than the app was built with: after an update there,
 * the phone still runs the app it had saved, until reloaded (every release said "reload the phone app"). It reloads
 * itself once nothing is open (a channel, the screen, a sheet, something unsent that is not kept), and once per version, so a phone
 * that cannot get the new app is not reloaded over and over.
 */
let newer: string | null = null;
function computerVersion(version: string) {
  if (!OWN_VERSION || activeTarget().id || version === OWN_VERSION || sessionStorage.getItem(RELOADED_KEY) === version) return;
  newer = version; reloadWhenIdle();
}
function reloadWhenIdle() {
  if (!newer || current || viewer || drafts.atRisk() || chatModule?.hasChatDrafts() || document.querySelector('.copy-sheet')) return false;
  sessionStorage.setItem(RELOADED_KEY, newer); newer = null; location.reload(); return true;
}
/** A link's encoded part; a mistyped or cut-off link gives '' rather than a blank page. */
function decoded(value: string) { try { return decodeURIComponent(value); } catch { return ''; } }

function showPair(error = '') {
  closeSheets(); leaveScreen(); stop?.(); stop = null; disposeTerminal(); current = null; drafts.clear();
  const code = location.hash.startsWith(PAIRING_PREFIX) ? decoded(location.hash.slice(PAIRING_PREFIX.length)) : '';
  const agent = navigator.userAgent; const name = /iPhone/.test(agent) ? 'iPhone' : /iPad/.test(agent) ? 'iPad' : /Android/.test(agent) ? 'Android phone' : 'Phone';
  const codeInput = h('input', { id: 'code', value: code, autocomplete: 'one-time-code', autocapitalize: 'characters', spellcheck: false, required: true, aria: { describedby: 'pair-error' } });
  const nameInput = h('input', { id: 'name', value: name, maxLength: 60 });
  const message = h('p', { id: 'pair-error', className: 'error', aria: { role: 'alert' } }, error);
  // The code field is marked wrong while an error stands, and says which (WCAG 3.3.1).
  const failed = (text: string) => { message.textContent = text; if (text) codeInput.setAttribute('aria-invalid', 'true'); else codeInput.removeAttribute('aria-invalid'); };
  failed(error);
  const form = h('form', { className: 'pair' },
    mark(true),
    h('div', { className: 'pair-card' },
      h('h1', {}, 'Pair this phone'),
      h('p', { className: 'dim' }, `Enter the code from ${PHONE_ACCESS_PLACE} in Trace on your computer.`),
      h('label', {}, 'Pairing code', codeInput), h('label', {}, 'Name for this phone', nameInput),
      h('button', { className: 'primary', type: 'submit' }, 'Pair'), message));
  form.onsubmit = async (event) => {
    event.preventDefault(); failed('');
    try { await pair(codeInput.value.trim(), nameInput.value.trim()); history.replaceState(null, '', '/'); showList(); }
    catch (e) { failed((e as Error).message); }
  };
  app.replaceChildren(h('main', { className: 'pair-main' }, form));
}

const linkText = () => !connected ? 'Reconnecting…' : via ? `Live · ${via}` : 'Live';
function listen(sessionId: string | null) {
  stop?.();
  stop = follow(sessionId, onEvent, (value: boolean, target: Target, problem?: string) => {
    connected = value; if (value) { via = target.id ? target.name : null; void readBotAttention(); }
    // While no computer answers, the last screen stays, dimmed, and typing waits (herdr's cached panes).
    document.body.classList.toggle('offline', !value);
    for (const link of document.querySelectorAll('.link')) { link.className = `link ${value ? 'on' : ''}`; link.replaceChildren(h('span', { className: 'link-text' }, linkText())); }
    unreachable = value ? '' : problem ?? unreachable;
    for (const note of document.querySelectorAll<HTMLElement>('.offline-note')) { note.hidden = value; const words = offlineWords(); if (note.textContent !== words) note.textContent = words; }
    // While nothing is connected, the list says which computer this app is asking for and why it does not answer.
    const text = !value && problem ? problem : via ? `${homeName() ?? 'This app’s computer'} can’t be reached, so this phone is connected straight to ${via}. It switches back by itself.` : '';
    const notice = document.getElementById('direct'); if (notice) { notice.hidden = !text; notice.querySelector('.banner-text')!.textContent = text; }
    showEmpty();
    // On its own computer, the phone picks up keys to the others, so it can still reach them when this one is off.
    if (value && !target.id) void collectKeys().catch(() => {});
    // What the phone may do (start, stop, + Channel) is asked at every connection: before 2026-12-06 only while unknown
    // (1.31.4), so it stayed the first computer's after a failover, or as it was before a setting changed while away.
    if (value) void meOn(target).then((found) => { if (!found || JSON.stringify(found) === JSON.stringify(me)) return; me = found; tabAgain(); const bot = botShown(); if (bot) void showBotChat(bot.botId, bot.name); else if (!current) renderList(); else showChannel(current); }).catch(() => {});
  }, () => showPair('This phone was removed on the computer. Pair it again to continue.'));
}

/**
 * The channel screen's buttons in a box of their own, drawn again when the channel starts or stops or what this phone
 * may do becomes known (before 1.31.4 they stayed as first drawn: Start on a channel already running). The box takes
 * no room of its own (phone.css), so the header's layout is the buttons'.
 */
const controlsKey = (channel: RemoteChannel) => `${channel.running}|${me?.canRun ?? ''}|${me?.computer ?? ''}|${me?.manages ?? ''}|${channel.preview ?? ''}`;
function controlsBox(channel: RemoteChannel) { return h('span', { className: 'channel-controls', id: 'channel-controls', dataset: { key: controlsKey(channel) } }, ...previewButton(channel), ...channelControls(channel)); }
/** Preview (1.39.0), on a channel of the computer this phone talks to that printed its app's address. Fixed markup: lucide's AppWindow. */
function previewButton(channel: RemoteChannel): Node[] {
  if (!channel.preview || (channel.computer && channel.computer.id !== me?.computer)) return [];
  const button = h('button', { className: 'small icon-only', type: 'button', title: `See the app at ${previewLabel(channel.preview)}`, onclick: () => showPreview(channel), aria: { label: `See the app CH${channel.channel} runs` } });
  button.innerHTML = iconSvg('<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M10 4v4"/><path d="M2 8h20"/><path d="M6 4v4"/>'); return [button];
}
/**
 * A picture of the app a channel runs, taken on the computer (view only): a new one every two seconds while it is open
 * and the phone is in front, and at once with Reload.
 */
function showPreview(channel: RemoteChannel) {
  const status = h('span', { className: 'dim', aria: { live: 'polite' } }, 'Taking a picture…');
  const picture = h('img', { className: 'preview-picture', alt: `The app at ${previewLabel(channel.preview ?? '')}`, hidden: true });
  const problem = h('p', { className: 'error', hidden: true, aria: { role: 'alert' } });
  let timer: ReturnType<typeof setTimeout> | null = null; let open = true;
  let close = () => {};
  const take = async () => {
    if (timer) { clearTimeout(timer); timer = null; } if (!open) return;
    if (document.visibilityState === 'visible') try {
      const response = await api(`/api/preview?sessionId=${encodeURIComponent(channel.sessionId)}`); const body = await response.json() as { image?: string; error?: string };
      if (!open) return;
      if (!response.ok || !body.image?.startsWith('data:image/jpeg;base64,')) throw new Error(body.error ?? 'The app could not be pictured.');
      picture.src = body.image; picture.hidden = false; problem.hidden = true; status.textContent = `Updated ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
    } catch (error) { if (!open) return; problem.textContent = (error as Error).message; problem.hidden = false; status.textContent = ''; }
    timer = setTimeout(() => void take(), 2000);
  };
  const sheet = h('div', { className: 'copy-sheet', aria: { role: 'dialog', modal: 'true', label: 'App preview' } },
    h('div', { className: 'copy-bar' }, h('strong', {}, 'App preview'), status, h('button', { className: 'icon small', type: 'button', onclick: () => { status.textContent = 'Taking a picture…'; void take(); } }, 'Reload'), h('button', { className: 'icon small', type: 'button', onclick: () => close() }, 'Done')),
    h('p', { className: 'dim' }, 'A picture of the app on the computer. It updates by itself.'), problem, h('div', { className: 'preview-frame' }, picture));
  close = openSheet(sheet, () => { open = false; if (timer) clearTimeout(timer); }); void take();
}
/**
 * Start (stopped) or Channel (running or not) for a channel on this computer, when this phone may start and stop agents.
 * Restart and Stop live in the Channel sheet, each asking once more (2026-12 critique: two 36 px icons side by side in
 * the header, acting at once, so one stray tap stopped an agent mid-task). Start is safe and stays one tap.
 */
function channelControls(channel: RemoteChannel): Node[] {
  if (!changeable(channel, me)) return [];
  const start = async (event: Event) => {
    const button = event.currentTarget as HTMLButtonElement; button.disabled = true;
    try { await control(channel.sessionId, 'start'); } catch (e) { alertText((e as Error).message); } finally { button.disabled = false; }
  };
  // Fixed markup: lucide's Settings2. A word beside it, so it is not a bare icon.
  const sheet = h('button', { className: 'small channel-menu', type: 'button', onclick: () => void showSettings(channel), aria: { label: `Channel CH${channel.channel}: settings, restart and stop`, haspopup: 'dialog' } });
  sheet.innerHTML = iconSvg('<path d="M14 17H5"/><path d="M19 7h-9"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>'); sheet.append(h('span', {}, 'Channel'));
  return channel.running ? [sheet] : [h('button', { className: 'primary small', type: 'button', onclick: start, aria: { label: `Start CH${channel.channel}` } }, 'Start'), sheet];
}
/**
 * Restart or Stop, asked once more in place: the first press says what will happen and offers the action and Keep
 * running, so a mis-tap costs nothing. `done` closes the sheet once the computer has it.
 */
function guardedControl(channel: RemoteChannel, value: 'restart' | 'stop' | 'close', done: () => void) {
  const label = value === 'stop' ? 'Stop' : value === 'close' ? 'Close' : 'Restart';
  const box = h('div', { className: 'guarded' });
  const ask = () => {
    const go = h('button', { className: value === 'restart' ? 'primary' : 'stop', type: 'button', onclick: async () => {
      go.disabled = true; try { await control(channel.sessionId, value); done(); } catch (e) { line.textContent = (e as Error).message; go.disabled = false; }
    } }, value === 'stop' ? 'Stop now' : value === 'close' ? 'Close now' : 'Restart now');
    const line = h('p', { className: 'error', aria: { role: 'alert' } });
    box.replaceChildren(h('p', { className: 'guard-note' }, value === 'stop' ? `Stop CH${channel.channel}? Its agent stops at once, and whatever it is doing is cut off.` : value === 'close' ? `Close CH${channel.channel}? It stops if it is running, and it is removed from ${channel.computer && channel.computer.id !== me?.computer ? channel.computer.name : 'the computer'}. The computer keeps at least one channel.` : `Restart CH${channel.channel}? Its agent stops what it is doing and starts again.`),
      h('div', { className: 'row' }, go, h('button', { type: 'button', onclick: idle }, value === 'close' ? 'Keep it' : 'Keep running')), line);
    go.focus();
  };
  const idle = () => box.replaceChildren(h('button', { className: value === 'restart' ? '' : 'stop', type: 'button', onclick: ask, aria: { label: `${label} CH${channel.channel}` } }, label));
  idle(); return box;
}

/**
 * Undo last turn, or Redo after one, as on the channel's tile: empty until there is something to put back. It asks first
 * with what would change, does only that, and asks again when the files changed meanwhile (UNDO_STALE).
 */
function undoBox(channel: RemoteChannel) {
  const box = h('div', { className: 'undo-box' }); const sessionId = channel.sessionId;
  const line = h('p', { className: 'dim', aria: { role: 'status' } });
  const fail = (error: unknown) => { line.className = 'error'; line.textContent = (error as Error).message; };
  const show = (status: UndoStatus, said = '') => {
    if (!status.available || !status.canUndo && !status.canRedo && !said) { box.replaceChildren(); return; }
    line.className = 'dim'; line.textContent = said || (status.canUndo ? 'The last turn changed files.' : 'Files restored.');
    const button = (redo: boolean) => h('button', { type: 'button', onclick: () => void ask(redo, status) }, redo ? 'Redo' : 'Undo last turn');
    box.replaceChildren(h('h2', {}, 'Last turn'), line, h('div', { className: 'row' }, ...(status.canUndo ? [button(false)] : []), ...(status.canRedo ? [button(true)] : [])));
  };
  const ask = async (redo: boolean, status: UndoStatus, changed = false) => {
    line.className = 'dim'; line.textContent = 'Reading the files…';
    try {
      const preview = await undoTurn<UndoPreview>({ action: 'undo-preview', sessionId, ...(redo ? { redo } : {}) });
      const go = h('button', { className: 'stop', type: 'button', onclick: async () => {
        go.disabled = true;
        try { const result = await undoTurn<UndoResult>({ action: redo ? 'redo-turn' : 'undo-turn', sessionId, token: preview.token }); show(result.status, undoSaid(redo, Boolean(channel.chat))); }
        catch (error) { show(status); if ((error as { code?: string }).code === 'UNDO_STALE') void ask(redo, status, true); else fail(error); }
      } }, redo ? 'Redo' : 'Undo last turn');
      box.replaceChildren(h('h2', {}, 'Last turn'), h('p', { className: 'guard-note' }, undoQuestion(channel.channel, redo, preview, changed)), h('div', { className: 'row' }, go, h('button', { type: 'button', onclick: () => show(status) }, 'Cancel')));
    } catch (error) { show(status); fail(error); }
  };
  void undoTurn<UndoStatus>({ action: 'undo-status', sessionId }).then((status) => show(status), () => { /* A channel with no folder yet, or a computer on an older Trace: nothing to offer. */ });
  return box;
}
const PERMISSIONS = [['ask', 'Ask'], ['edits', 'Allow edits'], ['auto', 'Auto'], ['full', 'Full access']] as const;
/** What a permission level lets the agent do, in a line (the computer's settings say more). */
const PERMISSION_NOTE = { ask: 'The agent asks before edits and commands.', edits: 'The agent edits files in the project without asking.', auto: 'Claude decides: routine work without asking, and it asks about anything risky.', full: 'The agent never asks: any command, any file. Use it only for work you trust.' } as const;
/**
 * A channel's settings, as on its tile on the computer: its name and, for an agent, what it may do without asking, its
 * model (chosen by name from what its CLI lists) and Codex's reasoning effort. Saved on the computer, which applies
 * them as its own settings would: permissions reach a running chat at once, a model waits for the channel to be stopped.
 */
async function showSettings(channel: RemoteChannel) {
  const status = h('span', { className: 'dim', aria: { live: 'polite' } }, 'Reading…'); const body = h('form', { className: 'settings-form' });
  let close = () => {};
  /** What would be saved: nothing until the settings are read. Closing with something changed asks before dropping it. */
  let pending = () => 0;
  const leave = () => { const count = pending(); if (count && !confirm(`Discard your ${count === 1 ? 'change' : 'changes'} to CH${channel.channel}?`)) return; close(); };
  const actions = h('div', { className: 'channel-actions' }); const far = Boolean(channel.computer && channel.computer.id !== me?.computer);
  const sheet = h('div', { className: 'copy-sheet settings-sheet', aria: { role: 'dialog', modal: 'true', label: 'Channel settings' } },
    h('div', { className: 'copy-bar' }, h('strong', {}, `CH${channel.channel} · ${channel.title}${far ? ` · ${channel.computer!.name}` : ''}`), status, h('button', { className: 'icon small', type: 'button', onclick: leave }, 'Close')), actions, body);
  close = openSheet(sheet, undefined, leave);
  // Duplicate: a new channel of the same kind in the same folder (the computer's `like`), its name, model and permissions the defaults. Close asks once more.
  const duplicate = async (button: HTMLButtonElement) => { button.disabled = true; try { await addChannel(channel.engine, channel.chat === true, channel.sessionId, channel.agent?.id); alertText(`CH${channel.channel} duplicated. Start the new channel from its page.`); close(); } catch (e) { status.textContent = (e as Error).message; button.disabled = false; } };
  const more = h('div', { className: 'row' }, ...(duplicates(channel, me) ? [h('button', { type: 'button', title: 'A new channel of the same kind, in the same folder', onclick: (event: Event) => void duplicate(event.currentTarget as HTMLButtonElement) }, 'Duplicate')] : []), guardedControl(channel, 'close', () => close()));
  actions.replaceChildren(...(channel.running ? [h('h2', {}, 'Run'), h('div', { className: 'row' }, guardedControl(channel, 'restart', () => close()), guardedControl(channel, 'stop', () => close()))] : []), ...(me?.manages && channel.engine !== 'shell' ? [undoBox(channel)] : []), h('h2', {}, 'Channel'), more);
  try {
    const now = await channelSettings(channel.sessionId); status.textContent = '';
    const name = h('input', { value: now.title, maxLength: 100, autocomplete: 'off', aria: { label: 'Channel name' } });
    const fields: Node[] = [h('label', { className: 'field' }, 'Name', name)];
    const agent = now.engine !== 'shell';
    const note = h('small', { className: 'dim' }, now.permissions ? PERMISSION_NOTE[now.permissions] : '');
    const permissions = h('select', { aria: { label: 'Permissions' }, onchange: () => { note.textContent = PERMISSION_NOTE[permissions.value as keyof typeof PERMISSION_NOTE]; } }, ...PERMISSIONS.filter(([value]) => value !== 'auto' || now.engine === 'claude').map(([value, label]) => h('option', { value, selected: value === now.permissions }, label)));
    /** The model and effort can change now: it is stopped, or a chat that takes both while it runs. */ const takesNow = !now.running || Boolean(now.live);
    const cli = now.agent?.name ?? ENGINE[now.engine]; const listed = now.models.some((item) => item.id === now.model);
    const model = h('select', { aria: { label: 'Model' }, disabled: !takesNow, onchange: () => fillEfforts() },
      now.live && now.model ? null : h('option', { value: '', selected: !now.model }, `${cli}’s default`), ...now.models.map((item) => h('option', { value: item.id, selected: item.id === now.model }, item.name)),
      now.model && !listed ? h('option', { value: now.model, selected: true }, `${modelLabel(now.model)} · saved`) : null);
    const effort = h('select', { aria: { label: 'Reasoning effort' }, disabled: !takesNow });
    const canSetEffort = now.engine === 'codex' || (now.engine === 'claude' && now.effort !== undefined);
    const fillEfforts = () => {
      const levels = effortChoices(now.engine, now.models, model.value, now.defaults);
      const chosen = effort.options.length ? (levels.includes(effort.value) ? effort.value : now.live ? effortFor(now.engine, now.models, model.value, effort.value) ?? '' : '') : now.effort ?? '';
      effort.replaceChildren(h('option', { value: '' }, defaultReasoningLabel(now.models, model.value, now.engine === 'claude' && model.value && model.value !== now.defaults?.model ? undefined : now.defaults)), ...levels.map((level) => h('option', { value: level }, effortLabel(level) || level)), ...(chosen && !levels.includes(chosen) ? [h('option', { value: chosen }, `${chosen} · saved`)] : [])); effort.value = chosen;
    };
    // A custom agent (docs/custom-agents.md) has the levels and a model only when its definition maps them.
    const levels = !now.agent || now.agent.permissions; const takesModel = !now.agent || now.agent.models;
    if (agent) {
      fields.push(levels ? h('label', { className: 'field' }, 'Permissions', permissions, note) : h('p', { className: 'dim' }, 'This agent has no permission levels in Trace. It asks, or not, as its own settings say.'));
      // No list (the CLI did not answer in time, or is signed out): the model stays as it is, and the computer can change it.
      if (!takesModel) fields.push(h('p', { className: 'dim' }, `${cli} takes no model setting in Trace.`));
      else fields.push(now.models.length ? h('label', { className: 'field' }, 'Model', model) : h('p', { className: 'dim' }, now.agent ? `${cli}’s definition lists no models, so the model stays ${now.model || 'its default'}. Choose another on the computer.` : `${cli} did not list its models, so the model stays ${now.model ? modelLabel(now.model) : 'its default'}. Try again in a moment, or change it on the computer.`));
      if (canSetEffort) { fillEfforts(); fields.push(h('label', { className: 'field' }, 'Reasoning effort', effort)); }
      if (now.running && (levels || takesModel)) fields.push(h('p', { className: 'dim' }, `${takesNow ? LIVE_NOTE[now.engine] : `The model${canSetEffort ? ' and reasoning effort change' : ' changes'} only while the channel is stopped.`}${now.chat ? ' Permissions change at once.' : ' Permissions apply when it next starts.'}`));
    }
    // The folder it works in, changed only while it is stopped and only to a project the computer lists (a Trace that lists none shows it, unchanged).
    const places = now.directory ? await projects(far ? channel.sessionId : undefined) : []; const folder = h('select', { aria: { label: 'Folder' }, disabled: now.running },
      ...folderOptions(places).map((item) => h('option', { value: item.value, selected: item.value === now.directory }, item.label)), places.some((item) => item.directory === now.directory) ? null : h('option', { value: now.directory ?? '', selected: true }, now.directory ?? ''));
    if (now.directory) fields.push(places.length ? h('label', { className: 'field' }, 'Folder', folder, now.running ? h('small', { className: 'dim' }, 'The folder changes only while the channel is stopped.') : null) : h('p', { className: 'dim' }, `Folder: ${now.directory}`));
    const problem = h('p', { className: 'error', aria: { role: 'alert' } }); const save = h('button', { className: 'primary', type: 'submit' }, 'Save');
    body.replaceChildren(h('h2', {}, 'Settings'), ...fields, problem, save);
    // Only what was changed is sent, so a setting changed on the computer meanwhile is not put back.
    const changed = () => {
      const change: RemoteChannelChange = { sessionId: now.sessionId };
      if (name.value.trim() && name.value.trim() !== now.title) change.title = name.value.trim();
      if (agent && levels && permissions.value !== now.permissions) change.permissions = permissions.value as RemoteChannelChange['permissions'];
      if (agent && takesModel && now.models.length && takesNow && model.value !== (now.model ?? '')) change.model = model.value;
      if (canSetEffort && takesNow && (effort.value || null) !== (now.effort ?? null)) change.effort = effort.value || null;
      if (places.length && !now.running && folder.value && folder.value !== (now.directory ?? '')) change.directory = folder.value;
      return change;
    };
    pending = () => Object.keys(changed()).length - 1;
    let asked = false;
    body.onsubmit = async (event) => {
      event.preventDefault(); problem.textContent = '';
      const change = changed();
      if (Object.keys(change).length === 1) { close(); return; }
      // Full access asks once more, in the computer's words, before it is sent (the host takes it as it is).
      if (needsFullAccessConfirm(change.permissions, now.permissions) && !asked) {
        body.querySelector('[role="alertdialog"]')?.remove();
        const yes = h('button', { className: 'danger', type: 'button', onclick: () => { asked = true; ask.remove(); body.requestSubmit(); } }, 'Turn on Full access');
        const no = h('button', { type: 'button', onclick: () => { ask.remove(); permissions.value = now.permissions ?? 'edits'; note.textContent = PERMISSION_NOTE[permissions.value as keyof typeof PERMISSION_NOTE]; save.focus(); } }, 'Cancel');
        const ask = h('div', { className: 'guard-note', aria: { role: 'alertdialog', label: 'Turn on Full access?' }, onkeydown: (key: KeyboardEvent) => { if (key.key === 'Escape') { key.preventDefault(); key.stopPropagation(); no.click(); } } },
          h('p', {}, h('strong', {}, 'Turn on Full access? '), fullAccessWords(now.engine as SeatEngine, now.chat, now.agent?.name)), h('div', { className: 'row' }, yes, no));
        body.insertBefore(ask, problem); no.focus(); return;
      }
      save.disabled = true; status.textContent = 'Saving…';
      try { await changeChannel(asked && change.permissions === 'full' ? { ...change, confirmFull: true } : change); pending = () => 0; status.textContent = 'Saved.'; setTimeout(close, 600); }
      catch (error) { status.textContent = ''; problem.textContent = (error as Error).message; save.disabled = false; asked = false; }
    };
  } catch (error) { status.textContent = ''; body.replaceChildren(h('p', { className: 'error', aria: { role: 'alert' } }, (error as Error).message)); }
}
/** Round Table from the phone (src/runtime/remote-table.ts): the other agent as a chat channel in the same folder, seated at this chat's table. */
const openTableHere = (channel: RemoteChannel) => openSimpleTable(channel, { channels: () => channels, add: async (engine, like) => { await addChannel(engine, true, like); }, start: (sessionId) => control(sessionId, 'start'), open: chat });
/** A short message in the page's live region (the phone has no toast); inside a channel, in that channel's own error line. */
function alertText(text: string) {
  const line = document.getElementById('phone-alert') ?? document.getElementById('send-error') ?? document.getElementById('control-error'); if (!line) return;
  line.textContent = text; line.hidden = false; if (line.id === 'phone-alert') line.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  setTimeout(() => { if (line.textContent === text) { line.textContent = ''; if (line.id === 'control-error') line.hidden = true; } }, 6000);
}

/** The agent last started from this phone, chosen again the next time. */
const LAST_AGENT = 'trace-remote-agent';
/** Where work last started from this phone ran: `copy` for a copy of its own, else the project's folder. */
const LAST_PLACE = 'trace-remote-place';
/** The model and effort last chosen for each agent here, by computer and agent. */
const LAST_MODELS = 'trace-remote-models';
const lastModels = (): Record<string, { model?: string; effort?: string }> => { try { const saved = JSON.parse(localStorage.getItem(LAST_MODELS) ?? '{}'); return saved && typeof saved === 'object' ? saved : {}; } catch { return {}; } };
const copies = new OwnCopies();
/**
 * + on the phone: work in one step (what to do, which project, which agent, then Start), and under it the same kinds of
 * empty channel as the computer's, in its order (Round Tables open on the computer). A computer whose Trace does not
 * start work in one step offers the empty ones alone. Shown when this phone may start agents.
 */
function addSheet() {
  type Kind = { label: string; engine: ChannelEngine; chat: boolean; agent?: string };
  // Then the custom agents turned on there (1.40.0), each by its name; one that speaks ACP as a chat too (phase 2).
  const rows: { label: string; ways: Kind[] }[] = [
    { label: 'Plain terminal', ways: [{ label: 'Plain terminal', engine: 'shell', chat: false }] },
    // Only the engines used on the computer (Settings → Agents); an older Trace says none, and all three are offered.
    ...([['Claude Code', 'claude'], ['Codex', 'codex'], ['Gemini', 'gemini']] as const).filter(([, engine]) => !me?.engines || me.engines.includes(engine)).map(([label, engine]) => ({ label, ways: [{ label: `${label} chat`, engine, chat: true }, { label, engine, chat: false }] })),
    ...(me?.agents ?? []).map((agent) => ({ label: agent.chatOnly ? `${agent.name} chat` : agent.name, ways: [...(agent.chat ? [{ label: `${agent.name} chat`, engine: 'custom' as const, chat: true, agent: agent.id }] : []), ...(agent.chatOnly ? [] : [{ label: agent.name, engine: 'custom' as const, chat: false, agent: agent.id }])] }))];
  /** The project it works in, listed from the computer's own projects (its full folders); hidden when that Trace lists none, or only the open project. */
  let places: RemoteProject[] = []; const folder = h('select', { aria: { label: 'Project' } }); const folderField = h('label', { className: 'field', hidden: true }, 'Project', folder);
  const agents = rows.slice(1).map((row) => ({ label: row.label, kind: row.ways[0] })); const agentKey = (kind: Kind) => kind.agent ?? kind.engine;
  const agent = h('select', { aria: { label: 'Agent' } }, ...agents.map(({ label, kind }) => h('option', { value: agentKey(kind) }, label)));
  const last = localStorage.getItem(LAST_AGENT); if (last && agents.some(({ kind }) => agentKey(kind) === last)) agent.value = last;
  /** What its chat starts with, from what the agent lists on the computer; hidden while it lists none (an older Trace, an agent signed out). */
  const model = h('select', { aria: { label: 'Model' } }); const effort = h('select', { aria: { label: 'Reasoning effort' } });
  const modelField = h('label', { className: 'field', hidden: true }, 'Model', model); const effortField = h('label', { className: 'field', hidden: true }, 'Reasoning effort', effort);
  /** Chosen on this sheet, so another project's list does not take it back. */ const picked: ReturnType<typeof lastModels> = {};
  const chosenKind = () => agents.find(({ kind }) => agentKey(kind) === agent.value)?.kind; const modelsKey = () => `${lists.on.id ?? ''}|${agent.value}`; let choices: ModelChoice[] = [];
  const fillEfforts = (wanted = effort.value) => {
    const engine = chosenKind()?.engine; const has = !modelField.hidden && (engine === 'claude' || engine === 'codex'); effortField.hidden = !has; if (!has) { effort.replaceChildren(); return; }
    const levels = offeredEfforts(engine!, lists.found, choices, model.value, [picked[modelsKey()], lastModels()[modelsKey()]]);
    effort.replaceChildren(h('option', { value: '' }, defaultReasoningLabel(choices, model.value, engine === 'claude' && model.value && model.value !== lists.found.defaults?.model ? undefined : lists.found.defaults)), ...levels.map((level) => h('option', { value: level }, effortLabel(level) || level)));
    effort.value = levels.includes(wanted) ? wanted : '';
  };
  /** All of the sheet is one computer's, and none is waited for without end: the one the phone was on as it was opened, until it is opened for another (`here`). */
  const lists = new NewWork<Target>(activeTarget(), (listed) => { places = listed; folder.replaceChildren(...folderOptions(listed).map((item) => h('option', { value: item.value }, item.label))); folder.value = listed.find((item) => item.open)?.directory ?? listed[0]?.directory ?? ''; folderField.hidden = listed.length < 2; showPlace(); listModels(); }, () => {
    const { found } = lists; const last = picked[modelsKey()] ?? lastModels()[modelsKey()]; const { models, shown } = offered(found, last); choices = models; modelField.hidden = !shown;
    model.replaceChildren(h('option', { value: '' }, `Default${found.defaults?.model ? ` (${modelLabel(found.defaults.model)})` : ''}`), ...choices.map((item) => h('option', { value: item.id }, item.name)));
    model.value = choices.some((item) => item.id === last?.model) ? last!.model! : ''; fillEfforts(last?.effort ?? '');
  });
  const listProjects = () => lists.open(activeTarget(), (on) => askProjects(undefined, on, AbortSignal.timeout(10000)));
  const listModels = () => {
    const kind = chosenKind(); const directory = chosenFolder(places, folder.value);
    lists.models(kind && me?.starts ? (on) => startModels({ engine: kind.engine as RemoteStart['engine'], ...(kind.agent ? { agent: kind.agent } : {}), ...(directory ? { directory } : {}) }, on, AbortSignal.timeout(15000)) : null);
  };
  /** The computer the sheet is for. When the phone went over to another by itself meanwhile, that one's projects and models are listed instead, and the person checks them first. */
  const here = async (): Promise<Target> => {
    const now = activeTarget(); if (now.id === lists.on.id) return now; places = []; listProjects(); await lists.settled(); again();
    throw Object.assign(new Error(`This phone is on ${now.name ?? homeName() ?? 'another computer'} now. Check the project and the model, then try again.`), { status: 409 });
  };
  /**
   * `here`, once what is asked is answered (`models`: those too). Without the computer's projects nothing starts: it would be
   * in the one open there, without the person seeing which, and past a copy of its own chosen last. Pressed again, they are asked again.
   * Pressed before they were there, the person sees them first when there is more than one.
   */
  const ready = async (models: boolean): Promise<Target> => {
    await here(); const unseen = lists.silent || lists.waiting; if (lists.silent) listProjects(); await (models ? lists.settled() : lists.placed()); const target = await here();
    if (lists.silent) throw Object.assign(new Error(`${target.name ?? homeName() ?? 'The computer'} did not say which projects it has, so nothing was started. It may be asleep. Try again in a moment.`), { status: 504 });
    if (unseen && places.length > 1) throw Object.assign(new Error('Its projects are here now. Check the project, then try again.'), { status: 409 }); return target;
  };
  /** In the project's folder or a copy of its own (a worktree): offered for a project in a Git repository, by a Trace that makes one. */
  const place = h('select', { aria: { label: 'Where it works' } }, h('option', { value: 'here' }, 'Project folder'), h('option', { value: 'copy' }, 'Its own copy')); if (localStorage.getItem(LAST_PLACE) === 'copy') place.value = 'copy';
  const placeField = h('label', { className: 'field', hidden: true }, 'Where it works', place);
  const placeHelp = h('p', { className: 'dim', hidden: true }, 'A copy (a Git worktree) never touches the files another channel is changing. It starts from the last commit, without changes not committed yet, and can take a few minutes to make.');
  const showPlace = () => { placeField.hidden = !places.find((item) => item.directory === folder.value)?.copy; placeHelp.hidden = placeField.hidden || place.value !== 'copy'; };
  /** The folder the channel works in, its copy (OwnCopies) made first when that was chosen; `making` hears that it will take a while. */
  const where = async (target: Target, making: () => void, channel?: string): Promise<{ directory?: string; note?: string; copy?: AskedCopy }> => {
    const directory = chosenFolder(places, folder.value); if (placeHelp.hidden) return { directory };
    making(); const copy = copies.take(`${target.id ?? ''}|${folder.value}`, channel);
    // Named even when it is the open project: another one may be opened there while the copy is made.
    try { return { ...await makeCopy(copy.id, folder.value, target), copy }; } catch (error) { copies.keep(copy); throw error; }
  };
  const text = h('textarea', { rows: 5, value: drafts.get(NEW_WORK), maxLength: START_TEXT, placeholder: 'What should the agent do?', aria: { label: 'What should the agent do?' } });
  const problem = h('p', { id: 'start-error', className: 'error', aria: { role: 'alert' } });
  const go = h('button', { className: 'primary', type: 'submit' }, 'Start'); let close = () => {};
  /** The channel's id, chosen here and kept while the same request is tried again: one whose answer was lost starts nothing twice. */
  let id = crypto.randomUUID(); const again = () => { id = crypto.randomUUID(); };
  const enable = () => { go.disabled = !text.value.trim(); }; enable();
  const written = () => { drafts.set(NEW_WORK, text.value); again(); enable(); }; text.addEventListener('input', written); agent.addEventListener('change', () => { again(); listModels(); }); const pick = () => { picked[modelsKey()] = { model: model.value, effort: effort.value }; again(); }; model.addEventListener('change', () => { fillEfforts(); pick(); }); effort.addEventListener('change', pick); folder.addEventListener('change', () => { again(); showPlace(); if (chosenKind()?.engine === 'codex') listModels(); }); place.addEventListener('change', () => { again(); showPlace(); });
  const work = h('form', { className: 'start-work' }, text,
    folderField, placeField, placeHelp, h('label', { className: 'field' }, 'Agent', agent), modelField, effortField, problem, h('div', { className: 'row' }, ...(dictationSupported() ? [micButton(text, { problem: 'start-error', here: () => text.isConnected, keep: written })] : []), go),
    h('p', { className: 'dim' }, 'It starts on Allow edits. You can change that, the model and the effort later from its Channel button.'));
  work.onsubmit = async (event) => {
    event.preventDefault(); const chosen = agents.find(({ kind }) => agentKey(kind) === agent.value); if (!chosen || !text.value.trim() || go.disabled) return;
    dictation.current?.(); const words = text.value; const fields = [text, agent, model, effort, folder, place, go]; for (const field of fields) field.disabled = true; go.textContent = 'Starting…'; problem.textContent = '';
    let copy: AskedCopy | undefined;
    try {
      // Pressed before the models arrived, it waits: the ones chosen last time still count. The start goes to the computer
      // the sheet is for: the phone may go over to another while a copy is made there. One it has left is not waited for.
      const target = await ready(true);
      const wanted = modelField.hidden ? {} : { ...(model.value ? { model: model.value } : {}), ...(effort.value ? { effort: effort.value } : {}) }; const key = modelsKey(); const listed = !modelField.hidden;
      const made = await where(target, () => { go.textContent = 'Making its copy…'; }, id); const { directory, note } = made; copy = made.copy; if (copy) copy.channel = id; go.textContent = 'Starting…';
      // The agent is told of a setup that did not finish, unless the request leaves no room for it.
      const told = note ? joinMessages(words, note) : words;
      await startWork({ sessionId: id, engine: chosen.kind.engine as RemoteStart['engine'], ...(chosen.kind.agent ? { agent: chosen.kind.agent } : {}), ...(directory ? { directory } : {}), text: told.length > START_TEXT ? words : told, ...wanted }, target);
      if (listed) localStorage.setItem(LAST_MODELS, JSON.stringify({ ...lastModels(), [key]: wanted }));
      copy = undefined; if (!placeField.hidden) localStorage.setItem(LAST_PLACE, place.value);
      if (drafts.get(NEW_WORK) === words) drafts.set(NEW_WORK, ''); localStorage.setItem(LAST_AGENT, agentKey(chosen.kind));
      if (work.isConnected) { close(); if (activeTarget().id === target.id) openChannel(id); else alertText(`Started on ${target.name ?? homeName() ?? 'the other computer'}. This phone is on another computer now.`); return; }
      // The sheet was closed while the agent started, so the phone stays where the person went. Opened again, it keeps a newer request, and drops this one: Start there would start it twice.
      const newer = document.querySelector<HTMLTextAreaElement>('.start-work textarea'); if (newer?.value === words) { newer.value = ''; newer.dispatchEvent(new Event('input')); }
    } catch (e) {
      if (copy) copies.keep(copy);
      // No answer at all: it may have started there, and the same id makes a second press safe.
      problem.textContent = (e as { status?: number }).status || e instanceof Unpaired ? (e as Error).message : 'The computer did not answer. Your request is kept here: press Start again, and it will not start twice.';
      for (const field of fields) field.disabled = false; go.textContent = 'Start';
    }
  };
  // Plain words first (2026-12 critique: "CLI" meant nothing to someone who does not use one): Chat, then Terminal, with a line on each.
  const said = h('p', { className: 'error', aria: { role: 'alert' } });
  const add = (kind: Kind) => async (event: Event) => { const button = event.currentTarget as HTMLButtonElement; button.disabled = true; said.textContent = ''; const word = button.textContent; try { const target = await ready(false); const { directory, note, copy } = await where(target, () => { button.textContent = 'Making its copy…'; });
    // Refused in words, nothing was added, and its copy is free; with no answer it may have been, so the copy stays its own.
    try { await addChannel(kind.engine, kind.chat, undefined, kind.agent, directory, target); } catch (error) { if (copy && (error as { status?: number }).status) copies.keep(copy); throw error; }
    close(); alertText(`${kind.label} added. Start it from its channel.${note ? ` ${note.replace(/^\[Trace setup\] /, '')}` : ''}`); } catch (e) { said.textContent = (e as Error).message; button.disabled = false; button.textContent = word; } };
  const empty = [h('p', { className: 'dim' }, 'Chat: messages and approval cards. Terminal: the agent’s own screen.'), said,
    // Every row is its name and its ways as outlined buttons, the plain terminal too (it was a bare word that did not
    // look pressable). Each button's name holds its word (Claude Code chat, Claude Code terminal), as WCAG 2.5.3 asks.
    ...rows.map((row) => h('div', { className: 'add-row', aria: { role: 'group', label: row.label } }, h('span', {}, row.label),
      ...row.ways.map((kind) => h('button', { type: 'button', className: 'add-way', aria: { label: kind.chat ? kind.label : kind.engine === 'shell' ? kind.label : `${kind.label} terminal` }, onclick: add(kind) }, kind.chat ? 'Chat' : 'Terminal'))))];
  const starts = Boolean(me?.starts) && agents.length > 0;
  const body = h('div', { className: 'add-body' }, ...(starts ? [work, h('details', { className: 'add-empty' }, h('summary', {}, 'Add an empty channel instead'), ...empty)] : [folderField, ...empty]));
  const sheet = h('div', { className: 'copy-sheet add-sheet', aria: { role: 'dialog', modal: 'true', label: 'New channel' } }, h('div', { className: 'copy-bar' }, h('strong', {}, starts ? 'Start work' : 'New channel'), h('button', { className: 'icon small', type: 'button', onclick: () => close() }, 'Close')), body);
  close = openSheet(sheet, () => dictation.current?.());
  listProjects();
}
/** The + itself, at the thumb. */
function addButton() { return h('div', { id: 'add-wrap', className: 'add-wrap', hidden: !me?.canRun }, h('button', { id: 'add-channel', className: 'fab', type: 'button', aria: { label: 'New channel', haspopup: 'dialog' }, onclick: () => addSheet() }, '+')); }

/** No channels: the list keeps its place, with an empty state in it. The SVG is fixed markup, not data. */
function emptyList() {
  const element = h('div', { id: 'empty', className: 'empty', hidden: true }); element.innerHTML = iconSvg(ENGINE_ICON.shell);
  element.append(h('strong', {}, 'No channels'), h('p', {}, 'Open a project in Trace on your computer.')); return element;
}
/** Why this app's computer does not answer, or that the phone went to another one, as api.ts and listen() word it. The SVG is fixed markup. */
function directNotice() {
  const element = h('p', { id: 'direct', className: 'banner warning', hidden: !via, aria: { role: 'status' } });
  element.innerHTML = iconSvg('<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>');
  element.append(h('span', { className: 'banner-text' })); return element;
}
/**
 * Android's Back and the iPhone's swipe from the edge leave a channel or the screen for the list, as the app's own Back
 * does, instead of closing the app (1.31.6). Opening one adds a step to the browser's history; the app's own Back
 * takes it off again, so a Back on the list still closes the app.
 */
let inner = false;
function enterInner() { if (!inner) { inner = true; history.pushState({ trace: 'inner' }, ''); } }
window.addEventListener('popstate', () => { if (inner) { inner = false; showList(); } });
function showList() {
  preloadChannels();
  if (inner) { inner = false; if (history.state?.trace === 'inner') history.back(); }
  // A sheet belongs to the view it was opened on: left open (Android's Back), it covered the list and kept the page under it inert.
  closeSheets(); leaveScreen(); leaveChannel(); disposeTerminal(); closeChat(); closeScreen(); current = null; run = null; shownChat = null;
  if (reloadWhenIdle()) return;
  void whoAmI().then((value) => { me = value; renderList(); tabAgain(); }).catch(() => {});
  const list = h('ul', { id: 'channel-list', className: 'channels' });
  // Marked finished in the computer's sidebar: put away here too, a tap away.
  const finished = h('details', { id: 'finished', className: 'finished', hidden: true }, h('summary', {}), h('ul', { id: 'finished-list', className: 'channels' }));
  const remove = h('button', { className: 'quiet', onclick: async () => { if (!confirm('Remove this device from all your computers? You will need a new pairing code to use it again.')) return; await unpair().catch(() => {}); showPair(); } }, 'Remove this device');
  app.replaceChildren(header(undefined, undefined, screenButton()), h('main', { className: 'list' }, h('h1', {}, 'Channels'), h('p', { id: 'phone-alert', className: 'phone-alert', aria: { live: 'polite' } }), h('section', { id: 'needs-you', className: 'needs-you', aria: { label: 'Needs you' } }), h('section', { id: 'updated', className: 'updated', hidden: true, aria: { label: 'Restart to get what’s new' } }), directNotice(), h('nav', { id: 'computer-switcher', className: 'switcher', hidden: true, aria: { label: 'Computer' } }), list, finished, emptyList(), h('p', { id: 'assistants', className: 'assistants dim', hidden: true }), alertsPanel(), addButton()), h('footer', {}, remove));
  // + Channel sits in the page's main landmark (it is fixed at the thumb wherever it is in the page), so all of it is in a landmark (audit A12).
  app.append(tabBar('channels'));
  renderList(); listen(null);
}

/** The computer's screen, from the channel list's header: a button that looks like one, with a monitor (lucide's Monitor), its one place. */
function screenButton() {
  const button = h('button', { className: 'small screen-open', type: 'button', onclick: () => void showScreen(), title: 'See and control this computer’s screen', aria: { label: 'Screen' } });
  button.innerHTML = iconSvg('<rect width="20" height="14" x="2" y="3" rx="2"/><path d="M8 21h8"/><path d="M12 17v4"/>'); button.append(h('span', {}, 'Screen')); return button;
}
/** Keys a phone keyboard lacks, as X keysyms. */
/** Two rows of four, so each key is at least 44 px wide on a phone. */
const SCREEN_KEYS: [string, number, string, string?][][] = [[['Esc', 0xff1b, 'Escape'], ['Tab', 0xff09, 'Tab'], ['⌫', 0xff08, 'Backspace', 'Backspace'], ['⏎', 0xff0d, 'Enter', 'Enter']], [['←', 0xff51, 'ArrowLeft', 'Left'], ['↑', 0xff52, 'ArrowUp', 'Up'], ['↓', 0xff54, 'ArrowDown', 'Down'], ['→', 0xff53, 'ArrowRight', 'Right']]];
let viewer: RFB | null = null;
/**
 * The phone's Screen choices (1.31.7), kept through reconnects: which display of a Windows computer (0: all side by side;
 * before, always all, squeezed into a strip), the picture fitted to the phone or at its own size (then a drag moves
 * around it and a tap still clicks: noVNC's own panning, so a tap lands where it shows), and whether touches control it.
 */
let screenDisplay = 0; let screenActual = false; let screenViewOnly = false;
/** Ends the screen session when the phone leaves the Screen view by any path (Back, a tab, a notification), so it does not run unseen. */
function leaveScreen() { viewer?.disconnect(); viewer = null; }
/**
 * The computer's own screen, carried over this remote: a Mac's through its screen-sharing server (macOS Screen Sharing),
 * which asks for its user name and password (they go to it, not to Trace); a Windows computer's through Trace's screen
 * service, when Share this screen is on there, which the phone's pairing lets in. Tap to click, drag to move, and type
 * with the phone's keyboard. A locked Mac shows black here (macOS shows its lock screen only to Apple's viewer) and a
 * locked Windows computer takes no keys, so the phone says that it is locked, and can unlock a Mac. (These paths are not
 * /api/screen, which a Windows computer that shares its screen passes to that service.)
 */
async function showScreen() {
  enterInner(); closeSheets(); closeChat(); closeScreen();
  leaveChannel(); disposeTerminal(); current = null; run = null; leaveScreen();
  const status = h('p', { className: 'dim', aria: { live: 'polite' } }, 'Connecting…');
  const user = h('input', { autocomplete: 'username', autocapitalize: 'none', placeholder: 'Mac user name', aria: { label: 'User name' } });
  const password = h('input', { type: 'password', autocomplete: 'current-password', placeholder: 'Password', aria: { label: 'Password' } });
  const signin = h('form', { className: 'compose screen-signin', hidden: true }, user, password, h('button', { className: 'primary', type: 'submit' }, 'Sign in'));
  const view = h('div', { className: 'screen-view', aria: { role: 'application', label: 'Computer screen' } });
  const display = h('select', { className: 'screen-display', hidden: true, aria: { label: 'Display' }, onchange: () => { screenDisplay = Number(display.value); void showScreen(); } });
  const zoom = h('button', { type: 'button', aria: { pressed: String(screenActual) }, onclick: () => { screenActual = !screenActual; zoom.setAttribute('aria-pressed', String(screenActual)); fit(); } }, 'Actual size');
  const only = h('button', { type: 'button', aria: { pressed: String(screenViewOnly) }, onclick: () => setViewOnly(!screenViewOnly) }, 'View only');
  const fit = () => { if (!viewer) return; viewer.scaleViewport = !screenActual; viewer.clipViewport = screenActual; viewer.dragViewport = screenActual; };
  const tools = h('div', { className: 'screen-tools' }, display, zoom, only);
  const typing = h('input', { className: 'screen-typing', autocomplete: 'off', autocapitalize: 'none', placeholder: 'Type here to send keys', aria: { label: 'Keys to send' } });
  // Commands and file names are typed here too: the keyboard is asked not to correct them.
  typing.setAttribute('autocorrect', 'off'); typing.spellcheck = false;
  const send = (keys: KeyStroke[]) => { for (const key of keys) viewer?.sendKey(key.keysym, key.code, key.down); };
  // What the phone's keyboard changes in the field goes over as key presses. The field keeps the words: emptied at every
  // letter, a keyboard that builds a word up (Android's) sent it again and again, and Backspace had nothing to take away.
  let typed = ''; const forget = () => { typed = ''; typing.value = ''; };
  typing.addEventListener('input', () => { send(typedKeys(typed, typing.value)); typed = typing.value; });
  typing.addEventListener('keydown', (event) => { if (event.key === 'Backspace' && typing.value) return; if (event.key === 'Enter' || event.key === 'Backspace') { event.preventDefault(); send([{ keysym: event.key === 'Enter' ? 0xff0d : 0xff08, code: event.key, down: true }, { keysym: event.key === 'Enter' ? 0xff0d : 0xff08, code: event.key, down: false }]); forget(); } });
  // A tap in the picture or a key below moves the other computer's cursor: what was typed before is no longer beside it.
  view.addEventListener('pointerdown', forget);
  // Typing that would go nowhere says why instead of taking the words.
  let connected = false; let locked = false; let mac = false;
  const usable = () => { typing.disabled = !connected || screenViewOnly || locked; if (typing.disabled) forget(); typing.placeholder = !connected ? 'Not connected: keys go nowhere' : locked ? 'Locked: keys go nowhere' : screenViewOnly ? 'View only: keys go nowhere' : 'Type here to send keys'; };
  const setViewOnly = (value: boolean) => { screenViewOnly = value; only.setAttribute('aria-pressed', String(value)); if (viewer) viewer.viewOnly = value; usable(); };
  const lockWords = h('p', { className: 'banner warning', aria: { role: 'status' } });
  const secret = h('input', { type: 'password', autocomplete: 'current-password', placeholder: 'Mac password', aria: { label: 'Password to unlock' } });
  const unlockButton = h('button', { className: 'primary', type: 'submit' }, 'Unlock');
  const unlock = h('form', { className: 'compose screen-signin' }, secret, unlockButton);
  const lock = h('div', { className: 'screen-lock', hidden: true }, lockWords, unlock);
  // What an unlock said while it stayed locked: gone once it is unlocked, however that came about.
  let refused = '';
  const showLock = (value: boolean) => {
    if (!value && refused && status.textContent === refused) status.textContent = '';
    locked = value; lock.hidden = !value; unlock.hidden = !mac; usable();
    lockWords.textContent = mac ? 'This Mac is locked, so its screen shows black here. Type its password to unlock it. That needs Remote Management on there, with Control allowed; with only Screen Sharing on, unlock it at the Mac.'
      : 'This computer is locked. Windows takes no keys or taps from Trace at its lock screen, so unlock it there.';
  };
  const keys = h('div', { className: 'keys screen-keys', aria: { role: 'group', label: 'Keys' } }, ...SCREEN_KEYS.map((row) => h('div', {}, ...row.map(([label, keysym, code, name]) => h('button', { type: 'button', onclick: () => { forget(); send([{ keysym, code, down: true }, { keysym, code, down: false }]); }, ...(name ? { aria: { label: name } } : {}) }, label)))));
  const back = () => { leaveScreen(); showList(); };
  app.replaceChildren(header(back, h('h1', { className: 'title' }, `Screen${activeTarget().name ? ` · ${activeTarget().name}` : ''}`)), h('main', { className: 'screen' }, status, signin, lock, tools, view, typing, keys)); usable();
  try {
    const { ticket } = await (await api('/api/phone-screen-ticket', { method: 'POST' })).json() as { ticket: string };
    const { default: Viewer } = await import('@novnc/novnc');
    const origin = activeTarget().base || location.origin;
    const client = new Viewer(view, `${origin.replace(/^http/, 'ws')}/api/phone-screen?ticket=${encodeURIComponent(ticket)}${screenDisplay ? `&display=${screenDisplay}` : ''}`, { shared: true }); viewer = client;
    fit(); client.viewOnly = screenViewOnly; client.showDotCursor = true; client.background = 'transparent';
    let shown = false;
    /**
     * Whether it is locked; null when it cannot say (an older Trace there refuses the question, or the phone lost its
     * signal), which changes nothing shown. An answer later than 5 seconds is none, as in the computer's viewer: Unlock
     * types the password on a "locked", and by then someone may have unlocked the Mac.
     */
    const checkLock = lockChecker(async () => { const value = await (await api('/api/screen-state', { signal: AbortSignal.timeout(5000) })).json() as { locked?: unknown }; if (typeof value.locked !== 'boolean') throw new Error('It cannot say.'); return value.locked; },
      (now) => { if (viewer === client && now !== null && now !== locked) showLock(now); });
    unlock.onsubmit = async (event) => {
      event.preventDefault(); const word = secret.value; if (!word || unlockButton.disabled) return;
      // Keys reach the other computer only while controlling it.
      secret.value = ''; setViewOnly(false); unlockButton.disabled = true; unlockButton.textContent = 'Unlocking…'; status.textContent = '';
      const now = await unlockScreen(word, { send, check: checkLock, open: () => viewer === client, sure: true });
      unlockButton.disabled = false; unlockButton.textContent = 'Unlock';
      // Unlocked by what was shown since: nothing to say, whatever its last question got.
      if (viewer === client && now !== false && locked !== false) status.textContent = refused = now ? 'It is still locked. Check the password and try again; if it is right, unlock it at the Mac.' : 'Trace could not check whether the Mac is locked. Try again in a moment.';
    };
    client.addEventListener('connect', () => {
      shown = true; connected = true; usable(); status.textContent = ''; signin.hidden = true;
      void checkLock(); const timer = setInterval(() => { if (viewer === client) void checkLock(); else clearInterval(timer); }, 5000);
      // A Windows computer's displays, when it has more than one (a Mac's screen sharing, or an older Trace, answers 1).
      void api('/api/phone-screen-displays').then((response) => response.json()).then((value: { displays?: number; display?: number }) => {
        const count = Number(value.displays) || 1; if (count < 2 || viewer !== client) return; screenDisplay = Number(value.display) || 0;
        display.replaceChildren(...Array.from({ length: count + 1 }, (_, i) => h('option', { value: String(i), selected: i === screenDisplay }, i ? `Display ${i}` : 'All displays'))); display.hidden = false;
      }).catch(() => { /* No picker. */ });
    });
    // Only a Mac's own screen sharing asks for a sign-in; Windows' screen service lets the phone in by its pairing.
    client.addEventListener('credentialsrequired', () => { mac = true; status.textContent = 'Sign in with this computer\'s user name and password.'; signin.hidden = false; user.focus(); });
    signin.onsubmit = (event) => { event.preventDefault(); client.sendCredentials({ username: user.value, password: password.value }); password.value = ''; status.textContent = 'Signing in…'; };
    client.addEventListener('securityfailure', () => { status.textContent = 'That user name and password were not accepted.'; });
    client.addEventListener('disconnect', () => {
      if (viewer !== client) return; viewer = null; signin.hidden = true; connected = false; showLock(false);
      const again = h('button', { className: 'quiet', type: 'button', onclick: () => void showScreen() }, 'Reconnect');
      status.replaceChildren('The screen connection closed. ', again);
      // Never connected: the computer says why (its screen service refused, or could not capture the screen). An older Trace has no answer.
      if (!shown) void api('/api/phone-screen-problem').then((response) => response.json()).then((value: { error?: string | null }) => { if (value.error && status.contains(again)) status.replaceChildren(`${value.error} `, again); }).catch(() => {});
    });
  } catch (error) { status.textContent = (error as Error).message; }
}

/** Alerts: a switch that subscribes this phone to the computer's Web Push alerts, or why it cannot, and whether it is told of finished replies too. */
function alertsPanel() {
  const panel = h('section', { className: 'alerts', aria: { labelledby: 'alerts-title' } });
  const render = (now: { on: boolean; replies?: boolean } | null, note = '') => {
    const on = now?.on ?? null; const ios = /iPhone|iPad/.test(navigator.userAgent) && !(navigator as Navigator & { standalone?: boolean }).standalone;
    const button = h('button', { id: 'alerts-switch', type: 'button', className: on ? '' : 'primary', disabled: on === null || !alertsSupported(), aria: { pressed: String(Boolean(on)) },
      onclick: async () => { render(null, ''); try { if (on) await disableAlerts(); else await enableAlerts(); render(await alertsNow()); } catch (e) { render(now, (e as Error).message); } } }, on ? 'Turn off alerts' : 'Turn on alerts');
    const replies = h('input', { id: 'alerts-replies', type: 'checkbox', checked: now?.replies === true, aria: { role: 'switch' }, onchange: async () => { replies.disabled = true; try { render({ ...now!, replies: await alertReplies(replies.checked) }); document.getElementById('alerts-replies')?.focus(); } catch (e) { render(now, (e as Error).message); } } });
    panel.replaceChildren(h('h2', { id: 'alerts-title' }, 'Alerts'),
      h('p', { className: 'dim' }, on ? 'This phone is told when a channel needs you or stops with an error.' : 'Get a notification when a channel needs you or stops with an error, even with Trace closed.'),
      !alertsSupported() ? h('p', { className: 'dim' }, ios ? 'On iPhone and iPad, alerts need Trace on the Home Screen (Share → Add to Home Screen).' : 'This browser cannot receive alerts.') : button,
      // A computer that cannot tell of replies says nothing about them.
      ...(on && now?.replies !== undefined ? [h('label', { className: 'setting-row' }, h('span', {}, h('strong', {}, 'Also when an agent finishes'), h('small', {}, 'Sent once a reply has waited 15 seconds with nobody looking at it, here or on the computer.')), replies)] : []),
      h('p', { className: 'error', aria: { role: 'alert' } }, note));
  };
  render(null); if (alertsSupported()) void alertsNow().then((now) => render(now)).catch(() => render({ on: false })); else render({ on: false });
  return panel;
}
/** What restarting is asked about now: the notice's own state, kept while the list is drawn again around it. */
let restartNotice: 'idle' | 'asking' | 'restarting' = 'idle'; let restartProblem = '';
/**
 * Restart to get what's new, as on the computer (UpdatedAgents.tsx): this computer's channels whose agents were started
 * before Trace was updated. For a phone that may restart them; one working or waiting for the person is left alone.
 */
function renderUpdated() {
  const box = document.getElementById('updated'); if (!box) return;
  const gone = dismissedRuns(); const old = !me?.canRun ? [] : channels.filter((channel) => channel.running && channel.runId && channel.missing?.length && (!channel.computer || channel.computer.id === me?.computer) && !gone.includes(channel.runId));
  const free = betweenTurns; const name = (channel: RemoteChannel) => `CH${channel.channel} · ${channel.title}`;
  box.hidden = !old.length; if (!old.length) { box.replaceChildren(); box.dataset.look = ''; restartNotice = 'idle'; restartProblem = ''; return; }
  const ready = old.filter(free).length; const words = updatedWords(old.map(name), old.filter((channel) => !free(channel)).map(name), [...new Set(old.flatMap((channel) => channel.missing!))]);
  const look = JSON.stringify([words, ready, restartNotice, restartProblem]); if (box.dataset.look === look) return; box.dataset.look = look;
  const to = (next: typeof restartNotice, why = '') => { restartNotice = next; restartProblem = why; renderUpdated(); };
  const restart = async () => {
    to('restarting'); const failed = new Set<string>();
    // One at a time, each looked at again as its turn comes: it may have been written to meanwhile.
    for (const { sessionId, runId } of old) { const now = channels.find((channel) => channel.sessionId === sessionId); if (!now || now.runId !== runId || !free(now)) continue; try { await control(sessionId, 'restart'); } catch (e) { failed.add((e as Error).message); } }
    to('idle', [...failed].join(' '));
  };
  const asking = restartNotice === 'asking' && ready > 0;
  box.replaceChildren(h('h2', {}, 'Restart to get what’s new'), h('p', { className: 'dim' }, words), ...(asking ? [h('p', { className: 'dim' }, restartWarning(ready))] : []), h('p', { className: 'error', aria: { role: 'alert' } }, restartProblem),
    h('div', { className: 'row' }, ...(asking ? [h('button', { type: 'button', className: 'primary', onclick: () => void restart() }, restartLabel(ready, old.length)), h('button', { type: 'button', onclick: () => to('idle') }, 'Not now')]
      : [h('button', { type: 'button', disabled: !ready || restartNotice === 'restarting', onclick: () => to('asking') }, restartNotice === 'restarting' ? 'Restarting…' : ready ? restartLabel(ready, old.length) : 'Busy now'), h('button', { type: 'button', className: 'quiet', onclick: () => { dismissRuns(old.map((channel) => channel.runId!)); renderUpdated(); } }, 'Dismiss')])));
}


/** Which computer's channels the list shows (`''` for every computer); remembered on the phone. */
const COMPUTER_KEY = 'trace-remote-computer';
let shownComputer = localStorage.getItem(COMPUTER_KEY) ?? '';
function computerSwitcher() {
  const computers = [...new Map(channels.flatMap((channel) => channel.computer ? [[channel.computer.id, channel.computer.name] as const] : [])).entries()];
  const switcher = document.getElementById('computer-switcher'); if (!switcher) return;
  switcher.hidden = computers.length < 2;
  // A computer that is off (or unlinked) is not offered; the list falls back to every computer.
  if (shownComputer && !computers.some(([id]) => id === shownComputer)) shownComputer = '';
  const choose = (id: string) => { shownComputer = id; localStorage.setItem(COMPUTER_KEY, id); renderList(); };
  drawKeyed(switcher, [['', 'All'] as const, ...computers].map(([id, name]) => ({ key: id, element: h('button', { className: id === shownComputer ? 'active' : '', aria: { pressed: String(id === shownComputer) }, onclick: () => choose(id) }, name,
    h('span', { className: 'count' }, String(channels.filter((channel) => (!id || channel.computer?.id === id) && channelState(channel) === 'waiting').length || ''))) })));
}

/** Whose Claude account a channel runs on (personal, work…), in that account's colour, as on the computer's tiles. */
const tone = (channel: RemoteChannel): Record<string, string> => channel.account ? { account: String(channel.account.tone % 4) } : {};
const account = (channel: RemoteChannel) => channel.account ? h('span', { className: 'account', dataset: tone(channel) }, channel.account.name) : '';
/** Each channel's model, context and tokens today, read at most every 30 s while the list is shown (apart from the channel list, which is sent on every change). */
let channelFacts: RemoteChannelFactsMap = {}; let factsRead = 0;
function readFacts() {
  if (Date.now() - factsRead < 30000) return; factsRead = Date.now();
  void api('/api/channel-usage').then((response) => response.json()).then((value: RemoteChannelFactsMap) => { if (value && typeof value === 'object' && !Array.isArray(value)) { channelFacts = value; renderList(); } }).catch(() => { /* Shown without them. */ });
}
/** What a card says beyond its name (model, context with its meter where a window is reported, tokens and cost today) and the folder it works in. */
function factsLines(channel: RemoteChannel): Node[] {
  const facts = channelFacts[channel.sessionId]; const words = factWords(channel, facts); const context = contextOf(facts?.context);
  const lines: Node[] = [];
  if (words.length) lines.push(h('span', { className: 'facts' }, ...words.map(word => h('small', {}, word,
    word === context?.text && context.ratio != null ? h('span', { className: 'ctx-meter', aria: { role: 'img', label: `${word} of the window` } }, h('i', { style: `width:${Math.round(context.ratio * 100)}%` })) : null))));
  if (channel.directory) lines.push(h('span', { className: 'folder mono', title: channel.directory }, channel.directory));
  return lines;
}
/** The tasks of the computer shown, read at most every 30 s for Needs you. */
let phoneTasks: RemoteTask[] = []; let tasksRead = 0;
function readTasks() {
  if (Date.now() - tasksRead < 30000) return; tasksRead = Date.now();
  void api('/api/tasks').then((response) => response.json()).then((value: RemoteTask[]) => { phoneTasks = Array.isArray(value) ? value : []; renderNeeds(); }).catch(() => { /* Shown without tasks. */ });
}
/** Needs you, as on the computer: approvals with the exact request first, then tasks that stopped, went quiet or are ready for review. */
function renderNeeds() {
  const box = document.getElementById('needs-you'); if (!box) return;
  const asking = channels.filter((channel) => channel.attention && (!shownComputer || channel.computer?.id === shownComputer));
  // A hierarchy Round Table's plan waiting for approval is Needs you too, as on the computer (needs-you.ts, plan-review).
  const planned = channels.filter((channel) => channel.review && !channel.attention && (!shownComputer || channel.computer?.id === shownComputer));
  const flagged = phoneTasks.filter((task) => taskFlag(task));
  const why = (task: RemoteTask) => taskFlag(task) ?? '';
  const asks = me?.canRun && assistants ? assistants.asks : [];
  box.hidden = !asking.length && !planned.length && !flagged.length && !asks.length;
  // Its heading and list are kept and updated in place (audit A2), so a focused request keeps the focus.
  const count = String(asking.length + planned.length + flagged.length + asks.length);
  let heading = box.querySelector<HTMLElement>(':scope > h2'); let items = box.querySelector<HTMLElement>(':scope > ul');
  if (!heading || !items) { heading = h('h2', {}, 'Needs you ', h('span', { className: 'count waiting' })); items = h('ul'); box.replaceChildren(heading, items); }
  const badge = heading.querySelector('.count')!; if (badge.textContent !== count) badge.textContent = count;
  drawKeyed(items, [
    ...asks.map((ask) => ({ key: `assistant:${ask.id}`, element: h('li', {}, h('button', { type: 'button', className: 'need waiting', onclick: () => showAsks() }, h('strong', {}, askWords(ask).title), h('span', {}, (ask.text ?? askFacts(ask)).slice(0, 200)))) })),
    ...asking.map((channel) => ({ key: `ask:${channel.sessionId}`, element: h('li', {}, h('button', { type: 'button', className: 'need waiting', onclick: () => showChannel(channel.sessionId) }, h('strong', {}, `CH${channel.channel} needs approval`), h('span', {}, channel.attention ?? ''))) })),
    ...planned.map((channel) => ({ key: `plan:${channel.sessionId}`, element: h('li', {}, h('button', { type: 'button', className: 'need waiting', onclick: () => showChannel(channel.sessionId) }, h('strong', {}, `CH${channel.channel}: a Round Table plan waits for your approval`), h('span', {}, channel.title))) })),
    ...flagged.map((task) => ({ key: `task:${task.id}`, element: h('li', {}, h('button', { type: 'button', className: `need ${task.outcome ?? 'review'}`, onclick: () => showTab('tasks') }, h('strong', {}, task.title), h('span', {}, `${task.channel ? `CH${task.channel} · ` : ''}${why(task)}`))) }))]);
}
/** What assistants in the cloud ask (the Trace connector; none while paused), and what agents would send a bot as the person, as the computer last said; null where there is neither, or this phone may not answer. */
let assistants: RemoteAssistants | null = null; let asksOpen: { draw: () => void } | null = null;
/** Everything an assistant wrote, with the two answers; it stays open, and says so, once nothing waits any more. */
function showAsks() {
  if (asksOpen) return asksOpen.draw();
  const body = h('div', { className: 'assistant-asks' }); const said = h('p', { className: 'error', aria: { role: 'alert' } });
  const sheet = h('div', { className: 'copy-sheet', aria: { role: 'dialog', modal: 'true', label: 'Assistants' } }, h('div', { className: 'copy-bar' }, h('strong', {}, 'Assistants'), h('button', { className: 'icon small', type: 'button', onclick: () => close() }, 'Done')), said, body);
  const draw = () => {
    const asks = assistants?.asks ?? [];
    // One at a time, its buttons after a moment: a second tap, or one meant for what was drawn here before, answers nothing.
    drawKeyed(body, asks.length ? asks.slice(0, 1).map((ask) => {
      const { title, yes, no } = askWords(ask); const answer = (allow: boolean) => async () => {
        for (const button of buttons) button.disabled = true; said.textContent = '';
        try { await answerAsk(ask.id, allow); } catch (e) { said.textContent = (e as Error).message; for (const button of buttons) button.disabled = false; }
      };
      const buttons = [h('button', { type: 'button', disabled: true, onclick: answer(false) }, no), h('button', { type: 'button', className: 'primary', disabled: true, onclick: answer(true) }, yes)]; setTimeout(() => { for (const button of buttons) button.disabled = false; }, CONNECTOR_ARM_MS);
      return { key: ask.id, element: h('section', { className: 'assistant-ask', aria: { label: title } }, h('h2', {}, title), h('p', { className: `dim${ask.full ? ' full' : ''}` }, askFacts(ask)), ask.text && h('p', { className: 'dim' }, askLength(ask.text)), ask.text && h('p', { className: 'assistant-ask-text' }, ask.text),
        h('div', { className: 'row' }, ...buttons), asks.length > 1 && h('p', { className: 'dim' }, `${asks.length - 1} more after this one.`)) };
    }) : [{ key: 'none', element: h('p', { className: 'dim' }, assistants ? 'Nothing waits for you.' : 'Nothing waits for you, or this phone may not answer it.') }]);
  };
  asksOpen = { draw }; draw(); const close = openSheet(sheet, () => { asksOpen = null; });
}
/** Who can reach Trace, with Pause: asked once more in place, as it can only be turned on again at the computer. */
function renderAssistants() {
  const box = document.getElementById('assistants'); if (!box) return; const line = me?.canRun ? assistantsLine(assistants) : null; const look = `${line}:${assistants?.on}`; box.hidden = !line; if (box.dataset.look === look) return; box.dataset.look = look;
  const idle = () => box.replaceChildren(h('span', {}, line), assistants?.on ? h('button', { type: 'button', className: 'small', onclick: ask }, 'Pause') : '');
  const ask = () => { const problem = h('span', { className: 'error', aria: { role: 'alert' } }); const go = h('button', { type: 'button', className: 'small stop', onclick: async () => { go.disabled = true; try { await pauseAssistants(); } catch (e) { problem.textContent = (e as Error).message; go.disabled = false; } } }, 'Pause now');
    box.replaceChildren(h('span', {}, 'Close their connection at once? It is turned on again on the computer.'), go, h('button', { type: 'button', className: 'small', onclick: idle }, 'Keep'), problem); go.focus(); };
  idle();
}
/** What a channel is, under its name: the engine (unless that is its name), a chat or a Round Table (two agents in one channel), and whose computer. */
const meta = (channel: RemoteChannel, several: boolean) => [channel.engine === 'custom' ? (channel.agent && channel.title !== channel.agent.name ? channel.agent.name : null) : channel.title !== ENGINE[channel.engine] ? ENGINE[channel.engine] : null, channel.table ? 'Round Table' : channel.chat ? 'Chat' : null, several && !shownComputer ? channel.computer?.name : null].filter(Boolean).join(' · ');
/** "No channels" only while the computer answers: while it does not, the notice above the list says why nothing is listed. */
function showEmpty() { const empty = document.getElementById('empty'); if (empty) empty.hidden = channels.length > 0 || !connected; }
function renderList() {
  const list = document.getElementById('channel-list'); if (!list) return;
  renderNeeds(); renderUpdated(); renderAssistants(); readTasks(); readFacts();
  computerSwitcher();
  const shown = channels.filter((channel) => !shownComputer || channel.computer?.id === shownComputer);
  const several = new Set(channels.map((channel) => channel.computer?.id)).size > 1;
  // Each card is kept while it looks the same and drawn again in its place when it changes (audit A2/A8): an update that
  // changes nothing on screen (most do: one per input or output) touches nothing, and a focused card keeps the focus.
  const card = (channel: RemoteChannel) => ({ key: channel.sessionId, element: h('li', {},
    h('button', { className: `channel ${state(channel)}`, dataset: { ...tone(channel), engine: channel.engine }, onclick: () => showChannel(channel.sessionId) },
      avatar(channel.engine, channel.agent),
      h('span', { className: 'main' }, h('span', { className: 'line' }, h('span', { className: 'chip', dataset: { engine: channel.engine } }, `CH${channel.channel}`), h('strong', {}, channel.title)), (meta(channel, several) || channel.account) && h('span', { className: 'line' }, meta(channel, several) && h('small', {}, meta(channel, several)), account(channel))),
      badge(channel, 'tag'),
      ...factsLines(channel),
      channel.topic && h('span', { className: 'topic' }, channel.topic),
      // An approval is listed once, in Needs you above (with its exact request); the card keeps its colour and word.
      !channel.attention && !channel.running && channel.failed && !channel.finished && h('span', { className: 'ask failed' }, channel.failed))) });
  drawKeyed(list, shown.filter((channel) => !channel.finished).map(card));
  const box = document.getElementById('finished'); const finished = shown.filter((channel) => channel.finished);
  if (box) { box.hidden = !finished.length; const words = `${finished.length} finished`; const summary = box.querySelector('summary')!; if (summary.textContent !== words) summary.textContent = words; drawKeyed(document.getElementById('finished-list')!, finished.map(card)); }
  showEmpty();
  const add = document.getElementById('add-wrap'); if (add) add.hidden = !me?.canRun;
}

function disposeTerminal() { terminal?.dispose(); terminal = null; fit = null; }

/**
 * The phone shows a channel at its own size, like tmux: it works out how many columns and rows fit its screen at the
 * chosen text size and asks the computer to redraw the CLI at that size. The computer puts the desktop's size back
 * when the phone leaves the channel or disconnects, or the person types at the desktop. A− / A+ change the text size
 * (remembered on the phone), which changes how much fits.
 *
 * One rule, herdr's (1.36.0): the screen the person last used leads. Opening, touching or typing in a channel on the
 * phone draws it at the phone's size (every request carries `force`); clicking or typing in its tile on the computer
 * takes it back. Nothing else moves it: a phone that wakes, reconnects or redraws asks for nothing until it is
 * touched, and is locked or put away gives the channel back. While the computer leads, the phone shows its wider
 * screen at the chosen text size, panned sideways, never shrunk to unreadable text ("Desktop size" before 1.36.0).
 */
// The "Desktop size" choice of earlier versions is gone.
localStorage.removeItem(FIT_KEY);
const SIZE_KEY = 'trace-remote-font';
let textSize = Math.max(9, Math.min(20, Number(localStorage.getItem(SIZE_KEY)) || 13));
let sizeTimer: ReturnType<typeof setTimeout> | null = null; let sentSize = '';
/** Whether the phone wants the channel at its size, and the size it last asked for. */
let holding = false; let asked: { cols: number; rows: number } | null = null; let askedBefore: { cols: number; rows: number } | null = null;
/**
 * Whether the computer has drawn the channel at the phone's size. At the desktop's size the phone shows that layout
 * with its text shrunk to fit the screen's width. `shownAtPhone`: what the button shows, and so what pressing it does.
 */
let granted = false; let askAgain = false; let shownAtPhone = false;
/** The channel was just opened here: its first screen asks for the phone's size (a replay after a reconnect does not). */
let freshScreen = false;
/** The person is using the phone: the channel is drawn at the phone's size again. */
function useChannel() {
  // Already at the phone's size: tell the computer the phone is still in use (at most every few seconds). From 1.35.2 a
  // computer gives the size back only when its own tile is used, but one before that also took it from a quiet phone.
  if (holding && sentSize) { if (granted && Date.now() - touched > 4000) { touched = Date.now(); askAgain = true; requestSize(0); } return; }
  holding = true; sentSize = ''; requestSize();
}
/** When a touch last told the computer the phone is in use. */
let touched = 0;
/** `wait` gathers a burst of screen changes into one request; a channel's fresh screen asks at once. */
function requestSize(wait = 200) {
  if (!holding || document.visibilityState !== 'visible') return;
  if (sizeTimer) clearTimeout(sizeTimer);
  sizeTimer = setTimeout(() => {
    sizeTimer = null; const dims = fit?.proposeDimensions();
    // The desktop may have taken the channel back, or the phone been locked, while this waited.
    if (!holding || document.visibilityState !== 'visible') return;
    if (!current || !run || !terminal || !dims || !Number.isFinite(dims.cols) || !Number.isFinite(dims.rows)) return;
    // What fits at the chosen text size, even while the text is shrunk to show the desktop's layout.
    const scale = (terminal.options.fontSize ?? textSize) / textSize;
    const cols = Math.max(20, Math.min(300, Math.floor(dims.cols * scale))); const rows = Math.max(6, Math.min(200, Math.floor(dims.rows * scale))); const again = askAgain; askAgain = false;
    const key = `${current}:${run}:${cols}x${rows}`;
    if (key === sentSize && !again) return; sentSize = key; askedBefore = asked; asked = { cols, rows };
    const channel = current; const asking = run;
    // With force: the phone asks only while the person holds it. A watch-only phone may not take a channel by force (the
    // computer refuses), so it asks without, which the computer only records: it always sees the computer's size.
    void sizeChannel(channel, asking, cols, rows, !watchesOnly(me)).then((held) => { if (current === channel && run === asking) { granted = held; fitText(); } }).catch(() => { sentSize = ''; });
  }, wait);
}
/** Gives the channel being left back to the desktop's size. */
function leaveChannel() { dictation.current?.(); if (current) void releaseChannel(current).catch(() => {}); sentSize = ''; holding = false; asked = null; askedBefore = null; granted = false; }
function resizeText(step: number) {
  textSize = Math.max(9, Math.min(20, textSize + step)); localStorage.setItem(SIZE_KEY, String(textSize));
  if (terminal) { terminal.options.fontSize = textSize; holding = true; fitText(); requestSize(); }
}
/** Always the chosen text size. While the computer leads, a line says so and that a touch brings the channel here. */
function fitText() {
  if (!terminal || !fit) return;
  shownAtPhone = atPhoneSize(granted, holding);
  const line = document.getElementById('computer-size'); if (line) line.hidden = shownAtPhone;
  if (terminal.options.fontSize !== textSize) { terminal.options.fontSize = textSize; requestSize(); }
}

/**
 * A channel's screen. From 768 px (a tablet, or a phone on its side wide enough) the channels stay listed beside it, so
 * one tap moves between them; narrower, the channel takes the screen and the switcher in its header lists them.
 */
const wide = matchMedia('(min-width: 768px)');
wide.addEventListener('change', () => { if (current && !viewer && !botShown()) showChannel(current); });
function frame(top: Node, ...rest: Node[]) {
  if (!wide.matches) { app.replaceChildren(top, ...rest); return; }
  app.replaceChildren(top, h('nav', { id: 'side-list', className: 'side-list', aria: { label: 'Channels' } }), h('div', { className: 'split-main' }, ...rest)); renderSide();
}
/** The channels beside the one shown, in the list's order, each a row that opens it. */
function renderSide() {
  const side = document.getElementById('side-list'); if (!side) return;
  let rows = side.querySelector<HTMLElement>(':scope > .side-rows'); if (!rows) { rows = h('div', { className: 'side-rows' }); side.replaceChildren(h('h2', {}, 'Channels'), rows); }
  drawKeyed(rows, channels.map((item) => ({ key: item.sessionId, element: h('button', { type: 'button', className: `switch-row${item.sessionId === current ? ' current' : ''}`, aria: { current: item.sessionId === current ? 'page' : 'false' }, onclick: () => { if (item.sessionId !== current) showChannel(item.sessionId); } },
    h('span', { className: 'chip', dataset: { engine: item.engine } }, `CH${item.channel}`), h('span', { className: 'switch-name' }, item.title), badge(item)) })));
}
/** While no computer answers: said in words over the channel, not only by the header's dot turning amber; and why, once it was asked and did not answer. */
const offlineWords = () => `${unreachable || `Reconnecting to ${activeTarget().name ?? homeName() ?? 'the computer'}…`} The last screen stays, and typing waits until it answers.`;
const offlineNote = () => h('p', { className: 'banner warning offline-note', hidden: connected, aria: { role: 'status' } }, offlineWords());
function showChannel(sessionId: string) {
  // What this channel draws with, loaded first: shown again once it is here, if it is still the channel asked for.
  const wanted = channels.find((item) => item.sessionId === sessionId); const isChat = Boolean(wanted?.chat && wanted.engine !== 'shell');
  if (isChat ? !chatModule : !xtermModule) {
    // The channel shown before is left now, as below: once `current` names this one, the second pass would not leave it.
    enterInner(); leaveScreen(); if (current !== sessionId) { leaveChannel(); closeSheets(); } disposeTerminal(); closeChat(); closeScreen(); shownChat = null; current = sessionId;
    app.replaceChildren(h('p', { className: 'dim', aria: { role: 'status' } }, 'Opening…'));
    void (isChat ? loadChat() : loadXterm()).then(() => { if (current === sessionId) showChannel(sessionId); }, () => { if (current === sessionId) app.replaceChildren(h('p', { className: 'error', aria: { role: 'alert' } }, 'This channel could not be opened. Check the connection, then try again.')); });
    return;
  }
  enterInner(); leaveScreen(); closeScreen();
  // Another channel: the sheets of the one left go with it. The same one drawn again (its state changed) keeps its open sheet.
  if (current !== sessionId) { leaveChannel(); closeSheets(); }
  current = sessionId; run = null; holding = true; granted = false; freshScreen = true; disposeTerminal();
  const channel = channels.find((item) => item.sessionId === sessionId);
  // Set again below if this one is a chat, so a terminal shown after a chat is not taken for that chat.
  closeChat(); shownChat = null;
  // A chat channel: the conversation itself, as on the computer (phone/chat.tsx), with its approvals and Round Table.
  // A Gemini chat too (one that leads a Round Table, from 1.39), and a custom agent's ACP chat (phase 2). Each opens a table with
  // agents chosen here; on a Trace before 1.113.0 only Claude Code and Codex chats open one, the other joining.
  if (channel?.chat && channel.engine !== 'shell') {
    holding = false; shownChat = chatKey(channel);
    const container = h('main', { className: 'chat-host' });
    // Where Start, Stop and Restart say why they failed: a chat has no send-error line of its own here.
    frame(header(showList, h('h1', { className: 'title', id: 'channel-title' }), switcherButton(), controlsBox(channel)), offlineNote(), h('p', { id: 'control-error', className: 'error control-error', hidden: true, aria: { role: 'alert' } }), container);
    chatModule!.receiveSides(channels);
    unmountChat = chatModule!.mountChat(container, { sessionId, runId: channel.runId, engine: channel.engine, running: channel.running, send: chat, ...(watchesOnly(me) ? { watchOnly: WATCH_ONLY } : {}), ...(channel.agent ? { agentName: channel.agent.name, agentId: channel.agent.id } : {}),
      ...(me?.canRun && channel.engine !== 'gemini' && channel.engine !== 'custom' && (!channel.computer || channel.computer.id === me.computer) ? { openTable: () => openTableHere(channel) } : {}), ...(me?.canRun && me.tables ? { tables: { read: () => roundTables(sessionId), open: openRoundTable } } : {}),
      // The whole conversation from inside the chat (a custom agent's chat has no transcript on the computer).
      ...(channel.engine !== 'custom' ? { transcript: () => readTranscript(sessionId) } : {}),
      ...(channel.engine === 'claude' ? { context: () => readContext(sessionId) } : {}), ...(me?.canRun ? { aside: (open) => aside(sessionId, open) } : {}),
      follow: (id) => follow(id, (event) => { if (event.type === 'chat') chatModule?.receiveChat(event.data); else if (event.type === 'chat-replay') chatModule?.receiveReplay(event.data); }, () => {}, () => {}, false) });
    renderChannel(); listen(sessionId);
    return;
  }
  const title = h('h1', { className: 'title', id: 'channel-title' });
  const waiting = h('div', { id: 'waiting', className: 'banner waiting', hidden: true, aria: { role: 'status' } });
  const stopped = h('p', { id: 'stopped', className: 'banner neutral', hidden: true, aria: { role: 'status' } });
  const watchNote = h('p', { id: 'watch-only', className: 'banner neutral', hidden: true, aria: { role: 'note' } }, WATCH_ONLY);
  const output = h('div', { id: 'output', className: 'terminal', aria: { label: 'Channel output' } });
  const problem = h('p', { id: 'send-error', className: 'error', aria: { role: 'alert' } });
  const sendingLine = h('p', { id: 'sending', className: 'dim sending', hidden: true, aria: { role: 'status' } }, 'Sending…');
  const text = h('input', { id: 'text', autocomplete: 'off', placeholder: 'Type here, then Send', enterKeyHint: 'send', aria: { label: 'Message' } });
  const form = h('form', { className: 'compose' }, text, ...(dictationSupported() ? [micButton(text, { problem: 'send-error', here: () => current === sessionId, keep: (value) => drafts.set(sessionId, value) })] : []), h('button', { className: 'primary', type: 'submit' }, 'Send'));
  // The draft stays in the field until it has been delivered, and is cleared only if nothing new was typed meanwhile.
  // Drafts are kept per channel, so going back to the list and returning finds the message still there.
  text.value = drafts.get(sessionId); text.addEventListener('input', () => drafts.set(sessionId, text.value));
  form.onsubmit = async (event) => {
    event.preventDefault(); const value = text.value; if (!value) return;
    if (!await type(value + '\r')) return;
    // The channel may have been left and reopened while sending: clear only what still holds this message.
    const field = document.getElementById('text') as HTMLInputElement | null;
    if (field && current === sessionId && field.value === value) field.value = '';
    if (drafts.get(sessionId) === value) drafts.set(sessionId, '');
  };
  const keyButton = (key: Key) => h('button', { type: 'button', onclick: () => void type(key.data), ...(key.name ? { aria: { label: key.name } } : {}) }, key.label);
  const more = h('button', { type: 'button', className: 'more', aria: { label: 'More keys and tools', expanded: String(localStorage.getItem(MORE_KEY) === 'open') } }, 'More');
  const keys = h('div', { className: 'keys', aria: { role: 'group', label: 'Keys' } }, h('div', {}, ...MAIN_KEYS.map(keyButton), more));
  const extra = h('div', { className: 'keys extra', hidden: localStorage.getItem(MORE_KEY) !== 'open', aria: { role: 'group', label: 'More keys' } }, ...MORE_KEYS.map((row) => h('div', {}, ...row.map(keyButton))));
  // More stays as left on this phone: open for someone who uses the extra keys, closed for the most screen.
  more.onclick = () => { const open = extra.hidden; extra.hidden = !open; tools.hidden = !open; more.setAttribute('aria-expanded', String(open)); localStorage.setItem(MORE_KEY, open ? 'open' : 'closed'); fit && requestAnimationFrame(() => requestSize()); };
  // The channel's tools sit with the keys, under the thumb, leaving the header room for the channel's name.
  const tools = h('div', { className: 'tools', hidden: localStorage.getItem(MORE_KEY) !== 'open', aria: { role: 'toolbar', label: 'Channel' } }, h('button', { type: 'button', onclick: () => showCopy(), aria: { label: 'Copy text from the channel' } }, 'Copy'),
    channel && (channel.engine === 'claude' || channel.engine === 'codex' || channel.engine === 'gemini') ? h('button', { type: 'button', onclick: () => void showConversation(sessionId), title: 'The whole conversation, including what was said before restarts' }, 'Conversation') : null,
    pictureButton(sessionId),
    h('button', { type: 'button', onclick: () => resizeText(-1), aria: { label: 'A− smaller text' } }, 'A−'), h('button', { type: 'button', onclick: () => resizeText(1), aria: { label: 'A+ larger text' } }, 'A+'));
  // Touching anything in the channel (the screen, the keys, the message box) is using it.
  const selected = h('div', { className: 'select-bar', hidden: true, aria: { role: 'toolbar', label: 'Selected text' } });
  const computerSize = h('p', { id: 'computer-size', className: 'dim computer-size', hidden: true, aria: { role: 'status' } }, 'Shown at the computer’s size, where it was last used. Touch the screen to bring it to this phone.');
  frame(header(showList, title, switcherButton(), ...(channel ? [controlsBox(channel)] : [])), h('main', { className: 'channel-view', id: 'channel-view', onpointerdown: useChannel }, offlineNote(), waiting, stopped, watchNote, computerSize, output, selected, problem, sendingLine, extra, tools, keys, form));
  // Always readable by VoiceOver or TalkBack: a phone shows one terminal at a time, so the accessibility tree costs little (audit P1).
  terminal = new xtermModule!.Terminal({ cols: channel?.cols ?? 80, rows: channel?.rows ?? 24, fontFamily: TERMINAL_FONT, fontSize: textSize, lineHeight: 1.2, scrollback: 3000, screenReaderMode: true, cursorBlink: false, allowProposedApi: true,
    theme: { ...TERMINAL_THEME, cursor: channel ? ENGINE_CURSOR[channel.engine] : TERMINAL_THEME.cursor } });
  measureLikeTheCLIs(terminal); fit = new xtermModule!.FitAddon(); terminal.loadAddon(fit);
  terminal.open(output);
  // The terminal only shows the channel. Typed straight into it, a phone keyboard's autocorrect and predictions rewrite
  // words as they are typed and every rewrite reaches the CLI, garbling the text; so tapping the terminal opens the
  // message box instead, where the keyboard works as in any text field. Its replies to the CLI's queries are not sent
  // either: the desktop's terminal answers them.
  terminal.options.disableStdin = true; terminal.textarea?.setAttribute('inputmode', 'none'); terminal.textarea?.setAttribute('tabindex', '-1');
  output.addEventListener('click', (event) => { if (terminal && !tapScreen(output, terminal, event)) text.focus(); });
  selectByHold(output, terminal, selected); scrollBySwipe(output, terminal);
  fitText(); renderChannel(); listen(sessionId);
}

/**
 * Swiping scrolls the channel. xterm 6 scrolls only for the mouse wheel (it has no touch scrolling), so the phone does
 * it: a CLI drawn in the normal screen scrolls the terminal's own scrollback, and a full-screen CLI that takes mouse
 * reports (Claude Code's full-screen view, whose alternate screen has no scrollback) is sent wheel reports instead, one
 * per line swiped (SGR encoding, which Claude Code asks for). A horizontal swipe is left to the browser, which pans a
 * desktop-sized channel that is wider than the screen.
 */
function scrollBySwipe(element: HTMLElement, screen: Terminal) {
  let last: { x: number; y: number } | null = null; let swiped = 0; let vertical: boolean | null = null;
  element.addEventListener('touchstart', (event) => { last = event.touches.length === 1 ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null; swiped = 0; vertical = null; }, { capture: true, passive: true });
  element.addEventListener('touchmove', (event) => {
    if (last === null || event.touches.length !== 1) return;
    const { clientX: x, clientY: y } = event.touches[0];
    vertical ??= Math.abs(y - last.y) >= Math.abs(x - last.x) ? true : Math.abs(x - last.x) > 4 ? false : null;
    if (vertical !== true) { if (vertical === false) last = null; return; }
    event.preventDefault(); event.stopPropagation();
    swiped += last.y - y; last = { x, y };
    const line = element.clientHeight / screen.rows; const lines = Math.trunc(swiped / line); if (!lines || terminal !== screen) return;
    swiped -= lines * line;
    // Moving the finger up shows newer lines (wheel down, 65); moving it down shows older ones (wheel up, 64).
    if (fullScreen(screen)) void type(`\x1b[<${lines > 0 ? 65 : 64};${Math.ceil(screen.cols / 2)};${Math.ceil(screen.rows / 2)}M`.repeat(Math.abs(lines)));
    else screen.scrollLines(lines);
  }, { capture: true, passive: false });
  element.addEventListener('touchend', () => { last = null; }, { capture: true, passive: true });
}

/** A full-screen CLI that takes mouse reports (Claude Code's full-screen view). */
const fullScreen = (screen: Terminal) => screen.buffer.active.type === 'alternate' && screen.modes.mouseTrackingMode !== 'none';

/**
 * A tap on a full-screen CLI is a click there (press and release, SGR encoding), so its own buttons work, such as the
 * one in Claude Code's full-screen view that jumps back to the newest output; the message box below is tapped to type.
 * Returns false for a CLI drawn in the normal screen, where a tap opens the message box.
 */
function tapScreen(element: HTMLElement, screen: Terminal, event: MouseEvent) {
  if (!fullScreen(screen)) return false;
  const { col, row } = cellAt(element, screen, event.clientX, event.clientY);
  void type(`\x1b[<0;${col + 1};${row + 1}M\x1b[<0;${col + 1};${row + 1}m`); return true;
}
/** The on-screen cell (from 0) under a point, from the drawn grid's bounds, which include any panning of a wide channel. */
function cellAt(element: HTMLElement, screen: Terminal, x: number, y: number) {
  const grid = (element.querySelector('.xterm-screen') ?? element).getBoundingClientRect();
  return { col: Math.min(screen.cols - 1, Math.max(0, Math.floor((x - grid.left) / (grid.width / screen.cols)))), row: Math.min(screen.rows - 1, Math.max(0, Math.floor((y - grid.top) / (grid.height / screen.rows)))) };
}

/**
 * Press and hold the channel to select text, and drag to select more; a bar then offers to copy it. xterm selects only
 * with a mouse, so the phone drives xterm's own selection, which works in a full-screen CLI too (where a mouse drag
 * would go to the CLI). The text is taken when the finger lifts, so a redraw that clears the selection loses nothing.
 * Registered before the swipe, so a drag that selects does not also scroll.
 */
function selectByHold(element: HTMLElement, screen: Terminal, bar: HTMLElement) {
  let timer: ReturnType<typeof setTimeout> | undefined; let start: { x: number; y: number } | null = null;
  let anchor: { col: number; row: number } | null = null; let swallowClick = false;
  const cell = (x: number, y: number) => { const at = cellAt(element, screen, x, y); return { col: at.col, row: at.row + screen.buffer.active.viewportY }; };
  const extend = (x: number, y: number) => {
    if (!anchor) return; const end = cell(x, y);
    const [from, to] = end.row < anchor.row || (end.row === anchor.row && end.col < anchor.col) ? [end, anchor] : [anchor, end];
    screen.select(from.col, from.row, (to.row - from.row) * screen.cols + to.col - from.col + 1);
  };
  const close = () => { screen.clearSelection(); bar.hidden = true; bar.replaceChildren(); };
  const offer = (text: string) => {
    const status = h('span', { className: 'dim', aria: { live: 'polite' } }, `${text.length.toLocaleString()} characters`);
    bar.replaceChildren(status, h('button', { className: 'primary', type: 'button', onclick: async () => {
      try { await navigator.clipboard.writeText(text); status.textContent = 'Copied.'; setTimeout(close, 800); }
      catch { close(); showCopy(); }
    } }, 'Copy'), h('button', { type: 'button', onclick: close }, 'Cancel'));
    bar.hidden = false;
  };
  element.addEventListener('touchstart', (event) => {
    clearTimeout(timer); anchor = null; start = event.touches.length === 1 ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null; if (!start) return;
    const at = start; timer = setTimeout(() => { if (terminal !== screen) return; anchor = cell(at.x, at.y); extend(at.x, at.y); navigator.vibrate?.(10); }, 450);
  }, { capture: true, passive: true });
  element.addEventListener('touchmove', (event) => {
    const touch = event.touches[0]; if (!touch) return;
    if (anchor) { event.preventDefault(); event.stopImmediatePropagation(); extend(touch.clientX, touch.clientY); return; }
    if (start && Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > 8) { clearTimeout(timer); start = null; }
  }, { capture: true, passive: false });
  const end = (event: TouchEvent) => {
    clearTimeout(timer); start = null; if (!anchor) return;
    // Moves can be dropped or merged; where the finger lifts is where the selection ends.
    const lifted = event.type === 'touchend' ? event.changedTouches[0] : undefined; if (lifted) extend(lifted.clientX, lifted.clientY);
    anchor = null;
    // A browser that sends no click after a hold must not swallow the next real tap.
    swallowClick = true; setTimeout(() => { swallowClick = false; }, 400);
    const text = screen.getSelection(); if (text.trim()) offer(text); else close();
  };
  element.addEventListener('touchend', end, { capture: true, passive: true }); element.addEventListener('touchcancel', end, { capture: true, passive: true });
  // The tap that ends a hold, or one that dismisses a selection, neither opens the message box nor clicks in the CLI.
  element.addEventListener('click', (event) => {
    if (!swallowClick && bar.hidden) return;
    if (!swallowClick) close(); swallowClick = false; event.stopPropagation(); event.preventDefault();
  }, { capture: true });
  element.addEventListener('contextmenu', (event) => event.preventDefault());
}

/**
 * The channel's text in a sheet the phone can select from: xterm has no touch selection, and tapping the terminal
 * opens the message box. Shows the whole scrollback (a full-screen CLI's alternate screen has only what is shown).
 */
function showCopy() {
  if (!terminal) return;
  const buffer = terminal.buffer.active; const lines: string[] = [];
  for (let index = 0; index < buffer.length; index++) lines.push(buffer.getLine(index)?.translateToString(true) ?? '');
  while (lines.length && !lines.at(-1)!.trim()) lines.pop();
  const text = lines.join('\n');
  const body = h('pre', { className: 'copy-text', tabIndex: 0 }, text || '(Nothing to copy yet.)');
  const status = h('span', { className: 'dim', aria: { live: 'polite' } });
  let close = () => {};
  const copyAll = h('button', { className: 'primary', type: 'button', onclick: async () => {
    try { await navigator.clipboard.writeText(text); status.textContent = 'Copied.'; }
    catch { const range = document.createRange(); range.selectNodeContents(body); const selection = getSelection(); selection?.removeAllRanges(); selection?.addRange(range); status.textContent = 'Selected: use Copy from the menu.'; }
  } }, 'Copy all');
  const sheet = h('div', { className: 'copy-sheet', aria: { role: 'dialog', modal: 'true', label: 'Copy text' } },
    h('div', { className: 'copy-bar' }, h('strong', {}, 'Copy text'), status, copyAll, h('button', { className: 'icon small', type: 'button', onclick: () => close() }, 'Done')),
    h('p', { className: 'dim' }, 'Press and hold to select part of it, or copy it all.'), body);
  close = openSheet(sheet); body.scrollTop = body.scrollHeight;
}

/**
 * A Claude Code, Codex or Gemini channel's whole conversation, from its CLI's transcript on the computer: the screen shows only
 * the current run, so this is where what was said before a restart can be read again.
 */
/** A channel's whole conversation from its CLI's transcript on its computer (null when there is none). */
async function readTranscript(sessionId: string) { return (await (await api(`/api/transcript?sessionId=${encodeURIComponent(sessionId)}`)).json() as { transcript: ChannelTranscript }).transcript; }
/** How full a chat's context is and when it last replied (null from a computer that cannot say), for the idle compact offer. */
async function readContext(sessionId: string) { return (await (await api(`/api/run-context?sessionId=${encodeURIComponent(sessionId)}`)).json() as { context: RunContext }).context; }
async function showConversation(sessionId: string) {
  const status = h('span', { className: 'dim', aria: { live: 'polite' } }, 'Reading…');
  const body = h('div', { className: 'copy-text conversation', tabIndex: 0 });
  const sheet = h('div', { className: 'copy-sheet', aria: { role: 'dialog', modal: 'true', label: 'Conversation' } },
    h('div', { className: 'copy-bar' }, h('strong', {}, 'Conversation'), status, h('button', { className: 'icon small', type: 'button', onclick: () => close() }, 'Done')), body);
  const close = openSheet(sheet);
  try {
    const transcript = await readTranscript(sessionId);
    if (!transcript?.messages.length) { status.textContent = ''; body.append(h('p', { className: 'dim' }, 'No saved conversation yet. It appears once the agent has answered in this channel.')); return; }
    status.textContent = transcript.messages.length === 200 ? 'Latest 200 messages' : '';
    for (const message of transcript.messages) {
      if (message.role === 'user') { body.append(h('p', { className: 'said you' }, h('b', {}, 'You  '), message.text || (message.images ? `(${message.images === 1 ? 'an image' : `${message.images} images`})` : ''))); continue; }
      for (const block of message.blocks) {
        if (block.type === 'text') body.append(h('p', { className: 'said agent' }, block.text));
        else if (block.type === 'tool') body.append(h('p', { className: 'said tool dim' }, `▸ ${block.name}`));
      }
    }
    body.scrollTop = body.scrollHeight;
  } catch (error) { status.textContent = ''; body.append(h('p', { className: 'error', aria: { role: 'alert' } }, (error as Error).message)); }
}

function renderChannel() {
  const channel = channels.find((item) => item.sessionId === current); if (!channel) return;
  updateSwitcher(); seenHere(); renderSide();
  const title = document.getElementById('channel-title');
  // Two lines, so the name keeps the most room beside the channel's buttons: the name, then CH2, the state and the account.
  title?.replaceChildren(h('span', { className: 'title-line' }, h('span', { className: 'title-name' }, channel.title)), h('span', { className: 'title-line' }, h('span', { className: 'chip', dataset: { engine: channel.engine } }, `CH${channel.channel}`), badge(channel), account(channel)));
  const controls = document.getElementById('channel-controls'); if (controls && controls.dataset.key !== controlsKey(channel)) controls.replaceWith(controlsBox(channel));
  renderWaiting(channel); renderStopped(channel);
  // A chat has no screen to size or reset: its view follows the conversation itself.
  if (channel.chat) return;
  // A restarted channel is a new process: its screen starts afresh, as on the desktop, at the desktop's size until the phone's is granted.
  if (channel.runId && channel.runId !== run) { run = channel.runId; granted = false; inOrder((screen) => screen.reset()); requestSize(); }
  if (channel.cols && channel.rows) resizeTo(channel.cols, channel.rows);
}

/**
 * What the channel waits for, and, for an approval this phone may answer, Allow and Deny: they send the CLI's own answer
 * (shared/terminal-approval.ts) through the same input as the keys. A watch-only phone, a question the agent asks and a
 * plain terminal get the words alone. Drawn again only when what it waits for changes, so a press is not lost.
 */
function renderWaiting(channel: RemoteChannel) {
  const box = document.getElementById('waiting'); if (!box) return;
  const offered = waitingAnswer(channel, me, answered);
  const key = channel.attention ? `${channel.runId}|${channel.attentionId ?? channel.attention}|${offered}` : '';
  box.hidden = !channel.attention; if (box.dataset.key === key) return; box.dataset.key = key;
  if (!channel.attention) { box.replaceChildren(); return; }
  const text = h('span', { className: 'banner-text' }, h('strong', {}, 'Needs you: '), channel.attention);
  if (offered === 'answered') { box.replaceChildren(h('div', { className: 'banner-body' }, text, h('span', { className: 'dim', role: 'status' }, ANSWERED))); return; }
  // An approval whose keys Trace does not know (Gemini, a custom agent): answered on the screen, with its own keys.
  if (offered === 'keys') { box.replaceChildren(h('div', { className: 'banner-body' }, text, h('small', { className: 'dim' }, 'Answer it on the screen below, with the keys it shows.'))); return; }
  const keys = offered === 'buttons' ? approvalKeys(channel.engine, channel.waitingFor) : null;
  if (!keys) { box.replaceChildren(text); return; }
  const asked = channel.attentionId!;
  const answer = (data: string, said: string) => async () => {
    for (const button of buttons.querySelectorAll('button')) button.disabled = true; sent.textContent = 'Sending…';
    // Answered meanwhile (on the computer, another phone): said, and the request is shown as answered, without buttons.
    if (await type(data, asked, () => { answered.add(asked); delete box.dataset.key; renderChannel(); })) sent.textContent = said;
    else if (!answered.has(asked)) { sent.textContent = ''; for (const button of buttons.querySelectorAll('button')) button.disabled = false; }
  };
  const sent = h('span', { className: 'dim', aria: { live: 'polite' } });
  const buttons = h('div', { className: 'row approval' }, h('button', { type: 'button', className: 'allow primary', onclick: answer(keys.allow, 'Allowed. Waiting for the agent…') }, 'Allow'), h('button', { type: 'button', onclick: answer(keys.deny, 'Denied. Waiting for the agent…') }, 'Deny'), sent);
  box.replaceChildren(h('div', { className: 'banner-body' }, text, buttons));
}
/** Requests this phone heard were already answered (their attention ids): shown so, without buttons, until the channel moves on (pruneAnswered). */
const answered = new Set<string>();
/**
 * A terminal channel that is not running says so, and why it cannot be typed into from here: Start is in the header for
 * a phone that may start agents; otherwise it is started on the computer, or the phone allowed to start it there.
 */
function renderStopped(channel: RemoteChannel) {
  const line = document.getElementById('stopped'); const view = document.getElementById('channel-view'); if (!line || !view) return;
  const mine = Boolean(me?.canRun && (!channel.computer || channel.computer.id === me.computer));
  line.hidden = channel.running;
  line.textContent = channel.running ? '' : mine ? 'Not running. Start it with Start at the top to type into it.' : `Not running. Start it in Trace on the computer. To start it from this phone, turn on Can start and stop agents for it in ${PHONE_ACCESS_PLACE}.`;
  view.classList.toggle('not-running', !channel.running);
  for (const control of view.querySelectorAll<HTMLButtonElement | HTMLInputElement>('.keys button, .compose input, .compose button')) control.disabled = !channel.running;
  // A watch-only phone gets no keys and no message box, only the line saying how to allow it (More keeps Copy and the text size).
  const watching = watchesOnly(me); const note = document.getElementById('watch-only'); if (note) note.hidden = !watching;
  for (const control of view.querySelectorAll<HTMLElement>('.keys button:not(.more), .compose')) control.hidden = watching;
  const picture = document.getElementById('paste-picture'); if (picture) picture.hidden = !pastesPicture(channel, me);
}

/**
 * Applies a change to the terminal once everything written before it has been drawn (xterm draws writes later), and
 * before anything written after: a resize or reset keeps its place among the output, as the CLI produced it.
 */
function inOrder(change: (screen: Terminal) => void) {
  const screen = terminal; screen?.write('', () => { if (terminal === screen) change(screen); });
}
function resizeTo(cols: number, rows: number) {
  inOrder((screen) => { if (screen.cols !== cols || screen.rows !== rows) screen.resize(cols, rows); fitText(); });
}

/**
 * Sends input to the channel being shown; true once the computer has taken it. `attention`: an approval's answer names
 * the request; refused because it was answered meanwhile, `answered` is called instead of showing an error.
 */
async function type(data: string, attention?: string, answered?: () => void) {
  const channel = channels.find((item) => item.sessionId === current); const problem = document.getElementById('send-error');
  if (problem) problem.textContent = '';
  if (!channel?.runId || channel.runId !== run) { if (problem) problem.textContent = 'This channel is not running. Start it in Trace on your computer.'; return false; }
  if (data.length > INPUT_LIMIT) { if (problem) problem.textContent = `Messages sent from the phone can be at most ${(INPUT_LIMIT - 1).toLocaleString('en-US')} characters.`; return false; }
  // A slow network: say the key is on its way, so a tap that shows nothing yet is not taken for one that was lost.
  // A status, not the alert line; it stays while any key is still on its way.
  sending++; const slow = setTimeout(() => { const line = document.getElementById('sending'); if (line && sending) line.hidden = false; }, 1000);
  try { await send(channel.sessionId, run, data, attention); return true; }
  // Only this app's own computer unpairing the phone means pairing again; another computer's key being removed does not.
  catch (e) { if (answered && (e as { status?: number }).status === 409 && (e as Error).message === ANSWERED) answered();
    else if (e instanceof Unpaired && e.home) showPair(e.message); else if (problem) problem.textContent = e instanceof Unpaired ? `That computer no longer accepts this phone. Remove and add it again under ${PHONE_ACCESS_PLACE} there.` : (e as Error).message; return false; }
  finally { clearTimeout(slow); const line = document.getElementById('sending'); if (!--sending && line) line.hidden = true; }
}
/**
 * A picture from this phone for the channel shown (a Claude Code or Codex terminal on this computer): the computer puts it on ITS clipboard,
 * replacing what was copied there, and pastes it with the CLI's image key. Asked first, as that side effect is the computer's person's too.
 */
function pictureButton(sessionId: string) {
  const input = h('input', { type: 'file', accept: 'image/png,image/jpeg', hidden: true, aria: { label: 'Choose a picture' } });
  const button = h('button', { type: 'button', id: 'paste-picture', hidden: true, title: 'Paste a picture into this channel through the computer’s clipboard', onclick: () => input.click() }, 'Picture');
  input.onchange = async () => {
    const file = input.files?.[0]; input.value = ''; const line = document.getElementById('send-error'); if (!file || !line) return; line.textContent = '';
    const refused = pictureProblem(file.type, file.size); if (refused) { line.textContent = refused; return; }
    const channel = channels.find((item) => item.sessionId === sessionId);
    if (!channel?.runId || channel.runId !== run) { line.textContent = 'This channel is not running. Start it in Trace on your computer.'; return; }
    if (!confirm(`Paste this picture into CH${channel.channel}? It is put on the computer’s clipboard, replacing whatever was copied there, and pasted into the channel.`)) return;
    button.disabled = true; line.textContent = '';
    try {
      const image = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1] ?? ''); reader.onerror = () => reject(new Error('That picture could not be read.')); reader.readAsDataURL(file); });
      await api('/api/paste-image', { method: 'POST', body: JSON.stringify({ sessionId, runId: channel.runId, image }) });
    } catch (e) { if (e instanceof Unpaired && e.home) showPair(e.message); else line.textContent = (e as Error).message; }
    finally { button.disabled = false; }
  };
  return h('span', {}, button, input);
}
/** Stops the dictation that is listening, if any (leaving the channel stops it). */
const dictation: { current: (() => void) | null } = { current: null };
const MIC = '<path d="M12 19v3"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><rect x="9" y="2" width="6" height="13" rx="3"/>';
/** Speak instead of typing: the words fill the message box (after what is there), and Send still sends them. */
function micButton(field: HTMLInputElement | HTMLTextAreaElement, box: { /** The id of the line that says what went wrong. */ problem: string; /** Whether the box is still on the screen. */ here: () => boolean; keep: (value: string) => void }) {
  const hint = field.placeholder;
  const button = h('button', { type: 'button', className: 'mic icon-only', title: 'Speak a message', aria: { label: 'Speak a message', pressed: 'false' } }); button.innerHTML = iconSvg(MIC);
  const listening = (on: boolean) => { button.classList.toggle('listening', on); button.setAttribute('aria-pressed', String(on)); field.placeholder = on ? 'Listening… tap the microphone to stop' : hint; };
  button.onclick = () => {
    if (dictation.current) { dictation.current(); return; }
    const problem = document.getElementById(box.problem); if (problem) problem.textContent = '';
    const before = field.value; listening(true);
    // A start that failed at once is not kept (listenInto): its stop does nothing, and every later tap only "stopped" it.
    listenInto(dictation, (spoken) => { if (!box.here()) return; field.value = withSpoken(before, spoken); box.keep(field.value); },
      (error) => { listening(false); const line = document.getElementById(box.problem); if (error && line && box.here()) line.textContent = error; });
  };
  return button;
}
/** Keys typed on the phone that the computer has not taken yet. */
let sending = 0;

function onEvent(event: StreamEvent) {
  // A chat's events come only while its view (and so the chat module) is shown.
  if (event.type === 'chat') { chatModule?.receiveChat(event.data); return; }
  if (event.type === 'chat-replay') { chatModule?.receiveReplay(event.data); return; }
  // A bot's chat is no channel: drawn again as itself when what this phone may do changes (its message box comes or goes).
  if (event.type === 'me') { me = event.data; if (!me.canRun) { assistants = null; asksOpen?.draw(); } renderList(); tabAgain(); const bot = botShown(); if (bot) void showBotChat(bot.botId, bot.name); else if (current) showChannel(current); return; }
  if (event.type === 'bot-chats') { void readBotAttention(); botShown()?.again(); window.dispatchEvent(new Event(BOT_CHATS_EVENT)); return; }
  if (event.type === 'assistants') { assistants = event.data.assistants; renderNeeds(); renderAssistants(); asksOpen?.draw(); return; }
  if (event.type === 'version') { computerVersion(event.data); return; }
  if (event.type === 'channels') {
    channels = event.data; chatModule?.receiveSides(channels); pruneAnswered(answered, channels); renderList(); renderChannel();
    // A chat shown here that started, stopped or restarted is drawn again for its new run.
    const shown = channels.find((item) => item.sessionId === current);
    // Drawn again when the chat starts, stops or restarts, and when the channel turns out to be a chat (or not) after it
    // was opened as the other kind: opened from an alert before the list arrived, it was drawn as a terminal and stayed one.
    const wanted = shown?.chat && shown.engine !== 'shell' ? chatKey(shown) : null;
    if (shown && wanted !== shownChat) showChannel(shown.sessionId);
    // The list that arrives after an alert was tapped (on connecting, or just after) decides whether its channel opens.
    if (opening) { const id = opening; opening = null; if (channels.some((item) => item.sessionId === id)) showChannel(id); }
    return;
  }
  if (event.data.sessionId !== current || !terminal) return;
  if (event.type === 'resize') {
    const channel = channels.find((item) => item.sessionId === event.data.sessionId); if (channel?.runId === event.data.runId) Object.assign(channel, { cols: event.data.cols, rows: event.data.rows });
    // The computer applied the phone's size, or took it back (the person typed there).
    // The size the phone asked for before its latest can still arrive after it: that is the phone's too, not the desktop's.
    const mine = (size: typeof asked) => Boolean(size && event.data.cols === size.cols && event.data.rows === size.rows);
    const had = granted; if (event.data.runId === run) granted = mine(asked) || mine(askedBefore);
    if (event.data.runId === run) resizeTo(event.data.cols, event.data.rows);
    // The desktop took the channel back (the person typed there): the phone leaves it at that size until it is used.
    if (event.data.runId === run && takenBack(had, holding, Boolean(asked && sentSize), mine(asked) || mine(askedBefore))) { holding = false; sentSize = ''; }
    return;
  }
  if (event.type === 'replay') {
    const restarted = run !== null && event.data.runId !== run;
    run = event.data.runId; inOrder((screen) => screen.reset()); resizeTo(event.data.cols, event.data.rows);
    terminal.write(event.data.data); sentSize = '';
    // The channel just opened here, or restarted, asks for the phone's size at once. A replay after a reconnect asks for
    // nothing until the channel is touched (the rule above): before 1.43.0 it took the size by force, even while the
    // person typed at the computer.
    if (replayAsks(freshScreen, restarted)) { freshScreen = false; requestSize(0); } else { holding = false; fitText(); }
    return;
  }
  // Output of a run the channel list has not announced yet (a restart): the computer sends events in order, so it is the
  // newer run, and its first lines (dropped before) start the fresh screen.
  if (run && event.data.runId !== run) { run = event.data.runId; granted = false; inOrder((screen) => screen.reset()); requestSize(); }
  if (event.data.runId === run) terminal.write(event.data.data);
}

// Rotating the phone, or the keyboard opening or closing, changes how much fits.
window.addEventListener('resize', () => requestSize()); window.visualViewport?.addEventListener('resize', () => requestSize());
// A locked phone, or one showing another app, gives the channel back; coming back to it takes it again, if it held it.
document.addEventListener('visibilitychange', () => {
  if (!current) return;
  // Coming back asks for nothing until the phone is touched (herdr: only use moves the size).
  if (document.visibilityState === 'visible') { sentSize = ''; fitText(); seenHere(); }
  else { void releaseChannel(current).catch(() => {}); sentSize = ''; holding = false; granted = false; }
});
/** Back at the front, or back online: a stream that died while the phone slept is replaced (after a moment for what was held up to arrive). */
const wake = () => { if (document.visibilityState === 'visible') setTimeout(() => revive(), 2000); };
document.addEventListener('visibilitychange', wake); window.addEventListener('online', wake); window.addEventListener('pageshow', (event) => { if (event.persisted) wake(); });
// Alerts arrive through the service worker; tapping one opens its channel.
if ('serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('message', (event) => {
    const data = event.data as { open?: string; view?: string; botId?: string | null }; if (!token.get()) return;
    if (data.view === 'assistants') { showList(); showAsks(); } else if (data.view === 'bots') showTab('more', 'bots', data.botId ?? null); else if (data.open) openChannel(data.open);
  });
}
/**
 * The switcher in a channel's header (herdr's mobile switch): how many other channels need you, and a list with those
 * first, then the running ones, then the rest; one tap opens a channel without going back to the list.
 */
/** Its own class: `.switcher` is the list's computer picker, whose bottom margin pushed this button to the top of the bar. Fixed markup: lucide's Layers. */
const LAYERS = '<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>';
function switcherButton() {
  const button = h('button', { id: 'switcher', type: 'button', className: 'small channel-switcher', onclick: () => showSwitcher(), aria: { label: 'Switch channel', haspopup: 'dialog' } }); button.innerHTML = iconSvg(LAYERS); return button;
}
function updateSwitcher() {
  const button = document.getElementById('switcher'); if (!button) return;
  const waiting = channels.filter((item) => item.sessionId !== current && channelState(item) === 'waiting').length;
  // Drawn again only when the count changes (audit A8), not at every update.
  if (button.dataset.waiting === String(waiting)) return; button.dataset.waiting = String(waiting);
  button.innerHTML = iconSvg(LAYERS); if (waiting) button.append(h('span', { className: 'count waiting', aria: { hidden: 'true' } }, String(waiting)));
  button.setAttribute('aria-label', waiting ? `Switch channel, ${waiting} need you` : 'Switch channel');
}
function showSwitcher() {
  document.getElementById('switch-sheet')?.remove();
  let close = () => {};
  const rows = switcherOrder(channels).map((item) => h('button', { type: 'button', className: `switch-row${item.sessionId === current ? ' current' : ''}`, aria: { current: item.sessionId === current ? 'true' : 'false' }, onclick: () => { close(); if (item.sessionId !== current) showChannel(item.sessionId); } },
    h('span', { className: 'chip', dataset: { engine: item.engine } }, `CH${item.channel}`), h('span', { className: 'switch-name' }, item.title), badge(item)));
  const sheet = h('div', { id: 'switch-sheet', className: 'switch-sheet', aria: { role: 'dialog', modal: 'true', label: 'Switch channel' } },
    h('div', { className: 'switch-panel' }, h('div', { className: 'switch-head' }, h('strong', {}, 'Channels'), h('button', { type: 'button', onclick: () => close() }, 'Close')), ...rows));
  sheet.addEventListener('click', (event) => { if (event.target === sheet) close(); });
  close = openSheet(sheet);
}

/**
 * A bot's chat the computer runs on its Bots page (docs/bots.md, section 22): no channel, so it opens from Bots, by its bot.
 * Running, it is followed, written to and answered as a channel's chat (the computer counts it as one of its own for that);
 * stopped, its saved conversation shows and a message to it starts it there (POST /api/bot-chat). A watch-only phone
 * reads it and writes nothing (the computer refuses with 403 all the same).
 */
async function showBotChat(botId: string, name: string) {
  enterInner(); leaveScreen(); closeScreen(); leaveChannel(); closeSheets(); disposeTerminal(); closeChat(); shownChat = null; current = null; shownBot = null;
  // Another screen opened while this one was being read (a tab, a channel): it stays, and this chat is not drawn over it.
  const opening = h('p', { className: 'dim', aria: { role: 'status' } }, 'Opening…'); app.replaceChildren(opening);
  const read = async () => (await (await api('/api/bot-chats')).json() as RemoteBotChat[]).find((chat) => chat.botId === botId);
  let module: ChatModule; let entry: RemoteBotChat | undefined;
  try { module = chatModule ?? await loadChat(); entry = await read(); } catch (error) { if (opening.isConnected) app.replaceChildren(h('p', { className: 'error', aria: { role: 'alert' } }, (error as Error).message)); return; }
  if (!opening.isConnected) return;
  if (!entry) { app.replaceChildren(h('p', { className: 'error', aria: { role: 'alert' } }, `${name} has no chat on the computer now.`)); return; }
  // Still a channel in the computer's workspace (docs/bots.md, section 22.6): opened as that channel, which the phone lists while it runs.
  if (entry.workspace) {
    if (channels.some((channel) => channel.sessionId === entry!.sessionId)) { showChannel(entry.sessionId); return; }
    app.replaceChildren(header(() => showTab('more', 'bots', botId), h('h1', { className: 'title' }, `${name}’s chat`)), h('p', { className: 'dim', aria: { role: 'status' } }, `${name}’s chat is a channel on the computer, and it is not running. It opens here once it runs there.`)); return;
  }
  const sessionId = entry.sessionId; let drawn = '';
  // Stopped: its saved conversation, read on the computer. Either way its next run goes on in this thread.
  let saved: ChannelTranscript = null; if (!entry.running) try { saved = (await (await api(`/api/transcript?sessionId=${encodeURIComponent(sessionId)}`)).json() as { transcript: ChannelTranscript }).transcript; } catch { /* Shown without it. */ }
  if (!opening.isConnected) return;
  current = sessionId;
  const container = h('main', { className: 'chat-host' }); const bar = header(() => showTab('more', 'bots', botId), h('h1', { className: 'title' }, h('span', { className: 'title-line' }, h('span', { className: 'title-name' }, `${name}’s chat`))));
  bar.querySelector('button.icon')?.setAttribute('aria-label', 'Back to Bots');
  app.replaceChildren(bar, offlineNote(), h('p', { id: 'control-error', className: 'error control-error', hidden: true, aria: { role: 'alert' } }), container);
  const agent = entry.agentName ?? (entry.engine === 'codex' ? 'Codex' : entry.engine === 'claude' ? 'Claude' : 'Agent');
  module.showSaved(sessionId, saved, agent);
  const mount = (now: RemoteBotChat) => { if (current !== sessionId) return; drawn = `${now.runId}:${now.running}`; closeChat(); unmountChat = module.mountChat(container, { sessionId, runId: now.runId, engine: now.engine, running: now.running, send: chat, ...(watchesOnly(me) ? { watchOnly: WATCH_ONLY } : {}), ...(now.agentName ? { agentName: now.agentName } : {}),
    // A message to it while it is stopped: the computer starts it and sends it; drawn again once it runs.
    wake: async (text, images) => {
      const answer = await (await api('/api/bot-chat', { method: 'POST', body: JSON.stringify({ botId, text, images }) })).json() as { queued?: true };
      if (answer.queued) alertText(`All ${BOT_CHAT_LIMIT} of the computer’s bots’ chats are busy: your message goes as soon as one is free.`);
      for (let tries = 0; tries < 60 && current === sessionId; tries++) { const next = await read().catch(() => undefined); if (next?.running) { if (`${next.runId}:${next.running}` !== drawn) mount(next); return; } await new Promise((resolve) => setTimeout(resolve, 1000)); }
    } }); };
  // Its replies so far are read on this phone, and each that ends while it is on the screen (docs/bots.md, section 24).
  mount(entry); listen(sessionId); repliesSeen.mark(botId, entry.replies);
  // Its chat starts and stops by itself on the computer (a routine, its idle stop): drawn again for its new run, so a
  // message goes to the run there is now, or starts one. Its thread stays (showSaved).
  shownBot = { botId, name, sessionId, again: () => { void read().then((next) => { if (!next || current !== sessionId) return; if (document.visibilityState === 'visible') repliesSeen.mark(botId, next.replies); if (`${next.runId}:${next.running}` !== drawn) mount(next); }, () => {}); } };
}
/** The bot's chat shown now (showBotChat), which is no channel: what leaves it is `current` changing. */
let shownBot: { botId: string; name: string; sessionId: string; again: () => void } | null = null;
/** The bot whose chat is on the screen, or null once another screen took its place. */
const botShown = () => shownBot && shownBot.sessionId === current ? shownBot : null;
/** Opens the channel an alert was for: now if the phone knows it, otherwise once the next channel list includes it. */
function openChannel(id: string) {
  if (channels.some((item) => item.sessionId === id)) { opening = null; showChannel(id); return; }
  // Reconnecting brings a fresh channel list straight away, even if this page was asleep with a dead connection.
  opening = id; showList();
}
const linked = location.hash.startsWith('#channel=') ? decoded(location.hash.slice(9)) || null : null;
/** A bot's alert opened the app: `#bots`, or `#bots=<bot id>` for one bot. */
const botsLink = location.hash === '#bots' || location.hash.startsWith('#bots=') ? { bot: location.hash.startsWith('#bots=') ? decoded(location.hash.slice(6)) || null : null } : null;
if (!token.get() || location.hash.startsWith(PAIRING_PREFIX)) showPair();
else if (location.hash === '#assistants') { history.replaceState(null, '', '/'); showList(); showAsks(); }
else if (botsLink) { history.replaceState(null, '', '/'); showList(); showTab('more', 'bots', botsLink.bot); }
else { if (linked) history.replaceState(null, '', '/'); showList(); if (linked) openChannel(linked); }
