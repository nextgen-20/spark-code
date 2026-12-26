import React from 'react';
import { ChevronDown, Command, FolderOpen, Moon, PanelBottom, PanelLeft, PanelRight, Sun, X } from 'lucide-react';
import sparkMark from '../../../assets/brand/spark-mark-64.png';

type Props = {
  project?: { name: string; path: string };
  chatTitle?: string;
  workspaceMenuOpen: boolean;
  setWorkspaceMenuOpen: (v: boolean) => void;
  onOpenFolder: () => void;
  onNewProject: () => void;
  onDetach: () => void;
  onPalette: () => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  sideOpen: boolean;
  onToggleSide: () => void;
  terminalOpen: boolean;
  onToggleTerminal: () => void;
  aiOpen: boolean;
  onToggleAi: () => void;
  hasWorkspace: boolean;
};

export default function TitleBar(p: Props) {
  return (
    <header className="titlebar">
      <div className="tb-left">
        <div className="tb-brand"><img src={sparkMark} alt="" /><span>Spark Code</span></div>
        <div className="tb-ws">
          <button type="button" className="tb-chip" aria-haspopup="menu" aria-expanded={p.workspaceMenuOpen} onClick={() => p.setWorkspaceMenuOpen(!p.workspaceMenuOpen)} title={p.project?.path || 'No folder open'}>
            <FolderOpen size={13} />
            <span className="tb-chip-text">{p.project ? p.project.name : 'No folder open'}</span>
            <ChevronDown size={12} />
          </button>
          {p.workspaceMenuOpen && (
            <div className="menu" role="menu" onMouseLeave={() => p.setWorkspaceMenuOpen(false)}>
              <button type="button" role="menuitem" onClick={() => { p.setWorkspaceMenuOpen(false); p.onOpenFolder(); }}><FolderOpen size={13} /> {p.project ? 'Open a different folder…' : 'Open folder…'}</button>
              <button type="button" role="menuitem" onClick={() => { p.setWorkspaceMenuOpen(false); p.onNewProject(); }}>New project…</button>
              {p.project && <button type="button" role="menuitem" onClick={() => { p.setWorkspaceMenuOpen(false); p.onDetach(); }}><X size={13} /> Close folder</button>}
            </div>
          )}
        </div>
      </div>

      <button type="button" className="tb-search" onClick={p.onPalette} aria-label="Open command palette">
        <Command size={13} />
        <span>Search commands</span>
        <kbd>Ctrl K</kbd>
      </button>

      <div className="tb-right">
        <button type="button" className={`icon-btn ${p.sideOpen ? 'on' : ''}`} onClick={p.onToggleSide} title="Toggle side bar (Ctrl+B)" aria-label="Toggle side bar" aria-pressed={p.sideOpen}><PanelLeft size={15} /></button>
        <button type="button" className={`icon-btn ${p.terminalOpen ? 'on' : ''}`} onClick={p.onToggleTerminal} title="Toggle terminal (Ctrl+`)" aria-label="Toggle terminal" aria-pressed={p.terminalOpen} disabled={!p.hasWorkspace}><PanelBottom size={15} /></button>
        <button type="button" className={`icon-btn ${p.aiOpen ? 'on' : ''}`} onClick={p.onToggleAi} title="Toggle AI panel (Ctrl+Alt+B)" aria-label="Toggle AI panel" aria-pressed={p.aiOpen}><PanelRight size={15} /></button>
        <span className="tb-sep" />
        <button type="button" className="icon-btn" onClick={p.onToggleTheme} title={p.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'} aria-label="Toggle theme">{p.theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}</button>
      </div>
    </header>
  );
}
