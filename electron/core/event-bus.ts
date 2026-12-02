import { randomUUID } from 'node:crypto';
import type { TaskEvent, TaskEventType } from './contracts';

type Listener = (event: TaskEvent) => void;

export class EventBus {
  private sequences = new Map<string, number>();
  private listeners = new Set<Listener>();

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  publish(taskId: string, type: TaskEventType, payload: Record<string, any> = {}): TaskEvent {
    const seq = (this.sequences.get(taskId) || 0) + 1;
    this.sequences.set(taskId, seq);
    const event: TaskEvent = {
      taskId,
      eventId: randomUUID(),
      seq,
      ts: new Date().toISOString(),
      type,
      payload,
    };
    for (const fn of this.listeners) {
      try { fn(event); } catch {}
    }
    return event;
  }

  seedSequence(taskId: string, lastSeq: number) {
    const current = this.sequences.get(taskId) || 0;
    if (lastSeq > current) this.sequences.set(taskId, lastSeq);
  }
}
