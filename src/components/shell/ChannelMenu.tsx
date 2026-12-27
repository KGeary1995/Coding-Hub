import { useEffect, type CSSProperties, type ReactNode } from 'react';
import { Folder, Plus } from 'lucide-react';
import { MAX_CHANNELS } from '../../../shared/schemas';
import type { LinkedComputer } from '../../../shared/remote';
import { BUILT_IN_ENGINES } from '../../../shared/engine-use';
import { addLinkedChannel, refreshLinkedAgents, refreshLinkedProjects, useLinkedStore } from '../../state/linked-store';
import { ENGINE_ICONS } from '../tile/engine-icons';
import { MenuButton, type MenuChoice, type MenuItem } from './MenuButton';

/** What the menu adds, each with its avatar: an engine's is the one its tile shows. */
const CHANNEL_KINDS = {
  shell: { label: 'Terminal', icon: ENGINE_ICONS.shell, tone: 'shell' }, claude: { label: 'Claude Code', icon: ENGINE_ICONS.claude, tone: 'claude' }, codex: { label: 'Codex', icon: ENGINE_ICONS.codex, tone: 'codex' }, gemini: { label: 'Gemini', icon: ENGINE_ICONS.gemini, tone: 'gemini' },
  claudeChat: { label: 'Claude Code chat', icon: ENGINE_ICONS.claude, tone: 'claude' }, codexChat: { label: 'Codex chat', icon: ENGINE_ICONS.codex, tone: 'codex' }, geminiChat: { label: 'Gemini chat', icon: ENGINE_ICONS.gemini, tone: 'gemini' },
} as const;
const channelItem = (kind: keyof typeof CHANNEL_KINDS, onSelect: () => void): MenuItem => { const { label, icon: Icon, tone } = CHANNEL_KINDS[kind]; return { label, icon: <span className={`ui-avatar small ${tone}`} aria-hidden="true"><Icon /></span>, onSelect }; };
/** One row for a kind that comes in two ways: each choice keeps the full name the menu used to list it by. `detail`: a line under the row's name. */
const channelRow = (item: MenuItem, choices: MenuChoice[], detail?: string): MenuItem => ({ ...item, onSelect: choices[0].onSelect, choices, ...(detail ? { detail } : {}) });
/**
 * An agent's two ways, in plain words ("CLI" and "Chat" until 1.72), the technical term in each one's tooltip. Each one's
 * name holds the word it shows ("Claude Code terminal", "Claude Code chat"), so a person who says what they see, with
 * speech input, gets it (WCAG 2.5.3; until the 1.72 audit the terminal was named "Claude Code").
 */
export const agentChoices = (name: string, chatName: string, terminal: () => void, chat: () => void): MenuChoice[] => [
  { label: 'Terminal', name: `${name} terminal`, title: `${name} in its own terminal (the CLI), as you would run it yourself`, onSelect: terminal },
  { label: 'Chat', name: chatName, title: `${name} as a conversation in Trace's chat view (the same CLI underneath)`, onSelect: chat }];
/** Each agent's line under its name (audit 1.72: only Terminal and Round Table said what they were). */
const AGENT_DETAIL: Record<(typeof BUILT_IN_ENGINES)[number], string> = { claude: 'Anthropic’s coding agent', codex: 'OpenAI’s coding agent', gemini: 'Google’s coding agent' };

/** On a linked computer's page: the folder its new channels work in, and + Channel, which adds one there. */
export function LinkedChannelMenu({ computer }: { computer: LinkedComputer }): ReactNode {
  // Its own agents (1.40 there and later) and its projects, read when the page opens or it connects again.
  const agents = useLinkedStore((state) => state.agents[computer.id]) ?? []; const projects = useLinkedStore((state) => state.projects[computer.id]) ?? []; const folder = useLinkedStore((state) => state.folder[computer.id]);
  useEffect(() => { if (computer.connected) { void refreshLinkedAgents(computer.id); void refreshLinkedProjects(computer.id); } }, [computer.id, computer.connected]);
  const chosen = projects.find((project) => project.directory === folder) ?? projects.find((project) => project.open);
  const items: MenuItem[] = [channelItem('shell', () => void addLinkedChannel(computer.id, 'shell')),
    // Each agent as a terminal or a chat there, as on this computer; its chat is drawn on this page.
    ...BUILT_IN_ENGINES.map((engine) => channelRow(channelItem(engine, () => void addLinkedChannel(computer.id, engine)), agentChoices(CHANNEL_KINDS[engine].label, CHANNEL_KINDS[`${engine}Chat`].label, () => void addLinkedChannel(computer.id, engine), () => void addLinkedChannel(computer.id, engine, undefined, true)), AGENT_DETAIL[engine])),
    // An agent that is a chat only (Strata) is added as one: this page draws a custom agent's chat (1.86).
    ...agents.map((agent): MenuItem => ({ label: agent.chatOnly ? `${agent.name} chat` : agent.name, icon: <span className="ui-avatar small custom" style={{ '--tone': agent.color } as CSSProperties} aria-hidden="true">{agent.initials}</span>, onSelect: () => void addLinkedChannel(computer.id, 'custom', agent.id, agent.chatOnly) }))];
  return <>
    {projects.length > 0 && <MenuButton className="tr-project" buttonClassName="quiet-button" ariaLabel={`Folder for new channels on ${computer.name}${chosen ? `: ${chosen.name}` : ''}`} title={chosen?.directory} disabled={!computer.connected}
      label={<><Folder className="tr-project-icon" size={16} aria-hidden="true" /><span className="tr-project-name">{chosen?.name ?? 'Folder'}</span></>}
      items={projects.map((project): MenuItem => ({ label: project.name, detail: `${project.directory}${project.open ? ' · open project' : ''}`, role: 'menuitemradio', checked: project.directory === chosen?.directory, onSelect: () => useLinkedStore.setState((state) => ({ folder: { ...state.folder, [computer.id]: project.directory } })) }))} />}
    <MenuButton className="tr-linked-channel" buttonClassName="button primary" ariaLabel={`New channel on ${computer.name}`} disabled={!computer.connected || computer.channels.filter((channel) => !channel.finished).length >= MAX_CHANNELS} label={<><Plus size={16} aria-hidden="true" /><span>Channel</span></>} items={items} />
  </>;
}
