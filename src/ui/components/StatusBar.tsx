import React from 'react';
import { AlertCircle, GitBranch, LoaderCircle } from 'lucide-react';
import { modelName, providerOf } from '../providers';

type Props = {
  branch: string;
  changeCount: number;
  busy: boolean;
  model: string;
  mode: string;
  connection: 'checking' | 'connected' | 'disconnected';
  hasModels: boolean;
  activeFile: string;
  hasWorkspace: boolean;
  onOpenGit: () => void;
  onOpenSettings: () => void;
};

export default function StatusBar({ branch, changeCount, busy, model, mode, connection, hasModels, activeFile, hasWorkspace, onOpenGit, onOpenSettings }: Props) {
  const provider = providerOf(model);
  const conn = mode === 'shared' ? connection : 'connected';
  return (
    <footer className="statusbar" role="status">
      <div className="sb-group">
        {hasWorkspace && (
          <button type="button" className="sb-item" onClick={onOpenGit} title="Source control">
            <GitBranch size={12} /> {branch || 'no branch'}{changeCount > 0 && <span className="sb-count">{changeCount}</span>}
          </button>
        )}
        {busy && <span className="sb-item busy"><LoaderCircle size={12} className="spin" /> Agent working…</span>}
      </div>
      <div className="sb-group">
        {activeFile && <span className="sb-item static">{activeFile}</span>}
        <button type="button" className="sb-item" onClick={onOpenSettings} title="Provider settings">
          <span className={`dot ${conn === 'disconnected' ? 'bad' : conn === 'checking' || !hasModels ? 'wait' : 'ok'}`} />
          {provider.id === 'auto' ? 'Auto' : `${provider.label} · ${modelName(model)}`}
          {conn === 'disconnected' && <AlertCircle size={12} />}
        </button>
      </div>
    </footer>
  );
}
