import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Square,
  Users,
  X,
} from 'lucide-react';
import type { DirectorConfig, DirectorEvent, DirectorRunRecord } from '../../../electron/core/contracts';

type Props = {
  run: DirectorRunRecord | null;
  events: DirectorEvent[];
  config: DirectorConfig;
  hasWorkspace: boolean;
  onStart: (prompt: string) => Promise<void>;
  onPause: (runId: string) => Promise<void>;
  onResume: (runId: string) => Promise<void>;
  onCancel: (runId: string) => Promise<void>;
  onRetryTask: (runId: string, taskId: string) => Promise<void>;
  onReassignTask: (runId: string, taskId: string, workerId: string) => Promise<void>;
  onRespondIntegration: (runId: string, approved: boolean) => Promise<void>;
  onUndoIntegration: (runId: string) => Promise<void>;
  onOpenSettings: () => void;
};

export default function DirectorPanel({
  run,
  events,
  config,
  hasWorkspace,
  onStart,
  onPause,
  onResume,
  onCancel,
  onRetryTask,
  onReassignTask,
  onRespondIntegration,
  onUndoIntegration,
  onOpenSettings,
}: Props) {
  const [goalInput, setGoalInput] = useState('');
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const isActive = run && ['planning', 'running', 'reviewing', 'verifying'].includes(run.status);
  const canResume = run && ['paused', 'interrupted'].includes(run.status);
  const enabledWorkers = (run?.configSnapshot.workers || config.workers).filter(w => w.enabled);

  const handleStart = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!goalInput.trim() || busy) return;
    setBusy(true);
    try {
      await onStart(goalInput.trim());
      setGoalInput('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="director-panel">
      <div className="director-panel-head">
        <div className="director-title-row">
          <Users size={15} />
          <strong>Director Mode</strong>
          {run && <span className={`director-status-pill ${run.status}`}>{run.status.replaceAll('_', ' ')}</span>}
        </div>
        <div className="director-head-actions">
          <button type="button" className="secondary-btn" onClick={onOpenSettings}>Configure</button>
          {isActive && run && (
            <>
              <button type="button" className="secondary-btn" onClick={() => void onPause(run.id)}><Pause size={12} /> Pause</button>
              <button type="button" className="danger-btn" onClick={() => void onCancel(run.id)}><Square size={12} /> Stop all</button>
            </>
          )}
          {canResume && run && (
            <button type="button" className="primary-btn" onClick={() => void onResume(run.id)}><Play size={12} /> Resume</button>
          )}
        </div>
      </div>

      {!hasWorkspace ? (
        <div className="director-empty">
          Attach a workspace folder to start Multi-Agent Director Mode.
        </div>
      ) : (
        <form className="director-launch-form" onSubmit={e => void handleStart(e)}>
          <input
            className="text-field"
            value={goalInput}
            onChange={e => setGoalInput(e.target.value)}
            placeholder="Describe a multi-file project goal for the Director and workers…"
            disabled={!!isActive || busy}
          />
          <button type="submit" className="primary-btn" disabled={!goalInput.trim() || !!isActive || busy}>
            <Play size={13} /> Start Director
          </button>
        </form>
      )}

      {run && (
        <div className="director-body">
          {run.planSummary && (
            <div className="director-section">
              <div className="director-section-label">Director Plan · {run.directorProvider}:{run.directorModel}</div>
              <p className="director-plan-text">{run.planSummary}</p>
            </div>
          )}

          {run.error && (
            <div className="director-error-box">
              <AlertTriangle size={14} />
              <span>{run.error}</span>
            </div>
          )}

          {run.conflicts.length > 0 && (
            <div className="director-conflict-box">
              <ShieldAlert size={14} />
              <div>
                <strong>File conflicts detected</strong>
                {run.conflicts.map(c => (
                  <div key={c.path}>{c.path} (workers: {c.workerIds.join(', ')})</div>
                ))}
              </div>
            </div>
          )}

          {run.status === 'waiting_for_integration_approval' && (
            <div className="director-approval-bar">
              <div>
                <strong>Ready to integrate {run.tasks.flatMap(t => t.stagedChanges).length} staged file(s)</strong>
                <div className="muted-small">Review worker changes below, then approve or reject integration.</div>
              </div>
              <div className="director-approval-btns">
                <button type="button" className="primary-btn" onClick={() => void onRespondIntegration(run.id, true)}><Check size={13} /> Approve &amp; Integrate</button>
                <button type="button" className="danger-btn" onClick={() => void onRespondIntegration(run.id, false)}><X size={13} /> Reject</button>
              </div>
            </div>
          )}

          {run.checkpointId && run.integratedChanges.length > 0 && (
            <div className="director-integrated-bar">
              <span>Integrated {run.integratedChanges.length} file(s)</span>
              <button type="button" className="secondary-btn" onClick={() => void onUndoIntegration(run.id)}>
                <RotateCcw size={12} /> Undo integration
              </button>
            </div>
          )}

          <div className="director-section">
            <div className="director-section-label">Worker Tasks ({run.tasks.length})</div>
            <div className="director-tasks-list">
              {run.tasks.map(task => {
                const worker = (run.configSnapshot.workers || config.workers).find(w => w.id === task.assignedWorkerId);
                const expanded = expandedTaskId === task.id;
                return (
                  <div className="director-task-card" key={task.id}>
                    <div className="director-task-head">
                      <button
                        type="button"
                        className="director-task-toggle"
                        onClick={() => setExpandedTaskId(expanded ? null : task.id)}
                      >
                        {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                        <strong>{task.title}</strong>
                      </button>
                      <span className={`director-task-status ${task.status}`}>{task.status.replaceAll('_', ' ')}</span>
                    </div>
                    <div className="director-task-meta">
                      <span>{worker?.name || task.assignedWorkerId}</span>
                      <span>·</span>
                      <span>{worker?.provider || 'inherit'}:{worker?.model || 'auto'}</span>
                      {task.dependsOn.length > 0 && <><span>·</span><span>deps: {task.dependsOn.join(', ')}</span></>}
                      {task.proposedFiles.length > 0 && <><span>·</span><span>files: {task.proposedFiles.join(', ')}</span></>}
                    </div>
                    {task.error && <div className="director-task-error">{task.error}</div>}
                    <div className="director-task-actions">
                      {(task.status === 'failed' || task.status === 'cancelled') && (
                        <button type="button" className="secondary-btn" onClick={() => void onRetryTask(run.id, task.id)}>
                          <RefreshCw size={11} /> Retry
                        </button>
                      )}
                      {task.status !== 'running' && task.status !== 'completed' && enabledWorkers.length > 1 && (
                        <select
                          className="text-field compact-select"
                          value={task.assignedWorkerId}
                          onChange={e => void onReassignTask(run.id, task.id, e.target.value)}
                          title="Reassign task"
                        >
                          {enabledWorkers.map(w => <option key={w.id} value={w.id}>Assign: {w.name}</option>)}
                        </select>
                      )}
                    </div>
                    {expanded && (
                      <div className="director-task-log">
                        <div className="muted-small">{task.description}</div>
                        {task.summary && <div className="director-task-summary">{task.summary}</div>}
                        {task.outputLog.length > 0 && (
                          <pre className="director-log-pre">{task.outputLog.slice(-5).join('\n---\n')}</pre>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {run.verification && (
            <div className="director-section">
              <div className="director-section-label">Verification: {run.verification.status}</div>
              <div className="muted-small">{run.verification.reason}</div>
            </div>
          )}

          <div className="director-section">
            <div className="director-section-label">Usage &amp; Limits</div>
            <div className="director-usage-grid">
              <span>Requests: {run.totalUsage.requests} / {run.configSnapshot.maxTotalRequests}</span>
              <span>Retries: {run.totalUsage.retries}</span>
              <span>Tokens: {run.totalUsage.totalTokens !== null ? run.totalUsage.totalTokens.toLocaleString() : 'Not reported'}</span>
              <span>Cost: {run.totalUsage.estimatedCostUsd !== null ? `$${run.totalUsage.estimatedCostUsd.toFixed(4)}` : 'N/A'}</span>
            </div>
          </div>

          {events.length > 0 && (
            <div className="director-section">
              <div className="director-section-label">Activity Timeline</div>
              <div className="director-timeline">
                {events.slice(-15).reverse().map(ev => (
                  <div className="director-event-row" key={ev.eventId}>
                    <span className="director-event-seq">#{ev.seq}</span>
                    <span className="director-event-type">{ev.type}</span>
                    <span className="director-event-detail">{ev.payload?.title || ev.payload?.workerId || ev.payload?.error || ev.payload?.to || ''}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
