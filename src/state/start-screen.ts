import { create } from 'zustand';

/**
 * Whether the start screen (no project yet) is shown: the Getting started guide then stands in its layout rather than
 * over it, and the status bar leaves out the channels and plan limits that no tile shows yet.
 */
export const useStartScreen = create<{ shown: boolean }>(() => ({ shown: false }));
