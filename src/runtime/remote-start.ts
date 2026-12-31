import { withModel } from '../../shared/model-name';
import type { RemoteStart } from '../../shared/remote';
import { useAgentStore } from '../state/agent-store';
import { refreshWorktrees } from '../state/projects';
import { titleOf } from '../state/sidebar';
import { arrangeTiles, useWorkspaceStore } from '../state/workspace-store';
import { roomNote } from './finish-channel';
import { DEFAULT_CHOICE, newChannelSession } from './new-channel';
import { sendToChannel } from './send-to-channel';
import { sendWhenReady } from './start-order';
import { removeChannel, startSession } from './use-native-host';

const sessionOf = (id: string) => useWorkspaceStore.getState().sessions.find((item) => item.id === id);
/** Starts under way, and channels that opened but did not get their request: what the same request sent again needs to know. */
const going = new Map<string, Promise<string | undefined>>(); const unsent = new Set<string>();
/** The same request again (its answer was lost on the way to the phone) starts nothing twice: it waits for the first, or only sends what did not arrive. */
export function remoteStart(start: RemoteStart): Promise<string | undefined> {
  const now = going.get(start.sessionId) ?? begin(start).finally(() => going.delete(start.sessionId)); going.set(start.sessionId, now); return now;
}
/** Gives an open chat its request; why not, when it did not take it. */
async function deliver(id: string, text: string): Promise<string | undefined> {
  const session = sessionOf(id); if (session && await sendToChannel(session, text)) { unsent.delete(id); return undefined; }
  unsent.add(id); return `${titleOf(text)} is open, but your request did not reach it. Press Start again to send it there.`;
}
/**
 * Work started from a phone in one step (POST /api/channel-start): a channel for the agent in the project, as one started
 * here is (named after the request, Allow edits, the account a new channel takes, the model and effort chosen), started and given the request. A chat
 * gets it at once; a terminal once its agent is ready, or as its arguments when the definition takes it so. One that
 * cannot start is taken away again, so the phone keeps the request and nothing is left behind. Why it could not, or undefined.
 */
async function begin(start: RemoteStart): Promise<string | undefined> {
  if (!useWorkspaceStore.getState().persistenceReady) return 'Trace was still opening its workspace.';
  if (sessionOf(start.sessionId)) return unsent.has(start.sessionId) ? deliver(start.sessionId, start.text) : undefined;
  // A copy the host just made for the phone is known first, so the channel is listed under the project it came from.
  if (start.directory) await refreshWorktrees().catch(() => {});
  const full = roomNote(); if (full) return full;
  const agent = start.engine === 'custom' ? useAgentStore.getState().agents.find((item) => item.id === start.agent) : undefined;
  if (start.engine === 'custom' && !agent) return 'That agent is not turned on on this computer.';
  const state = useWorkspaceStore.getState(); const directory = start.directory ?? state.rootDirectory; if (!directory) return 'No project is open on this computer.';
  const session = newChannelSession({ ...DEFAULT_CHOICE, engine: start.engine, ...(start.agent ? { agentId: start.agent } : {}) }, start.text, directory, state.rootDirectory, agent?.look.name);
  session.id = start.sessionId; const chat = start.engine !== 'custom' || Boolean(agent?.look.chat);
  if (!chat && session.config.engine === 'custom') { const { chat: _chat, ...config } = session.config; session.config = config; }
  // No level of its own, as a new channel has none: that is Allow edits, and a CLI too old for the permission flags still starts.
  if (session.config.engine !== 'shell') { const { permissions: _level, ...config } = session.config; session.config = config as typeof session.config; }
  if (start.model || start.effort) session.config = withModel(session.config, { ...(start.model ? { model: start.model } : {}), ...(start.effort ? { effort: start.effort } : {}) });
  // In the layout the desktop already uses: the person is elsewhere.
  const sessions = [...state.sessions, session]; useWorkspaceStore.setState({ sessions, tiles: arrangeTiles(sessions, state.layoutMode) });
  const prompted = await startSession(session.id, !chat && agent?.definition?.firstRequest ? { firstRequest: start.text } : {});
  const started = sessionOf(session.id);
  if (started?.status !== 'running') { const why = started?.error ?? 'The agent could not be started.'; removeChannel(session.id); return why; }
  if (prompted) return undefined;
  if (!chat) { void sendWhenReady(session.id, start.text).catch(() => {}); return undefined; }
  return deliver(session.id, start.text);
}
