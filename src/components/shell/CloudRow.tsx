import { useState } from 'react';
import { CircleX, Cloud, ExternalLink, Maximize2, PencilLine, RefreshCw } from 'lucide-react';
import { STATE_WORDS } from '../../../shared/channel-state';
import { CLOUD_SITE, type CloudSession } from '../../../shared/cloud-sessions';
import { checkCloud, openCloudSite, removeCloud, renameCloud } from '../../runtime/cloud-sessions';
import { cloudAgent, cloudWhen, cloudWord } from '../../state/cloud-store';
import { waited } from '../../state/needs-you';
import { openCloud, useSidebar } from '../../state/sidebar';
import { useWorkspaceStore } from '../../state/workspace-store';
import { focusSoon } from '../focus-return';
import { ENGINE_ICONS } from '../tile/engine-icons';
import type { MenuItem } from './MenuButton';
import { RowRename, useRowMenu, type RowAsk } from './RowMenu';

const icon = (Icon: typeof Cloud) => <Icon size={16} aria-hidden="true" />;
/** What can be done with a session in the cloud from its line. Nothing here ends it: Trace only stops listing it. */
export function cloudItems(session: CloudSession, rename: () => void, ask: (step: RowAsk) => void): MenuItem[] {
  const { id, engine, title } = session; const site = CLOUD_SITE[engine];
  return [
    { label: 'Open', icon: icon(Maximize2), onSelect: () => openCloud(id) },
    { label: 'Rename', icon: icon(PencilLine), detail: 'In Trace only', onSelect: rename },
    { label: 'Check now', icon: icon(RefreshCw), onSelect: () => void checkCloud(id) },
    { label: `Open on ${site}`, icon: icon(ExternalLink), onSelect: () => void openCloudSite(id) },
    { label: 'Remove from Trace', icon: icon(CircleX), detail: `It stays on ${site}`, onSelect: () => ask({ question: `Remove “${title}” from Trace? It is not stopped, and stays on ${site}.`, action: 'Remove', run: () => void removeCloud(id) }) },
  ];
}
/** A session in the cloud under its project: a channel's line with a cloud at its end. Its state is as it was last read. */
export function CloudRow({ session }: { session: CloudSession }) {
  const { id, engine, title } = session; const Icon = ENGINE_ICONS[engine]; const [naming, setNaming] = useState(false);
  const page = useWorkspaceStore((state) => state.activeView === 'workspace' && !state.focusedSessionId); const shown = useSidebar((state) => state.cloud === id); const current = page && shown;
  const menu = useRowMenu(title, (ask) => cloudItems(session, () => setNaming(true), ask)); const mark = <Icon className={`tr-state ${engine}`} size={16} aria-hidden="true" />;
  const word = cloudWord(session); const said = word ? STATE_WORDS[word] : ''; const ago = waited(cloudWhen(session)).replace('just now', 'now');
  if (naming) return <RowRename icon={mark} name={title} onDone={(next, byKey) => { if (next) void renameCloud(id, next); setNaming(false); if (byKey) focusSoon(() => menu.row.ref.current); }} />;
  return <><div className="tr-side-line" {...menu.line}><button type="button" {...menu.row} className={`tr-side-row one ${word === 'done' || word === 'failed' ? 'unread' : ''}`} data-cloud={id} aria-current={current ? 'page' : undefined} title={[title, [`${cloudAgent[engine]} in the cloud`, said, ago].filter(Boolean).join(' · ')].join('\n')} onClick={() => openCloud(id)}>
    {mark}<span className="tr-side-title">{title}</span>
    <span className="tr-side-end"><Cloud className="tr-side-cloud" size={14} aria-hidden="true" />{word ? <span className={`tr-side-word ${word} ${word === 'working' ? engine : ''}`}>{said}</span> : <span className="tr-side-when">{ago}</span>}<span className="tr-sr-only">{cloudAgent[engine]} in the cloud</span></span></button>{menu.dots}</div>{menu.popup}</>;
}
