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
  const [index, setIndex] = useState(0);
  useEffect(() => { if (open) { setQuery(''); setIndex(0); } }, [open]);
  if (!open) return null;

  const filtered = actions.filter(a => a.label.toLowerCase().includes(query.toLowerCase()));
  const current = Math.min(index, Math.max(filtered.length - 1, 0));
  const run = (a: PaletteAction) => { onClose(); a.run(); };

  return (
    <div className="project-overlay palette-overlay" role="presentation" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="palette-dialog" role="dialog" aria-label="Command palette">
        <div className="palette-head">
          <Command size={14} />
          <input
            autoFocus
            value={query}
            onChange={e => { setQuery(e.target.value); setIndex(0); }}
            placeholder="Type a command…"
            aria-label="Command"
            onKeyDown={e => {
              if (e.key === 'Escape') onClose();
              else if (e.key === 'ArrowDown') { e.preventDefault(); setIndex(Math.min(current + 1, filtered.length - 1)); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setIndex(Math.max(current - 1, 0)); }
              else if (e.key === 'Enter' && filtered[current]) run(filtered[current]);
            }}
          />
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><X size={14} /></button>
        </div>
        <div className="palette-list" role="listbox">
          {filtered.map((action, i) => (
            <button
              type="button"
              key={action.id}
              role="option"
              aria-selected={i === current}
              className={`palette-item ${i === current ? 'active' : ''}`}
              onMouseEnter={() => setIndex(i)}
              onClick={() => run(action)}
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
