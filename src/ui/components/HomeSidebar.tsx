import React, { useMemo, useState } from 'react';
import { MessageSquare, Pencil, Plus, Search, Settings, Trash2, X } from 'lucide-react';
import sparkWordmark from '../../../assets/brand/spark-code-wordmark.png';
import { groupChatsByDate } from './Sidebar';

type ChatLite = { id: string; title: string; updatedAt: string; messages: { content: string }[] };

type Props = {
  chats: ChatLite[];
  activeChat: string;
  runningChats: Record<string, boolean>;
  github: { connected: boolean; login: string };
  onNewSession: () => void;
  onSelectChat: (id: string) => void;
  onRenameChat: (id: string, title: string) => void;
  onDeleteChat: (id: string) => void;
  onOpenSettings: () => void;
  settingsActive: boolean;
  onClose?: () => void;
};

export default function HomeSidebar({ chats, activeChat, runningChats, github, onNewSession, onSelectChat, onRenameChat, onDeleteChat, onOpenSettings, settingsActive, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? chats.filter(c => (c.title || '').toLowerCase().includes(q) || c.messages.some(m => m.content.toLowerCase().includes(q))) : chats;
    return groupChatsByDate(list.slice(0, 60));
  }, [chats, query]);
  const total = visible.reduce((n, g) => n + g.items.length, 0);

  const commit = (id: string) => {
    const t = draft.trim();
    if (t) onRenameChat(id, t.slice(0, 60));
    setEditingId(null);
  };
  const name = github.connected ? (github.login || 'GitHub user') : 'You';
  const initials = (github.connected && github.login ? github.login : 'You').slice(0, 2).toUpperCase();

  return (
    <nav className="hs" aria-label="Sessions">
      <div className="hs-top">
        <div className="hs-brand" title="Spark Code"><img src={sparkWordmark} alt="Spark Code" /></div>
        {onClose && <button type="button" className="hs-icon hs-close" onClick={onClose} aria-label="Close sidebar"><X size={16} /></button>}
      </div>
      <button type="button" className="hs-new" onClick={onNewSession}><Plus size={16} /> New session</button>
      <label className="hs-search">
        <Search size={14} />
        <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search sessions" aria-label="Search sessions" />
        {query && <button type="button" onClick={() => setQuery('')} aria-label="Clear search"><X size={13} /></button>}
      </label>

      <div className="hs-list" role="list">
        {visible.map(g => (
          <div key={g.label} className="hs-group">
            <div className="hs-group-label">{g.label}</div>
            {g.items.map(c => (
              <div key={c.id} role="listitem" className={`hs-row ${c.id === activeChat ? 'active' : ''}`}>
                {editingId === c.id ? (
                  <input className="hs-rename" autoFocus value={draft} onChange={e => setDraft(e.target.value)} onBlur={() => commit(c.id)}
                    onKeyDown={e => { if (e.key === 'Enter') commit(c.id); if (e.key === 'Escape') setEditingId(null); }} aria-label="Rename session" />
                ) : (
                  <button type="button" className="hs-item" onClick={() => onSelectChat(c.id)} onDoubleClick={() => { setEditingId(c.id); setDraft(c.title || 'New chat'); }}>
                    {runningChats[c.id] ? <span className="hs-running" aria-label="Running" /> : <MessageSquare size={14} />}
                    <span className="hs-title">{c.title || 'New chat'}</span>
                  </button>
                )}
                <span className="hs-actions">
                  <button type="button" className="hs-icon" title="Rename" aria-label="Rename session" onClick={() => { setEditingId(c.id); setDraft(c.title || 'New chat'); }}><Pencil size={12} /></button>
                  <button type="button" className="hs-icon" title="Delete" aria-label="Delete session" onClick={() => onDeleteChat(c.id)}><Trash2 size={12} /></button>
                </span>
              </div>
            ))}
          </div>
        ))}
        {total === 0 && <div className="hs-empty">{query ? 'No sessions match your search.' : 'Your sessions appear here once you start one.'}</div>}
      </div>

      <div className="hs-foot">
        <button type="button" className={`hs-settings ${settingsActive ? 'active' : ''}`} onClick={onOpenSettings}><Settings size={15} /> Settings</button>
        <button type="button" className="hs-profile" onClick={onOpenSettings} title="Open settings">
          <span className="hs-avatar" aria-hidden="true">{initials}</span>
          <span className="hs-profile-text"><strong>{name}</strong><small>{github.connected ? 'GitHub connected' : 'Local profile'}</small></span>
        </button>
      </div>
    </nav>
  );
}
