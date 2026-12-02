import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { ProjectMemory, TaskStatus } from './contracts';
import { inspectProject } from '../project-intel';

export class WorkspaceManager {
  private leases = new Map<string, { taskId: string; title: string; acquiredAt: string }>();
  private memoryCache = new Map<string, ProjectMemory>();

  constructor(private readonly memoryDir: string) {}

  private normalizeRoot(root: string): string {
    return path.resolve(root).toLowerCase();
  }

  private memoryFile(root: string): string {
    const hash = createHash('sha256').update(this.normalizeRoot(root)).digest('hex').slice(0, 24);
    return path.join(this.memoryDir, `${hash}.json`);
  }

  acquire(root: string, taskId: string, title: string): { ok: true } | { ok: false; holder: { taskId: string; title: string } } {
    const key = this.normalizeRoot(root);
    const existing = this.leases.get(key);
    if (existing && existing.taskId !== taskId) {
      return { ok: false, holder: { taskId: existing.taskId, title: existing.title } };
    }
    this.leases.set(key, { taskId, title, acquiredAt: new Date().toISOString() });
    return { ok: true };
  }

  release(root: string, taskId: string) {
    if (!root) return;
    const key = this.normalizeRoot(root);
    const existing = this.leases.get(key);
    if (existing?.taskId === taskId) this.leases.delete(key);
  }

  activeTaskFor(root: string): { taskId: string; title: string; acquiredAt: string } | null {
    if (!root) return null;
    return this.leases.get(this.normalizeRoot(root)) || null;
  }

  async loadMemory(root: string): Promise<ProjectMemory> {
    const key = this.normalizeRoot(root);
    const cached = this.memoryCache.get(key);
    if (cached) return cached;
    const info = await inspectProject(root);
    let existing: Partial<ProjectMemory> = {};
    try {
      existing = JSON.parse(await fs.readFile(this.memoryFile(root), 'utf8'));
    } catch {}
    const memory: ProjectMemory = {
      root,
      name: info.name,
      language: info.language,
      frameworks: info.frameworks,
      packageManager: info.packageManager,
      scripts: info.scripts,
      keyFiles: info.keyFiles,
      recentTasks: Array.isArray(existing.recentTasks) ? existing.recentTasks.slice(0, 8) : [],
      decisions: Array.isArray(existing.decisions) ? existing.decisions.slice(0, 8) : [],
      updatedAt: new Date().toISOString(),
    };
    this.memoryCache.set(key, memory);
    return memory;
  }

  async recordTaskOutcome(root: string, task: { id: string; prompt: string; status: TaskStatus; changes: string[] }) {
    if (!root) return;
    const mem = await this.loadMemory(root);
    mem.recentTasks = [
      { id: task.id, prompt: task.prompt.slice(0, 120), status: task.status, changes: task.changes.slice(0, 12), ts: new Date().toISOString() },
      ...mem.recentTasks.filter(t => t.id !== task.id),
    ].slice(0, 8);
    mem.updatedAt = new Date().toISOString();
    this.memoryCache.set(this.normalizeRoot(root), mem);
    try {
      const file = this.memoryFile(root);
      await fs.mkdir(path.dirname(file), { recursive: true });
      const tmp = `${file}.${Date.now()}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(mem, null, 2), { encoding: 'utf8', mode: 0o600 });
      await fs.rename(tmp, file);
    } catch {}
  }

  formatContext(mem: ProjectMemory): string {
    const parts = [
      `Project: ${mem.name} (${mem.language}${mem.frameworks.length ? ', ' + mem.frameworks.join('/') : ''}, pkg: ${mem.packageManager})`,
      mem.scripts.length ? `Scripts: ${mem.scripts.join(', ')}` : '',
      mem.keyFiles.length ? `Key files: ${mem.keyFiles.join(', ')}` : '',
      mem.recentTasks.length
        ? `Recent tasks: ${mem.recentTasks.slice(0, 3).map(t => `[${t.status}] ${t.prompt} (${t.changes.join(', ') || 'no file changes'})`).join(' | ')}`
        : '',
    ].filter(Boolean);
    return parts.join('\n');
  }
}
