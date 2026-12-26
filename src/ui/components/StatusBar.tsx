import React from 'react';
import { AlertCircle, GitBranch, LoaderCircle } from 'lucide-react';
import { MODE_LABEL, modeOf, modelName, providerOf } from '../providers';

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
  // Never claim a connection we have not verified, whatever the mode.
  const conn = connection;
  const modeLabel = MODE_LABEL[modeOf(mode)];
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
        <button type="button" className="sb-item" onClick={onOpenSettings} title={`AI connection: ${modeLabel}. Open settings to switch.`}>
          <span className={`dot ${conn === 'disconnected' ? 'bad' : conn === 'checking' || !hasModels ? 'wait' : 'ok'}`} />
          <strong className="sb-mode">{modeLabel}</strong>
          {provider.id === 'auto' ? 'Auto' : `${provider.label} · ${modelName(model)}`}
          {conn === 'disconnected' && <AlertCircle size={12} />}
        </button>
      </div>
    </footer>
  );
}
