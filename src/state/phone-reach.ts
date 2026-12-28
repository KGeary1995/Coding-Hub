import { create } from 'zustand';
import type { PhoneUnreachable } from '../../shared/phone-reach';

/** Why paired devices cannot reach this computer, as the host last said, and which reason the person closed the notice for. */
export const usePhoneReach = create<{ problem: PhoneUnreachable | null; dismissed: PhoneUnreachable['kind'] | null }>(() => ({ problem: null, dismissed: null }));
/** Reached again, or out of reach for another reason, a closed notice is forgotten: the same reason later is told again. */
export const phoneReachSaid = (problem: PhoneUnreachable | null) => usePhoneReach.setState((state) => ({ problem, dismissed: problem && problem.kind === state.problem?.kind ? state.dismissed : null }));
export const dismissPhoneReach = () => usePhoneReach.setState((state) => ({ dismissed: state.problem?.kind ?? null }));
