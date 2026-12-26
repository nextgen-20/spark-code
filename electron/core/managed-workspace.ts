// Managed project folders: lets "New project -> describe task" work without picking a folder first.
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';

export function sanitizeProjectName(raw: string): string {
  const name = String(raw || '').trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/[. ]+$/, '').slice(0, 64);
  if (!name) throw new Error('Enter a project name.');
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name)) throw new Error('That name is reserved on Windows.');
  return name;
}

/** "Create a simple calculator for me" -> "Simple Calculator". */
export function projectNameFromPrompt(prompt: string): string {
  const stop = new Set(['a', 'an', 'the', 'me', 'for', 'my', 'please', 'simple', 'basic', 'new', 'create', 'build', 'make', 'generate', 'develop', 'write', 'code', 'set', 'up', 'start', 'i', 'want', 'need', 'to', 'can', 'you', 'using', 'with', 'in', 'and', 'of']);
  const words = String(prompt || '').toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/).filter(Boolean);
  const kept = words.filter(w => !stop.has(w)).slice(0, 3);
  const base = kept.length ? kept : ['project'];
  return base.map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
}

export async function createManagedWorkspace(baseDir: string, rawName: string) {
  const name = sanitizeProjectName(rawName);
  await fs.mkdir(baseDir, { recursive: true });
  let folder = path.join(baseDir, name);
  let suffix = 2;
  for (;;) {
    try { await fs.mkdir(folder); break; } catch (e: any) {
      if (e.code !== 'EEXIST') throw e;
      folder = path.join(baseDir, `${name} ${suffix++}`);
    }
  }
  return { id: randomUUID(), name: path.basename(folder), path: folder };
}

/** If the user asked to build something but no folder is open, create a managed one. */
export async function prepareWorkspace(input: { root?: string; prompt: string; baseDir: string }, wantsBuild: (p: string) => boolean) {
  if (String(input.root || '').trim() || !wantsBuild(input.prompt)) return { root: String(input.root || ''), project: null as null | { id: string; name: string; path: string } };
  const project = await createManagedWorkspace(input.baseDir, projectNameFromPrompt(input.prompt));
  return { root: project.path, project };
}
