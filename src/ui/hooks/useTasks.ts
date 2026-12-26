import { useCallback, useEffect, useRef, useState } from 'react';
import { titleForEvent, isInvestigationPrompt, TITLE } from '../../../electron/core/process-title';
import type { PermissionDecision, PermissionRequest, TaskEvent, TaskRecord } from '../../../electron/core/contracts';

export type LiveActivity = {
  startedAt: number;
  current: string;
  /** Truthful process title derived from the latest real event. */
  title: string;
  previewing: boolean;
  toolCalls: number;
  filesChanged: string[];
  installs: number;
  devServer: boolean;
  verifying: boolean;
  log: string[];
};
const emptyActivity = (): LiveActivity => ({ startedAt: Date.now(), current: 'Starting', title: TITLE.understanding, previewing: false, toolCalls: 0, filesChanged: [], installs: 0, devServer: false, verifying: false, log: [] });
const INSTALL_RE = /\b(?:npm|pnpm|yarn|bun)\s+(?:i|install|add|ci)\b|\bpip3?\s+install\b|\bcargo\s+add\b/i;
const CHECK_RE = /\b(?:test|lint|build|tsc|typecheck|check|pytest|jest|vitest)\b/i;
function describeTool(tool: string, args: any): string {
  const a = args && typeof args === 'object' ? args : {};
  const target = String(a.path || a.file || a.pattern || a.query || '').slice(0, 60);
  switch (tool) {
    case 'list_files': return 'Inspecting project files';
    case 'read_file': return target ? `Reading ${target}` : 'Reading a file';
    case 'search_files': return target ? `Searching for "${target}"` : 'Searching the code';
    case 'edit_file': case 'write_file': return target ? `Editing ${target}` : 'Editing files';
    case 'start_dev_server': return 'Launching preview';
    case 'git_status': return 'Checking git status';
    case 'run_command': {
      const c = String(a.command || '').slice(0, 80);
      return INSTALL_RE.test(c) ? 'Installing dependencies' : CHECK_RE.test(c) ? `Running checks: ${c}` : `Running ${c}`;
    }
    default: return `Using ${tool.replaceAll('_', ' ')}`;
  }
}

const TERMINAL = new Set(['completed', 'failed', 'interrupted', 'cancelled']);

