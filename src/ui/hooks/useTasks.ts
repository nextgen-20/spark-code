import { useCallback, useEffect, useState } from 'react';
import type { PermissionDecision, PermissionRequest, TaskEvent, TaskRecord } from '../../../electron/core/contracts';

const TERMINAL = new Set(['completed', 'failed', 'interrupted', 'cancelled']);

export function useTasks() {
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [liveTextByChat, setLiveTextByChat] = useState<Record<string, string>>({});
  const [liveStepsByChat, setLiveStepsByChat] = useState<Record<string, string[]>>({});
  const [runningChats, setRunningChats] = useState<Record<string, boolean>>({});
  const [approvals, setApprovals] = useState<PermissionRequest[]>([]);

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
    const unsub = window.spark.onTaskEvent((event: TaskEvent) => {
      if (event.type === 'task.created') {
        const chatId = String(event.payload?.chatId || '');
        if (chatId) {
          setRunningChats(prev => ({ ...prev, [chatId]: true }));
          setLiveTextByChat(prev => ({ ...prev, [chatId]: '' }));
          setLiveStepsByChat(prev => ({ ...prev, [chatId]: ['Starting task'] }));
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
      } else if (event.type === 'agent.stage_started' || event.type === 'tool.started') {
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
    return () => { unsub?.(); };
  }, [refreshTasks]);

  const respondApproval = useCallback(async (decision: PermissionDecision) => {
    await window.spark.respondApproval(decision);
    const pending = await window.spark.listPendingApprovals().catch(() => []);
    if (Array.isArray(pending)) setApprovals(pending);
  }, []);

  return {
    coreTasks: tasks,
    liveTextByChat,
    liveStepsByChat,
    runningChats,
    setRunningChats,
    approvals,
    respondApproval,
    refreshTasks,
  };
}
