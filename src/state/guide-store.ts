import { create } from 'zustand';

/**
 * What the getting started guide (components/GettingStarted.tsx) sees happen while Trace is open: an agent finished a turn
 * (it was asked something), the phone page was opened. `open`: the person's own fold. `autoFolded`: the guide beside the
 * channels folded itself (foldsNow), which the start screen's guide does not follow; an unfold clears it. `last`: what the
 * guide beside the channels last saw, kept here so a remount is not a change that folds it again (audit-all A5).
 */
export const useGuideStore = create<{ turned: boolean; phoneSeen: boolean; open: boolean; autoFolded: boolean; last: { waiting: boolean; cramped: boolean } | null }>(() => ({ turned: false, phoneSeen: false, open: true, autoFolded: false, last: null }));
/** The person unfolds the guide: remembered, so nothing folds it again until a channel next comes to need them or the window next becomes too small. */
export const unfoldGuide = () => useGuideStore.setState({ open: true, autoFolded: false });
export const guideTurnEnded = () => { if (!useGuideStore.getState().turned) useGuideStore.setState({ turned: true }); };
