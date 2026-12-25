import React, { useState } from 'react';
import { Folder, FolderOpen, Pencil, Plus, Trash2 } from 'lucide-react';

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
  onSelectChat: (id: string) => void;
  onRenameChat: (id: string, title: string) => void;
  onDeleteChat: (id: string) => void;
  onSwitchProject: (id: string) => void;
  onNewProject: () => void;
  onOpenFolder: () => void;
};

export default function Sidebar({
  projects, chats, activeProject, activeChat, chatScope, setChatScope, runningChats,
  github,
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
    <div className="chats-view">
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

      {github.connected && <div className="side-foot">GitHub · {github.login || 'connected'}</div>}
    </div>
  );
}
