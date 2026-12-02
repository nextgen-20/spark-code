import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { checkedPath, isSensitivePath } from './permissions';

export type FileDiffRecord = {
  path: string;
  before: string;
  after: string;
  existed: boolean;
  addedLines: number;
  removedLines: number;
  hadUserChanges?: boolean;
};

type CheckpointManifest = {
  taskId: string;
  root: string;
  createdAt: string;
  records: FileDiffRecord[];
};

export function lineStats(before: string, after: string): { addedLines: number; removedLines: number } {
  const a = before ? before.split(/\r?\n/) : [];
  const b = after ? after.split(/\r?\n/) : [];
  const aSet = new Set(a);
  const bSet = new Set(b);
  let addedLines = 0;
  let removedLines = 0;
  for (const line of b) if (!aSet.has(line)) addedLines++;
  for (const line of a) if (!bSet.has(line)) removedLines++;
  return { addedLines, removedLines };
}

export class ChangeManager {
  private checkpoints = new Map<string, CheckpointManifest>();

  constructor(private readonly checkpointBaseDir?: string) {}

  private manifestPath(taskId: string): string | null {
    if (!this.checkpointBaseDir) return null;
    const safeId = String(taskId).replace(/[^a-zA-Z0-9_-]/g, '');
    return safeId ? path.join(this.checkpointBaseDir, safeId, 'manifest.json') : null;
  }

  startTask(taskId: string, root: string) {
    const manifest: CheckpointManifest = { taskId, root, createdAt: new Date().toISOString(), records: [] };
    this.checkpoints.set(taskId, manifest);
    void this.persist(taskId, manifest);
  }

  record(taskId: string, entry: FileDiffRecord) {
    if (isSensitivePath(entry.path)) return;
    const task = this.checkpoints.get(taskId);
    if (!task) return;
    task.records.push(entry);
    void this.persist(taskId, task);
  }

  private async persist(taskId: string, manifest: CheckpointManifest) {
    const file = this.manifestPath(taskId);
    if (!file) return;
    try {
      await fs.mkdir(path.dirname(file), { recursive: true });
      const tmp = `${file}.${Date.now()}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(manifest, null, 2), { encoding: 'utf8', mode: 0o600 });
      await fs.rename(tmp, file);
    } catch {}
  }

  async loadManifest(taskId: string): Promise<CheckpointManifest | null> {
    const mem = this.checkpoints.get(taskId);
    if (mem) return mem;
    const file = this.manifestPath(taskId);
    if (!file) return null;
    try {
      const parsed = JSON.parse(await fs.readFile(file, 'utf8'));
      if (parsed?.taskId && Array.isArray(parsed.records)) {
        this.checkpoints.set(taskId, parsed);
        return parsed;
      }
    } catch {}
    return null;
  }

  getTaskRecords(taskId: string): FileDiffRecord[] {
    return this.checkpoints.get(taskId)?.records || [];
  }

  getConsolidatedDiffs(taskId: string): FileDiffRecord[] {
    const byPath = new Map<string, FileDiffRecord>();
    for (const rec of this.getTaskRecords(taskId)) {
      const prev = byPath.get(rec.path);
      byPath.set(
        rec.path,
        prev ? { ...rec, before: prev.before, existed: prev.existed, ...lineStats(prev.before, rec.after) } : rec,
      );
    }
    return [...byPath.values()];
  }

  async undoFile(root: string, relPath: string, before: string, existed: boolean): Promise<boolean> {
    const dest = await checkedPath(root, relPath);
    if (!existed) {
      await fs.unlink(dest).catch(() => {});
      return true;
    }
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, before, 'utf8');
    return true;
  }

  async applyFile(root: string, relPath: string, after: string): Promise<boolean> {
    const dest = await checkedPath(root, relPath);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, after, 'utf8');
    return true;
  }

  async undoTask(taskId: string): Promise<string[]> {
    const task = await this.loadManifest(taskId);
    if (!task) return [];
    const restored: string[] = [];
    for (const rec of [...task.records].reverse()) {
      await this.undoFile(task.root, rec.path, rec.before, rec.existed);
      restored.push(rec.path);
    }
    return [...new Set(restored)];
  }
}
