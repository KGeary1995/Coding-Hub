import { askWords, type ConnectorAsk, type RemoteAssistants } from '../shared/connector';
import { api } from './api';

/** The computer's answer to a request of an assistant's, or Pause for all of them (the phone needs Can start and stop agents). */
export const answerAsk = async (id: string, allow: boolean) => { await api('/api/assistants', { method: 'POST', body: JSON.stringify({ action: 'decide', id, allow }) }); };
export const pauseAssistants = async () => { await api('/api/assistants', { method: 'POST', body: JSON.stringify({ action: 'pause' }) }); };
/** The line under a request's title: which agent, where, what it is doing, and how much it may do without asking. */
export function askFacts(ask: ConnectorAsk): string { return [ask.agent, ask.account && `${ask.account} account`, ask.project, ask.state, ask.full ? 'Full access: it acts without asking you' : ask.level].filter(Boolean).join(' · '); }
/** Who can reach Trace, for the line under the channels; null when nobody is connected. */
export function assistantsLine(assistants: RemoteAssistants | null): string | null { return assistants?.names.length ? `${assistants.names.join(' and ')} ${assistants.on ? 'can reach Trace' : 'paused: turn it on again on the computer'}` : null; }
export { askWords };
