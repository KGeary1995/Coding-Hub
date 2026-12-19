/** Compact token counts for status cells: 812, 48.2k, 1.3M. Apart from StatusBar so the phone's chat can use it without the workspace. */
const COMPACT = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
export const compact = (value: number) => COMPACT.format(value).toLowerCase();
