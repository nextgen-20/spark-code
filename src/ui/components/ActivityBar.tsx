import React from 'react';
import { Files, GitBranch, MessageSquare, Search, Settings, Users } from 'lucide-react';

export type SideView = 'explorer' | 'search' | 'git' | 'chats';

type Props = {
  view: SideView;
  panelOpen: boolean;
  onSelectView: (v: SideView) => void;
  directorActive: boolean;
  onToggleDirector: () => void;
  settingsActive: boolean;
  onSettings: () => void;
  changeCount: number;
  hasWorkspace: boolean;
};

export default function ActivityBar({ view, panelOpen, onSelectView, directorActive, onToggleDirector, settingsActive, onSettings, changeCount, hasWorkspace }: Props) {
  const item = (id: SideView, label: string, shortcut: string, icon: React.ReactNode, badge?: number) => (
    <button
      type="button"
      className={`act-btn ${panelOpen && view === id ? 'active' : ''}`}
      onClick={() => onSelectView(id)}
      title={`${label} (${shortcut})`}
      aria-label={label}
      aria-pressed={panelOpen && view === id}
    >
      {icon}
      {!!badge && <span className="act-badge">{badge > 99 ? '99+' : badge}</span>}
    </button>
  );
  return (
    <nav className="activity-bar" aria-label="Primary">
      {item('explorer', 'Explorer', 'Ctrl+Shift+E', <Files size={20} strokeWidth={1.6} />)}
      {item('search', 'Search', 'Ctrl+Shift+F', <Search size={20} strokeWidth={1.6} />)}
      {item('git', 'Source Control', 'Ctrl+Shift+G', <GitBranch size={20} strokeWidth={1.6} />, hasWorkspace ? changeCount : 0)}
      {item('chats', 'Chats', 'Ctrl+Shift+H', <MessageSquare size={20} strokeWidth={1.6} />)}
      <button type="button" className={`act-btn ${directorActive ? 'active' : ''}`} onClick={onToggleDirector} title="Director (multi-agent)" aria-label="Director" aria-pressed={directorActive} disabled={!hasWorkspace}>
        <Users size={20} strokeWidth={1.6} />
      </button>
      <div className="act-spacer" />
      <button type="button" className={`act-btn ${settingsActive ? 'active' : ''}`} onClick={onSettings} title="Settings (Ctrl+,)" aria-label="Settings" aria-pressed={settingsActive}>
        <Settings size={20} strokeWidth={1.6} />
      </button>
    </nav>
  );
}
