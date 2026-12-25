/**
 * Whether a channel's tile shows its start panel, which holds its Start: a channel that has not started, unless its
 * settings or its saved conversation are open over it. Then the header has the Start instead, so an idle tile always has
 * one, never two (1.72).
 */
export const showsWelcome = (session: { status: string; runId?: string | null }, controlsOpen: boolean, conversation: boolean, writes = false) => !writes && session.status === 'idle' && !session.runId && !controlsOpen && !conversation;
