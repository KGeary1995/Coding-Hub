import { useEffect, useState } from 'react';
import { engineOffered } from '../../../shared/engine-use';
import type { Session } from '../../../shared/types';
import { accountLabel, useAccountStore } from '../../state/account-store';
import { useAgentLook } from '../../state/agent-store';
import { channelState, chatTurnOf, usageFor } from '../../state/channel-state';
import { renameChannel, useChannelName } from '../../state/channel-names';
import { useChatStore } from '../../state/chat-store';
import { useEngineUse } from '../../state/engine-use';
import { useHubStore } from '../../state/hub-store';
import { waited } from '../../state/needs-you';
import { openChannel, rememberAbout, rowTitle, rowWord, useSidebar } from '../../state/sidebar';
import { channelNumber, hiddenSeats, useWorkspaceStore } from '../../state/workspace-store';
import { useRoom } from '../../runtime/finish-channel';
import { focusSoon } from '../focus-return';
import { ENGINE_ICONS } from '../tile/engine-icons';
import { channelItems } from './row-items';
import { RowRename, useRowMenu } from './RowMenu';

export const ENGINE_NAME = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini', shell: 'Terminal', custom: 'Agent' } as const;
/** A channel's line, and what can be done with it (a right click, or its ⋯): what it is about, then its state, its agent and account, and when. `project`: under Needs you, where the heading says the state, its project instead. */
export function ChannelRow({ session, project, detail, since }: { session: Session; project?: string; detail?: string; since?: string | null }) {
  const usage = useHubStore((state) => usageFor(session, state.usage)); const turn = useChatStore((state) => chatTurnOf(session, useWorkspaceStore.getState().sessions, state.threads));
  const engine = session.config.engine; const look = useAgentLook(session.config.engine === 'custom' ? session.config.agentId : '');
  const table = useWorkspaceStore((state) => hiddenSeats(state.sessions, session.id).length > 0); const agent = table ? 'Round Table' : engine === 'custom' ? look.name : ENGINE_NAME[engine];
  const profileId = session.config.engine === 'shell' ? undefined : session.config.accountProfileId
  // Named only where there is another to tell it from.
  const account = useAccountStore((state) => state.profiles.some((profile) => profile.provider === engine) ? accountLabel(state.labels, profileId)?.name ?? state.profiles.find((profile) => profile.id === profileId)?.name : undefined);
  // What it is about, remembered while it runs so it still says so once stopped: a chat's first message, a terminal's topic.
  const { topic } = useChannelName(session); const first = useChatStore((state) => { const item = state.threads[session.id]?.items.find((entry) => entry.kind === 'user'); return item?.kind === 'user' ? item.text : ''; });
  const about = useSidebar((state) => state.about[session.id]); const marked = useSidebar((state) => state.finished.includes(session.id));
  useEffect(() => { if (topic) rememberAbout(session.id, topic); else if (first && !useSidebar.getState().about[session.id]) rememberAbout(session.id, first); }, [session.id, topic, first]);
  const current = useWorkspaceStore((state) => state.activeView === 'workspace' && state.focusedSessionId === session.id); const number = useWorkspaceStore((state) => channelNumber(state.sessions, session.id));
  const state = channelState(session, usage, turn); const title = rowTitle(session, about, agent); const Icon = ENGINE_ICONS[engine];
  const when = since !== undefined ? since : session.status === 'running' ? usage?.lastReply ?? null : session.endedAt;
  const mark = <Icon className={`tr-state ${engine}`} style={engine === 'custom' ? { color: look.color } : undefined} size={16} aria-hidden="true" />;
  const [naming, setNaming] = useState(false); const offered = engineOffered(useEngineUse(), engine); const room = useRoom();
  const menu = useRowMenu(title, (ask) => channelItems(session, { title, agent, state, marked, offered, room, rename: () => setNaming(true) }, ask));
  if (naming) return <RowRename icon={mark} name={title} onDone={(next, byKey) => { if (next) renameChannel(session.id, next); setNaming(false); if (byKey) focusSoon(() => menu.row.ref.current); }} />;
  return <><div className="tr-side-line" {...menu.line}><button type="button" {...menu.row} className={`tr-side-row ${state === 'waiting' || state === 'done' || state === 'failed' ? 'unread' : ''}`} data-channel={session.id} data-state={marked ? 'finished' : state} aria-current={current ? 'page' : undefined} title={`CH${number} · ${title}${detail ? `\n${detail}` : ''}`} onClick={() => openChannel(session.id)}>
    {mark}
    <span className="tr-side-title">{title}</span>
    <span className="tr-side-meta">{project === undefined ? <span className={`tr-side-word ${marked ? 'finished' : state} ${state === 'working' ? engine : ''}`}>{rowWord(state, marked, Boolean(session.endedAt))}</span> : state === 'failed' && <span className="tr-side-word failed">Failed</span>}
      <span className="tr-side-who">{[project, account ? `${agent}, ${account}` : agent === title ? '' : agent].filter(Boolean).join(' · ')}</span>{when && <span className="tr-side-when">{waited(when).replace('just now', 'now')}</span>}</span>
  </button>{menu.dots}</div>{menu.popup}</>;
}
