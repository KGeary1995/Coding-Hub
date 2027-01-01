/**
 * Whether Trace's window counts as seen, which its page cannot know (backgroundThrottling); main.ts tells it. Not on a locked
 * computer. A check's hidden window (`hiddenTest`) counts, as it is the one the check looks at.
 */
export const countsAsShown = (window: { visible: boolean; minimized: boolean; locked: boolean; hiddenTest: boolean }) => !window.locked && (window.hiddenTest || (window.visible && !window.minimized));
