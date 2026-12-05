import React, { useState } from 'react';
import { Folder, FolderOpen, PanelLeft, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import sparkMark from '../../../assets/brand/spark-mark-64.png';

export type SidebarChat = {
  id: string;
  projectId?: string | null;
  title: string;
  updatedAt: string;
};

export type SidebarProject = {
  id: string;
  name: string;
  path: string;
};

export function groupChatsByDate<T extends { updatedAt: string }>(chats: T[], now = new Date()): { label: 'Today' | 'Yesterday' | 'Earlier'; items: T[] }[] {
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  const groups: Record<'Today' | 'Yesterday' | 'Earlier', T[]> = { Today: [], Yesterday: [], Earlier: [] };
  for (const chat of chats) {
    const ts = Date.parse(chat.updatedAt) || 0;
    if (ts >= startOfToday) groups.Today.push(chat);
    else if (ts >= startOfYesterday) groups.Yesterday.push(chat);
    else groups.Earlier.push(chat);
  }
  return (['Today', 'Yesterday', 'Earlier'] as const)
    .filter(label => groups[label].length > 0)
    .map(label => ({ label, items: groups[label] }));
}

type Props = {
  projects: SidebarProject[];
  chats: SidebarChat[];
  activeProject: string;
  activeChat: string;
  chatScope: 'all' | 'project';
  setChatScope: (scope: 'all' | 'project') => void;
  runningChats: Record<string, boolean>;
  project?: SidebarProject;
  github: { connected: boolean; login: string };
  searchOpen: boolean;
  setSearchOpen: (open: boolean) => void;
  search: string;
  setSearch: (val: string) => void;
  searchHits: string[];
  onSearchSubmit: () => void;
  onSelectSearchHit: (path: string) => void;
  onCollapse: () => void;
  onGoHome: () => void;
  onNewChat: () => void;
  onSelectChat: (id: string) => void;
  onRenameChat: (id: string, title: string) => void;
  onDeleteChat: (id: string) => void;
  onSwitchProject: (id: string) => void;
  onNewProject: () => void;
  onOpenFolder: () => void;
};

export default function Sidebar({
  projects, chats, activeProject, activeChat, chatScope, setChatScope, runningChats,
  project, github, searchOpen, setSearchOpen, search, setSearch, searchHits,
  onSearchSubmit, onSelectSearchHit, onCollapse, onGoHome, onNewChat,
  onSelectChat, onRenameChat, onDeleteChat, onSwitchProject, onNewProject, onOpenFolder,
}: Props) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');

  const filteredChats = chatScope === 'project' && activeProject ? chats.filter(c => c.projectId === activeProject) : chats;
  const grouped = groupChatsByDate(filteredChats.slice(0, 30));

  const commitRename = (id: string) => {
    const trimmed = draftTitle.trim();
    if (trimmed) onRenameChat(id, trimmed.slice(0, 60));
    setEditingId(null);
  };

  return (
    <aside className="sidebar">
      <div className="side-head">
        <button type="button" className="brand-name" onClick={onGoHome}>
          <img className="logo-mini" src={sparkMark} alt="Spark Code" />
          <span>Spark Code</span>
        </button>
        <div className="side-head-actions">
          <button type="button" className="icon-btn" title="Search workspace files" onClick={() => setSearchOpen(!searchOpen)}><Search size={15} /></button>
          <button type="button" className="icon-btn" title="Collapse sidebar" onClick={onCollapse}><PanelLeft size={15} /></button>
        </div>
      </div>

      <button type="button" className="new-chat" onClick={onNewChat}>
        <Plus size={16} /> New chat <span className="shortcut">⌘ K</span>
      </button>

      {searchOpen && (
        <div className="searchbox">
          <Search size={14} />
          <input
            value={search}
            placeholder={project ? `Search ${project.name}` : 'Attach a workspace to search files'}
            onChange={e => setSearch(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') onSearchSubmit(); }}
          />
          <button type="button" onClick={() => setSearchOpen(false)}><X size={13} /></button>
          {searchHits.length > 0 && (
            <div className="search-results">
              {searchHits.slice(0, 12).map((h, i) => (
                <button type="button" key={i} onClick={() => { onSelectSearchHit(h.split(':')[0]); setSearchOpen(false); }}>{h}</button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="side-section">
        <div className="section-label">
          <span>Recents</span>
          {activeProject && (
            <div className="chat-scope-tabs">
              <button type="button" className={chatScope === 'all' ? 'active' : ''} onClick={() => setChatScope('all')}>All</button>
              <button type="button" className={chatScope === 'project' ? 'active' : ''} onClick={() => setChatScope('project')}>Project</button>
            </div>
          )}
        </div>
        {grouped.map(group => (
          <div key={group.label} className="chat-date-group">
            <div className="chat-date-label">{group.label}</div>
            {group.items.map(c => {
              const cProj = c.projectId ? projects.find(p => p.id === c.projectId) : null;
              return (
                <div className={`recent-row ${c.id === activeChat ? 'active' : ''}`} key={c.id}>
                  {editingId === c.id ? (
                    <input
                      className="recent-rename-input"
                      autoFocus
                      value={draftTitle}
                      onChange={e => setDraftTitle(e.target.value)}
                      onBlur={() => commitRename(c.id)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') commitRename(c.id);
                        if (e.key === 'Escape') setEditingId(null);
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      className={`recent ${c.id === activeChat ? 'active' : ''}`}
                      onClick={() => onSelectChat(c.id)}
                      onDoubleClick={() => { setEditingId(c.id); setDraftTitle(c.title || 'New chat'); }}
                    >
                      <span className={`recent-dot ${runningChats[c.id] ? 'running' : ''}`} />
                      <span className="recent-title">{c.title || 'New chat'}</span>
                      {cProj && <span className="recent-proj">{cProj.name}</span>}
                    </button>
                  )}
                  <button
                    type="button"
                    className="recent-del"
                    title="Rename chat"
                    onClick={() => { setEditingId(c.id); setDraftTitle(c.title || 'New chat'); }}
                  >
                    <Pencil size={11} />
                  </button>
                  <button type="button" className="recent-del" title="Delete chat" onClick={() => onDeleteChat(c.id)}>
                    <Trash2 size={12} />
                  </button>
                </div>
              );
            })}
          </div>
        ))}
        {!filteredChats.length && <div className="muted-small">Your conversations appear here</div>}
      </div>

      <div className="side-section projects-section">
        <div className="section-label">Projects <button type="button" title="Create project" onClick={onNewProject}><Plus size={15} /></button></div>
        {projects.map(p => (
          <button type="button" className={`project-row ${p.id === activeProject ? 'active' : ''}`} key={p.id} onClick={() => onSwitchProject(p.id)}>
            <Folder size={15} /><span>{p.name}</span>
          </button>
        ))}
        <button type="button" className="add-project" onClick={onNewProject}><Plus size={14} /> New project</button>
        <button type="button" className="add-project" onClick={onOpenFolder}><FolderOpen size={14} /> Open folder</button>
      </div>

      <div className="sidebar-bottom">
        <div className="sidebar-status">
          <span className={`status-dot ${project ? 'ws' : 'chat'}`} />
          <span>{project ? project.name : 'Chat mode · no workspace'}</span>
          {github.connected && <span className="gh-tag">GH · {github.login || 'connected'}</span>}
        </div>
      </div>
    </aside>
  );
}
