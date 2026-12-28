import { create } from 'zustand';
import type { PhoneUnreachable } from '../../shared/phone-reach';

/** Why paired devices cannot reach this computer, as the host last said, and which reason the person closed the notice for. */
export const usePhoneReach = create<{ problem: PhoneUnreachable | null; dismissed: PhoneUnreachable['kind'] | null }>(() => ({ problem: null, dismissed: null }));
/** Reached again, a closed notice is forgotten, so the next time is told. */
export const phoneReachSaid = (problem: PhoneUnreachable | null) => usePhoneReach.setState(problem ? { problem } : { problem, dismissed: null });
export const dismissPhoneReach = () => usePhoneReach.setState((state) => ({ dismissed: state.problem?.kind ?? null }));
