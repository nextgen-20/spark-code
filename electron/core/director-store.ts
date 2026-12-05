import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { DirectorEvent, DirectorRunRecord, DirectorRunStatus } from './contracts';

const TERMINAL_RUN_STATUSES = new Set<DirectorRunStatus>([
  'completed',
  'failed',
  'interrupted',
  'cancelled',
]);

async function atomicWriteJson(filePath: string, data: unknown) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  await fs.rename(tmp, filePath);
}

export class DirectorStore {
  private runs = new Map<string, DirectorRunRecord>();
  private events = new Map<string, DirectorEvent[]>();
  private loaded = false;
  private writeChain = Promise.resolve();

  constructor(private readonly baseDir: string) {}

  private runsFile() {
    return path.join(this.baseDir, 'director-runs.json');
  }

  private eventsFile(runId: string) {
    return path.join(this.baseDir, 'director-events', `${runId}.json`);
  }

  async init(): Promise<DirectorRunRecord[]> {
    if (this.loaded) return this.list();
    this.loaded = true;
    try {
      const raw = JSON.parse(await fs.readFile(this.runsFile(), 'utf8'));
      if (Array.isArray(raw)) {
        for (const item of raw) {
          if (item?.id) this.runs.set(item.id, item);
        }
      }
    } catch {}
    return this.list();
  }

  async recoverInterrupted(): Promise<DirectorRunRecord[]> {
    await this.init();
    const recovered: DirectorRunRecord[] = [];
    const now = new Date().toISOString();
    for (const run of this.runs.values()) {
      if (!TERMINAL_RUN_STATUSES.has(run.status) && run.status !== 'paused' && run.status !== 'waiting_for_integration_approval') {
        run.status = 'interrupted';
        run.error = run.error || 'Spark Code closed while Director Mode was active. Resume to continue.';
        run.updatedAt = now;
        for (const task of run.tasks) {
          if (task.status === 'running' || task.status === 'assigned' || task.status === 'waiting_for_review') {
            task.status = 'queued';
          }
        }
        recovered.push(structuredClone(run));
      }
    }
    if (recovered.length) await this.flushRuns();
    return recovered;
  }

  list(chatId?: string): DirectorRunRecord[] {
    const all = [...this.runs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return chatId ? all.filter(r => r.chatId === chatId) : all;
  }

  get(runId: string): DirectorRunRecord | null {
    return this.runs.get(runId) || null;
  }

  async save(run: DirectorRunRecord): Promise<void> {
    this.runs.set(run.id, structuredClone(run));
    await this.flushRuns();
  }

  async appendEvent(event: DirectorEvent): Promise<void> {
    const list = this.events.get(event.runId) || [];
    list.push(event);
    if (list.length > 1500) list.splice(0, list.length - 1500);
    this.events.set(event.runId, list);
    this.writeChain = this.writeChain
      .then(() => atomicWriteJson(this.eventsFile(event.runId), [...list]))
      .catch(() => {});
    await this.writeChain;
  }

  async getEvents(runId: string): Promise<DirectorEvent[]> {
    const cached = this.events.get(runId);
    if (cached) return cached;
    try {
      const parsed = JSON.parse(await fs.readFile(this.eventsFile(runId), 'utf8'));
      if (Array.isArray(parsed)) {
        this.events.set(runId, parsed);
        return parsed;
      }
    } catch {}
    return [];
  }

  private async flushRuns() {
    const snapshot = [...this.runs.values()];
    this.writeChain = this.writeChain
      .then(() => atomicWriteJson(this.runsFile(), snapshot))
      .catch(() => {});
    await this.writeChain;
  }
}
