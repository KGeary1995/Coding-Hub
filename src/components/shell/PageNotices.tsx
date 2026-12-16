import { useEffect } from 'react';
import { Undo2, X } from 'lucide-react';
import { dismissNotice, latestUndo, undoKey, undoNotice, usePageNotices, type PageNotice } from '../../state/page-notice';

/** Ctrl+Z, or Cmd+Z on a Mac: said on the button, and read out with it. */
const MAC = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform ?? '');
export const UNDO_KEYS = MAC ? 'Meta+Z' : 'Control+Z'; export const UNDO_HINT = MAC ? '⌘Z' : 'Ctrl+Z';

/**
 * One notice with Undo (state/page-notice.ts), drawn as the channels' notices are (`.tr-toast`): what was done, Undo while
 * it can be taken back, and a way to close it. The column it stands in is a polite live region, so it is read out once as it comes.
 */
export function PageNoticeCard({ notice, onUndo, onDismiss }: { notice: PageNotice; onUndo(): void; onDismiss(): void }) {
  return <article className="tr-toast tr-notice" data-notice={notice.id}>
    <p>{notice.text}</p>
    <footer>
      {notice.undo && <button type="button" className="tr-toast-action button small secondary" aria-keyshortcuts={UNDO_KEYS} title={`Undo (${UNDO_HINT})`} aria-disabled={notice.busy || undefined} onClick={onUndo}><Undo2 aria-hidden="true" />Undo<kbd aria-hidden="true">{UNDO_HINT}</kbd></button>}
      <button type="button" className="tr-toast-close icon-button small" aria-label="Close this notice" onClick={onDismiss}><X aria-hidden="true" /></button>
    </footer>
  </article>;
}
/** Every notice now showing, newest last, with the keyboard's Undo for the newest. */
export function PageNotices() {
  const items = usePageNotices((state) => state.items); const undoable = Boolean(latestUndo(items));
  useEffect(() => {
    if (!undoable) return;
    const key = (event: KeyboardEvent) => { if (!undoKey(event, event.target as HTMLElement | null, Boolean(document.querySelector('dialog[open], [role="dialog"], [role="menu"]')))) return; const notice = latestUndo(usePageNotices.getState().items); if (!notice) return; event.preventDefault(); void undoNotice(notice.id); };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, [undoable]);
  return <>{items.map((notice) => <PageNoticeCard key={notice.id} notice={notice} onUndo={() => void undoNotice(notice.id)} onDismiss={() => dismissNotice(notice.id)} />)}</>;
}
