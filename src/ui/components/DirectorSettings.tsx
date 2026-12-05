import React from 'react';
import { Bot, Users } from 'lucide-react';
import type { DirectorConfig, WorkerConfig, WorkerProviderMode } from '../../../electron/core/contracts';

type Props = {
  config: DirectorConfig;
  setConfig: (next: DirectorConfig) => void;
  availableModels: string[];
};

const PROVIDER_OPTIONS: { value: WorkerProviderMode; label: string }[] = [
  { value: 'inherit', label: 'Inherit active mode' },
  { value: 'local', label: 'Local (FreeLLMAPI)' },
  { value: 'shared', label: 'Shared AI' },
  { value: 'external', label: 'OpenAI-compatible' },
];

export default function DirectorSettings({ config, setConfig, availableModels }: Props) {
  const modelOptions = ['auto', ...availableModels.filter(m => m && m !== 'auto')];

  const updateWorker = (id: string, patch: Partial<WorkerConfig>) => {
    setConfig({
      ...config,
      workers: config.workers.map(w => (w.id === id ? { ...w, ...patch } : w)),
    });
  };

  return (
    <div className="provider-card director-settings-card">
      <div className="provider-title">
        <div className="provider-icon"><Users size={16} /></div>
        <div>
          <h3>Multi-Agent Director Mode</h3>
          <p>1 Director orchestrator + up to 4 specialist Worker models</p>
        </div>
        <span className="connection connected"><i />{config.workers.filter(w => w.enabled).length} workers</span>
      </div>

      <div className="provider-form">
        <div className="settings-grid">
          <div>
            <label>Director provider</label>
            <select
              className="text-field"
              value={config.directorProvider}
              onChange={e => setConfig({ ...config, directorProvider: e.target.value as WorkerProviderMode })}
            >
              {PROVIDER_OPTIONS.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
            </select>
          </div>
          <div>
            <label>Director model</label>
            <select
              className="text-field"
              value={config.directorModel}
              onChange={e => setConfig({ ...config, directorModel: e.target.value })}
            >
              {modelOptions.map(m => <option key={m} value={m}>{m}</option>)}
            </select>
          </div>
        </div>

        <div className="settings-grid">
          <div>
            <label>Max parallel workers (1–4)</label>
            <select
              className="text-field"
              value={config.maxWorkers}
              onChange={e => setConfig({ ...config, maxWorkers: Math.max(1, Math.min(4, Number(e.target.value) || 4)) })}
            >
              {[1, 2, 3, 4].map(n => <option key={n} value={n}>{n} worker{n > 1 ? 's' : ''}</option>)}
            </select>
          </div>
          <div>
            <label>Max requests per run</label>
            <input
              className="text-field"
              type="number"
              min={4}
              max={500}
              value={config.maxTotalRequests}
              onChange={e => setConfig({ ...config, maxTotalRequests: Math.max(4, Math.min(500, Number(e.target.value) || 60)) })}
            />
          </div>
        </div>

        <div className="settings-grid">
          <div>
            <label>Max token budget (0 = unlimited)</label>
            <input
              className="text-field"
              type="number"
              min={0}
              step={1000}
              value={config.maxTotalTokens}
              onChange={e => setConfig({ ...config, maxTotalTokens: Math.max(0, Number(e.target.value) || 0) })}
            />
          </div>
          <div className="director-approval-toggle">
            <label>Integration safety</label>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={config.requireIntegrationApproval}
                onChange={e => setConfig({ ...config, requireIntegrationApproval: e.target.checked })}
              />
              <span>Require approval before applying worker changes</span>
            </label>
          </div>
        </div>

        <div className="director-workers-config">
          <label><Bot size={13} /> Specialist Workers</label>
          {config.workers.map(worker => (
            <div className="director-worker-row" key={worker.id}>
              <div className="director-worker-head">
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={worker.enabled}
                    onChange={e => updateWorker(worker.id, { enabled: e.target.checked })}
                  />
                  <strong>{worker.name}</strong>
                </label>
                <input
                  className="text-field compact-input"
                  value={worker.role}
                  disabled={!worker.enabled}
                  onChange={e => updateWorker(worker.id, { role: e.target.value })}
                  placeholder="Worker role"
                />
              </div>
              <div className="settings-grid">
                <select
                  className="text-field"
                  disabled={!worker.enabled}
                  value={worker.provider}
                  onChange={e => updateWorker(worker.id, { provider: e.target.value as WorkerProviderMode })}
                >
                  {PROVIDER_OPTIONS.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                </select>
                <select
                  className="text-field"
                  disabled={!worker.enabled}
                  value={worker.model}
                  onChange={e => updateWorker(worker.id, { model: e.target.value })}
                >
                  {modelOptions.map(m => <option key={m} value={m}>{m}</option>)}
                </select>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
