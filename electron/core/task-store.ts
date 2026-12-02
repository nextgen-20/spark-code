import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { TaskEvent, TaskRecord, TaskStatus } from './contracts';

const TERMINAL_STATUSES = new Set<TaskStatus>(['completed', 'failed', 'interrupted', 'cancelled']);

async function atomicWriteJson(filePath: string, data: unknown) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  await fs.rename(tmp, filePath);
}

export class TaskStore {
  private tasks = new Map<string, TaskRecord>();
  private events = new Map<string, TaskEvent[]>();
  private loaded = false;
  private writeChain = Promise.resolve();

  constructor(private readonly baseDir: string) {}

  private tasksFile() { return path.join(this.baseDir, 'tasks.json'); }
  private eventsFile(taskId: string) { return path.join(this.baseDir, 'task-events', `${taskId}.json`); }

  async init(): Promise<TaskRecord[]> {
    if (this.loaded) return this.list();
    this.loaded = true;
    try {
      const raw = JSON.parse(await fs.readFile(this.tasksFile(), 'utf8'));
      if (Array.isArray(raw)) {
        for (const item of raw) {
          if (item?.id) this.tasks.set(item.id, item);
        }
      }
    } catch {}
    return this.list();
  }

  async recoverInterrupted(): Promise<TaskRecord[]> {
    await this.init();
    const recovered: TaskRecord[] = [];
    const now = new Date().toISOString();
    for (const task of this.tasks.values()) {
      if (!TERMINAL_STATUSES.has(task.status)) {
        task.status = 'interrupted';
        task.interrupted = true;
        task.error = task.error || 'Spark Code closed while this task was running. Review changes, undo, or continue.';
        task.updatedAt = now;
        recovered.push({ ...task });
      }
    }
    if (recovered.length) await this.flushTasks();
    return recovered;
  }

  list(chatId?: string): TaskRecord[] {
    const all = [...this.tasks.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return chatId ? all.filter(t => t.chatId === chatId) : all;
  }

  get(taskId: string): TaskRecord | null {
    return this.tasks.get(taskId) || null;
  }

  async save(task: TaskRecord): Promise<void> {
    this.tasks.set(task.id, { ...task });
    await this.flushTasks();
  }

  async appendEvent(event: TaskEvent): Promise<void> {
    const list = this.events.get(event.taskId) || [];
    list.push(event);
    if (list.length > 1000) list.splice(0, list.length - 1000);
    this.events.set(event.taskId, list);
    this.writeChain = this.writeChain.then(() => atomicWriteJson(this.eventsFile(event.taskId), [...list])).catch(() => {});
    await this.writeChain;
  }

  async getEvents(taskId: string): Promise<TaskEvent[]> {
    const cached = this.events.get(taskId);
    if (cached) return cached;
    try {
      const parsed = JSON.parse(await fs.readFile(this.eventsFile(taskId), 'utf8'));
      if (Array.isArray(parsed)) {
        this.events.set(taskId, parsed);
        return parsed;
      }
    } catch {}
    return [];
  }

  private async flushTasks(): Promise<void> {
    const sorted = this.list().slice(0, 300);
    await atomicWriteJson(this.tasksFile(), sorted);
  }
}
