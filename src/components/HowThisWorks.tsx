import type { ReactNode } from 'react';

/**
 * A card's longer explanation, folded under "How this works". Its own file since 1.33.2: OtherComputers imported it from
 * HubPanels, which imports OtherComputers, a circular import.
 */
export function HowThisWorks({ children, summary = 'How this works', className }: { children: ReactNode; summary?: string; className?: string }) { return <details className={className ? `ui-how ${className}` : 'ui-how'}><summary>{summary}</summary><div>{children}</div></details>; }
/**
 * The technical layer of a setting (addresses, headers, commands, a CLI's path, a template's raw settings), folded so the
 * everyday words come first (PRODUCT.md, principle 3). The one fold for it everywhere (bots, accounts, templates).
 */
export function ForDevelopers({ children, className }: { children: ReactNode; className?: string }) { return <HowThisWorks summary="For developers" className={className}>{children}</HowThisWorks>; }
