import sparkMark from '../../../assets/brand/spark-mark-64.png';
import React, { useEffect, useRef, useState } from 'react';
import SparkThinking from './SparkThinking';
import {
  Activity,
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileCode2,
  FolderOpen,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Square,
  Terminal,
  XCircle,
} from 'lucide-react';
import type { FileChangeRecord, TaskRecord } from '../../../electron/core/contracts';
import MessageContent from '../MessageContent';
import { classifyMessage, shouldEscalate } from '../../../electron/core/message-classifier';
import type { LiveActivity } from '../hooks/useTasks';

type Props = {
  task: TaskRecord;
  liveText?: string;
  liveSteps?: string[];
  activity?: LiveActivity;
  isRunning: boolean;
  onCancel: (taskId: string) => void;
  onRetry: (task: TaskRecord) => void;
  onContinue: (task: TaskRecord) => void;
  onAttachWorkspace: (task: TaskRecord) => void;
  onReviewChanges: (task: TaskRecord) => void;
  onOpenPreview: (url: string) => void;
  onOpenTerminal?: () => void;
  onOpenVerification?: (task: TaskRecord) => void;
  onUndoTask: (taskId: string) => void;
};

const STATUS_LABEL: Record<string, string> = {
  queued: 'Queued',
  planning: 'Planning',
  running: 'Running',
  waiting_for_approval: 'Waiting for approval',
  verifying: 'Verifying',
  completed: 'Completed',
  failed: 'Something needs attention',
  interrupted: 'Stopped',
  cancelled: 'Stopped',
};

