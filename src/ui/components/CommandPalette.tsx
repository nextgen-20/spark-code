import React, { useEffect, useState } from 'react';
import { Command, X } from 'lucide-react';

export type PaletteAction = {
  id: string;
  label: string;
  hint?: string;
  run: () => void;
};

export default function CommandPalette({ open, actions, onClose }: { open: boolean; actions: PaletteAction[]; onClose: () => void }) {
  const [query, setQuery] = useState('');
  useEffect(() => { if (open) setQuery(''); }, [open]);
  if (!open) return null;

  const filtered = actions.filter(a => a.label.toLowerCase().includes(query.toLowerCase()));

  return (
    <div className="project-overlay" role="presentation" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="palette-dialog" role="dialog" aria-label="Command palette">
        <div className="palette-head">
          <Command size={14} />
          <input
            autoFocus
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Type a command…"
            onKeyDown={e => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'Enter' && filtered[0]) { filtered[0].run(); onClose(); }
            }}
          />
          <button type="button" className="icon-btn" onClick={onClose}><X size={14} /></button>
        </div>
        <div className="palette-list">
          {filtered.map(action => (
            <button
              type="button"
              key={action.id}
              className="palette-item"
              onClick={() => { action.run(); onClose(); }}
            >
              <span>{action.label}</span>
              {action.hint && <kbd>{action.hint}</kbd>}
            </button>
          ))}
          {!filtered.length && <div className="muted-small">No matching commands</div>}
        </div>
      </div>
    </div>
  );
}
