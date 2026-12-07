import { leadAddressed, type TablePresetSeat } from '../../shared/table-seats';
import { isAgentConfig, seatEngineOf, type Session } from '../../shared/types';
import { lookOf, useAgentStore } from './agent-store';
import { useChatStore } from './chat-store';
import { seatsOf, useWorkspaceStore } from './workspace-store';

/*
 * Who a chat's message is for, from the seats at it. Apart from runtime/round-table.ts, which seats agents, so that
 * sendToChannel can ask without loading the runtime (and with it the window's components).
 */

/** A seat as an @name finds it (shared/table-seats.ts): its agent, a custom agent's name, and its own name. */
export const mentionable = (seat: TablePresetSeat) => ({ engine: seat.engine, ...(seat.engine === 'custom' && seat.agent ? { agentName: lookOf(useAgentStore.getState().agents, seat.agent).name, agentId: seat.agent } : {}), ...(seat.name ? { name: seat.name } : {}) });
/** Who sits at a chat now, the lead first: its table's seats (the open table's, as the host names them, or as saved), or the chat's own agent alone. */
export function presentSeats(lead: Session) {
  const open = useChatStore.getState().threads[lead.id]?.table?.seats; if (open?.length) return open.map(({ engine, agentName, agentId, name }) => ({ engine, ...(agentName ? { agentName } : {}), ...(agentId ? { agentId } : {}), ...(name ? { name } : {}) }));
  if (lead.roundTable) return seatsOf(useWorkspaceStore.getState().sessions, lead.id).flatMap(({ seat, session }) => session && isAgentConfig(session.config) ? [mentionable({ engine: seatEngineOf(session.config), model: '', ...(session.config.engine === 'custom' ? { agent: session.config.agentId } : {}), ...(seat.name ? { name: seat.name } : {}) })] : []);
  return isAgentConfig(lead.config) ? [mentionable({ engine: seatEngineOf(lead.config), model: lead.config.model, ...(lead.config.engine === 'custom' ? { agent: lead.config.agentId } : {}) })] : [];
}
/**
 * Whether the person's message goes to this chat's own agent, which then answers it (and shows as working until it has).
 * At a discussion table an @name message goes only to the seats named (from 1.59.1), so "@Codex …" leaves the lead
 * idle, as does one to agents being seated for it (`seating`, which join after the seats there now). A hierarchy's lead
 * is made busy by its chain, not by the message.
 */
export function leadAnswers(leadId: string, text: string, seating: readonly TablePresetSeat[] = []): boolean {
  const lead = useWorkspaceStore.getState().sessions.find((session) => session.id === leadId); if (!lead) return true;
  const open = useChatStore.getState().threads[leadId]?.table; if (open?.kind === 'hierarchy') return false;
  if (!open && !seating.length) return true;
  return leadAddressed(text, [...presentSeats(lead), ...seating.map(mentionable)]);
}