export function useTasks() {
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [liveTextByChat, setLiveTextByChat] = useState<Record<string, string>>({});
  const [liveStepsByChat, setLiveStepsByChat] = useState<Record<string, string[]>>({});
  const [activityByChat, setActivityByChat] = useState<Record<string, LiveActivity>>({});
  const [runningChats, setRunningChats] = useState<Record<string, boolean>>({});
  const [approvals, setApprovals] = useState<PermissionRequest[]>([]);

  const tasksRef = useRef<TaskRecord[]>([]);
  useEffect(() => { tasksRef.current = tasks; }, [tasks]);
  const patchActivity = useCallback((taskId: string, fn: (a: LiveActivity) => LiveActivity) => {
    const t = tasksRef.current.find(x => x.id === taskId);
    if (!t) return;
    setActivityByChat(prev => ({ ...prev, [t.chatId]: fn(prev[t.chatId] || emptyActivity()) }));
  }, []);

  const refreshTasks = useCallback(async () => {
    try {
      const [list, pending] = await Promise.all([
        window.spark.listCoreTasks(),
        window.spark.listPendingApprovals(),
      ]);
      if (Array.isArray(list)) setTasks(list);
      if (Array.isArray(pending)) setApprovals(pending);
    } catch {}
  }, []);

  useEffect(() => {
    void refreshTasks();
    const unsubAgent = window.spark.onAgentEvent?.((e: any) => {
      if (!e?.chatId || (e.phase !== 'preview_started' && e.phase !== 'preview_finished')) return;
      const on = e.phase === 'preview_started';
      setActivityByChat(prev => ({ ...prev, [e.chatId]: { ...(prev[e.chatId] || emptyActivity()), previewing: on, title: on ? TITLE.preview : TITLE.done } }));
    });
    const unsub = window.spark.onTaskEvent((event: TaskEvent) => {
      const known = tasksRef.current.find(x => x.id === event.taskId);
      const investigating = known ? isInvestigationPrompt(known.prompt) : false;
      const implied = titleForEvent(event as any, { investigating });
      if (implied) patchActivity(event.taskId, a => (a.title === implied ? a : { ...a, title: implied }));
      if (event.type === 'task.created') {
        const chatId = String(event.payload?.chatId || '');
        if (chatId) {
          setRunningChats(prev => ({ ...prev, [chatId]: true }));
          setLiveTextByChat(prev => ({ ...prev, [chatId]: '' }));
          setLiveStepsByChat(prev => ({ ...prev, [chatId]: ['Starting task'] }));
          setActivityByChat(prev => ({ ...prev, [chatId]: emptyActivity() }));
        }
        void refreshTasks();
      } else if (event.type === 'agent.message_delta') {
        const delta = String(event.payload?.text || '');
        setTasks(current => {
          const t = current.find(x => x.id === event.taskId);
          if (t) {
            setLiveTextByChat(prev => ({ ...prev, [t.chatId]: (prev[t.chatId] || '') + delta }));
          }
          return current;
        });
      } else if (event.type === 'tool.started') {
        const tool = String(event.payload?.tool || '');
        const label = describeTool(tool, event.payload?.args);
        const cmd = String(event.payload?.args?.command || '');
        patchActivity(event.taskId, a => ({
          ...a, current: label, toolCalls: a.toolCalls + 1,
          installs: a.installs + (tool === 'run_command' && INSTALL_RE.test(cmd) ? 1 : 0),
          devServer: a.devServer || tool === 'start_dev_server',
          log: [...a.log, label].slice(-200),
        }));
        const t0 = tasksRef.current.find(x => x.id === event.taskId);
        if (t0) setLiveStepsByChat(prev => { const l = prev[t0.chatId] || []; const lab = `Using ${tool.replaceAll('_', ' ')}`; return l[l.length - 1] === lab ? prev : { ...prev, [t0.chatId]: [...l, lab].slice(-12) }; });
      } else if (event.type === 'file.changed') {
        const f = String(event.payload?.path || '');
        patchActivity(event.taskId, a => ({
          ...a, log: [...a.log, `Changed ${f} (+${event.payload?.addedLines ?? 0}/-${event.payload?.removedLines ?? 0})`].slice(-200),
          filesChanged: f && !a.filesChanged.includes(f) ? [...a.filesChanged, f] : a.filesChanged,
        }));
      } else if (event.type === 'verification.started') {
        patchActivity(event.taskId, a => ({ ...a, current: 'Verifying changes', verifying: true, log: [...a.log, 'Verifying changes'].slice(-200) }));
      } else if (event.type === 'verification.completed') {
        patchActivity(event.taskId, a => ({ ...a, verifying: false, log: [...a.log, `Verification: ${String(event.payload?.status || 'done')}`].slice(-200) }));
      } else if (event.type === 'agent.stage_started') {
        const label = event.type === 'agent.stage_started'
          ? String(event.payload?.stage || '')
          : `Using ${String(event.payload?.tool || '').replaceAll('_', ' ')}`;
        if (label) {
          setTasks(current => {
            const t = current.find(x => x.id === event.taskId);
            if (t) {
              setLiveStepsByChat(prev => {
                const list = prev[t.chatId] || [];
                return list[list.length - 1] === label ? prev : { ...prev, [t.chatId]: [...list, label].slice(-12) };
              });
            }
            return current;
          });
        }
      } else if (event.type === 'task.state_changed') {
        const to = String(event.payload?.to || '');
        setTasks(current => current.map(t => (t.id === event.taskId ? { ...t, status: to as any } : t)));
        if (TERMINAL.has(to)) {
          setTasks(current => {
            const t = current.find(x => x.id === event.taskId);
            if (t) {
              setRunningChats(prev => ({ ...prev, [t.chatId]: false }));
            }
            return current;
          });
          void refreshTasks();
        }
      } else if (event.type === 'permission.required' || event.type === 'permission.responded') {
        void window.spark.listPendingApprovals().then((list: PermissionRequest[]) => {
          if (Array.isArray(list)) setApprovals(list);
        }).catch(() => {});
      } else if (
        event.type === 'task.completed' ||
        event.type === 'task.failed' ||
        event.type === 'task.interrupted' ||
        event.type === 'task.cancelled'
      ) {
        void refreshTasks();
      }
    });
    return () => { unsub?.(); unsubAgent?.(); };
  }, [refreshTasks, patchActivity]);

  const respondApproval = useCallback(async (decision: PermissionDecision) => {
    await window.spark.respondApproval(decision);
    const pending = await window.spark.listPendingApprovals().catch(() => []);
    if (Array.isArray(pending)) setApprovals(pending);
  }, []);

  return {
    coreTasks: tasks,
    liveTextByChat,
    liveStepsByChat,
    activityByChat,
    runningChats,
    setRunningChats,
    approvals,
    respondApproval,
    refreshTasks,
  };
}