export default function TaskCard({
  task,
  liveText,
  liveSteps,
  activity,
  isRunning,
  onCancel,
  onRetry,
  onContinue,
  onAttachWorkspace,
  onReviewChanges,
  onOpenPreview,
  onOpenTerminal,
  onOpenVerification,
  onUndoTask,
}: Props) {
  const [traceOpen, setTraceOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  // A finished run fades its indicator out instead of snapping away.
  const [fading, setFading] = useState(false);
  const wasRunning = useRef(isRunning);
  useEffect(() => {
    if (wasRunning.current && !isRunning && task.status === 'completed') {
      setFading(true);
      const t = setTimeout(() => setFading(false), 1700);
      wasRunning.current = isRunning;
      return () => clearTimeout(t);
    }
    wasRunning.current = isRunning;
  }, [isRunning, task.status]);
  const previewing = !!activity?.previewing;
  // Quiet by default for small work; visible for large work or once real activity shows it is large.
  const kind = classifyMessage(task.prompt, { hasWorkspace: !!task.workspaceRoot }).kind;
  const escalated = !!activity && shouldEscalate({ ...activity, filesChanged: activity.filesChanged.length, elapsedMs: Date.now() - activity.startedAt });
  const visibleMode = kind === 'complex_task' || escalated || (task.changes?.length || 0) >= 3 || task.status === 'failed' || task.status === 'waiting_for_approval';

  const steps = isRunning && liveSteps?.length ? liveSteps : task.stages;
  const content = isRunning ? (liveText || '') : task.finalResponse;
  const diffs: FileChangeRecord[] = task.diffs || [];
  const hasChanges = (task.changes?.length || 0) > 0;
  const isFailure = task.status === 'failed' || task.status === 'interrupted' || task.status === 'cancelled';

  return (
    <article className="task-card-shell" aria-label={`Task ${task.id}`}>
      <div className="message user">
        <div className="message-body">
          <MessageContent content={task.prompt} />
        </div>
      </div>

      <div className={`message assistant task-assistant ${isFailure ? 'is-failed' : ''}`}>
        <div className="message-body">
          <div className="message-name">
            <img className="assistant-mark" src={sparkMark} alt="" />
            <span>Spark</span>
            {task.status !== 'completed' && !isRunning && (
              <span className={`task-status-pill ${task.status}`}>
                {isRunning ? <LoaderCircle size={11} className="spin" /> : <AlertTriangle size={11} />}
                {STATUS_LABEL[task.status] || task.status}
              </span>
            )}
            {task.selectedModel && task.selectedModel !== 'auto' && <span className="message-model">{task.selectedModel}</span>}
            {isRunning && (
              <button type="button" className="task-cancel-btn" onClick={() => onCancel(task.id)}>
                <Square size={10} /> Stop
              </button>
            )}
          </div>

          {steps.length > 0 && !visibleMode && !isRunning && (
            <div className="activity-trace">
              <button type="button" className="activity-toggle" onClick={() => setTraceOpen(!traceOpen)}>
                <Activity size={12} />
                <span>{steps.length} stage{steps.length === 1 ? '' : 's'}</span>
                <ChevronDown size={12} className={traceOpen ? 'rot' : ''} />
              </button>
              {traceOpen && (
                <ul className="activity-list">
                  {steps.map((st, idx) => (
                    <li key={idx}><Check size={11} /><span>{st}</span></li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {(isRunning || previewing) && !visibleMode && (
            <div className="working-state subtle">
              <SparkThinking title={activity?.title || 'Understanding your request'} />
            </div>
          )}
          {!isRunning && !previewing && fading && !visibleMode && (
            <div className="working-state subtle"><SparkThinking state="done" title="Done" /></div>
          )}

          {visibleMode && (isRunning || previewing || steps.length > 0 || (activity?.log.length || 0) > 0) && (
            <div className="exec-panel" aria-label="Task progress">
              <div className="exec-head">
                {(isRunning || previewing) ? <SparkThinking title={activity?.title || 'Understanding your request'} />
                  : fading ? <SparkThinking state="done" title="Done" />
                  : <><Check size={13} /><strong>Task steps</strong></>}
                {isRunning && activity && <span className="exec-count">{activity.toolCalls} action{activity.toolCalls === 1 ? '' : 's'}</span>}
              </div>
              {steps.length > 0 && (
                <ol className="exec-steps">
                  {steps.map((st, idx) => {
                    const last = idx === steps.length - 1;
                    return <li key={idx} className={isRunning && last ? 'current' : 'done'}>{isRunning && last ? <LoaderCircle size={11} className="spin" /> : <Check size={11} />}<span>{st}</span></li>;
                  })}
                </ol>
              )}
              {activity && activity.filesChanged.length > 0 && (
                <div className="exec-files"><FileCode2 size={12} /><span>Modified: {activity.filesChanged.slice(0, 6).join(', ')}{activity.filesChanged.length > 6 ? ` +${activity.filesChanged.length - 6} more` : ''}</span></div>
              )}
              {activity && activity.log.length > 0 && (
                <>
                  <button type="button" className="details-toggle" onClick={() => setLogOpen(!logOpen)}>{logOpen ? 'Hide activity log' : `Activity log (${activity.log.length})`}</button>
                  {logOpen && <pre className="exec-log">{activity.log.join('\n')}</pre>}
                </>
              )}
            </div>
          )}

          {content && <MessageContent content={content} />}

          {task.error && (
            <div className="task-error-box">
              <div className="task-error-head">
                <XCircle size={14} />
                <span>{task.error}</span>
              </div>
              {task.errorDetails && (
                <div className="task-error-details">
                  <button type="button" className="details-toggle" onClick={() => setDetailsOpen(!detailsOpen)}>
                    {detailsOpen ? 'Hide details' : 'Details'}
                  </button>
                  {detailsOpen && <pre>{task.errorDetails}</pre>}
                </div>
              )}
            </div>
          )}

          {hasChanges && (
            <div className="change-bar">
              <button type="button" className="change-summary" onClick={() => onReviewChanges(task)}>
                <FileCode2 size={13} />
                <span>{task.changes.length} file{task.changes.length === 1 ? '' : 's'} changed</span>
                <span className="change-files">
                  {(diffs.length
                    ? diffs.map(d => `${d.path} (+${d.addedLines}/-${d.removedLines})`)
                    : task.changes
                  ).slice(0, 3).join(', ')}
                </span>
                <ChevronRight size={13} />
              </button>
            </div>
          )}

          {task.verification && (
            <div className={`verification-box ${task.verification.status.toLowerCase()}`}>
              <div className="verification-head">
                <ShieldCheck size={13} />
                <span>Verification · {task.verification.status.replaceAll('_', ' ')}</span>
                {task.verification.checks.length > 0 && onOpenVerification && (
                  <button type="button" className="details-toggle" onClick={() => onOpenVerification(task)}>
                    View evidence ({task.verification.checks.length})
                  </button>
                )}
              </div>
              <small>{task.verification.reason}</small>
            </div>
          )}

          {!isRunning && (isFailure || hasChanges || task.previewUrl || task.needsWorkspace) && (
            <div className="task-actions-row">
              {task.needsWorkspace && (
                <button type="button" className="task-action-btn primary" onClick={() => onAttachWorkspace(task)}>
                  <FolderOpen size={12} /> Attach workspace
                </button>
              )}
              {hasChanges && (
                <button type="button" className="task-action-btn" onClick={() => onReviewChanges(task)}>
                  <FileCode2 size={12} /> Changes ({task.changes.length})
                </button>
              )}
              {task.previewUrl && (
                <button type="button" className="task-action-btn" onClick={() => onOpenPreview(task.previewUrl!)}>
                  <ExternalLink size={12} /> Preview
                </button>
              )}
              {task.workspaceRoot && onOpenTerminal && (
                <button type="button" className="task-action-btn" onClick={onOpenTerminal}>
                  <Terminal size={12} /> Terminal
                </button>
              )}
              {hasChanges && task.checkpointId && (
                <button type="button" className="task-action-btn" onClick={() => onUndoTask(task.id)}>
                  <RotateCcw size={12} /> Undo
                </button>
              )}
              {task.interrupted && !task.needsWorkspace && (
                <button type="button" className="task-action-btn" onClick={() => onContinue(task)}>
                  <RefreshCw size={12} /> Continue
                </button>
              )}
              {isFailure && !task.needsWorkspace && (
                <button type="button" className="task-action-btn primary" onClick={() => onRetry(task)}>
                  <RefreshCw size={12} /> Retry
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </article>
  );
}
