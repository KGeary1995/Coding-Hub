import type { ReactNode } from 'react';

/**
 * A card's longer explanation, folded under "How this works". Its own file since 1.33.2: OtherComputers imported it from
 * HubPanels, which imports OtherComputers, a circular import.
 */
export function HowThisWorks({ children, summary = 'How this works' }: { children: ReactNode; summary?: string }) { return <details className="ui-how"><summary>{summary}</summary><div>{children}</div></details>; }
/** The technical layer of a setting (addresses, headers, commands), folded so the everyday words come first (PRODUCT.md, principle 3). */
export function ForDevelopers({ children }: { children: ReactNode }) { return <HowThisWorks summary="For developers">{children}</HowThisWorks>; }
