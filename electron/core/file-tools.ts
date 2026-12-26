// Targeted file tools for the agent. Pure fs, path-checked, friendly errors.
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { checkedPath, isSensitivePath } from '../permissions';

export const MAX_READ_BYTES = 1_000_000;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.venv', '__pycache__', 'target', 'release', 'dist-electron']);

export async function readRange(root: string, rel: string, startLine?: number, endLine?: number): Promise<string> {
  if (isSensitivePath(rel)) throw new Error('That file holds credentials, so Spark will not read it.');
  const p = await checkedPath(root, rel);
  const st = await fs.stat(p).catch(() => null);
  if (!st) throw new Error(`The file "${rel}" does not exist. Use list_files to see what is there.`);
  if (st.isDirectory()) throw new Error(`"${rel}" is a folder, not a file. Use list_files.`);
  if (st.size > MAX_READ_BYTES && startLine === undefined) throw new Error(`"${rel}" is larger than 1 MB. Read part of it with start_line and end_line.`);
  const lines = (await fs.readFile(p, 'utf8')).split(/\r?\n/);
  const from = Math.max(1, Math.floor(startLine || 1));
  const to = Math.min(lines.length, Math.floor(endLine || (startLine ? from + 399 : lines.length)));
  if (from > lines.length) throw new Error(`"${rel}" has only ${lines.length} lines.`);
  const body = lines.slice(from - 1, to).map((l, i) => `${from + i}\t${l}`).join('\n');
  const more = to < lines.length ? `\n[… ${lines.length - to} more lines; call read_file again with start_line=${to + 1}]` : '';
  return `${rel} (lines ${from}-${to} of ${lines.length})\n${body}${more}`;
}

export async function listTree(root: string, rel = '.', opts: { recursive?: boolean; maxEntries?: number } = {}) {
  const max = opts.maxEntries ?? 400;
  const out: { path: string; directory: boolean }[] = [];
  async function walk(dir: string, depth: number) {
    if (out.length >= max) return;
    let entries: import('node:fs').Dirent[];
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    for (const e of entries) {
      if (out.length >= max) return;
      if (SKIP_DIRS.has(e.name)) continue;
      const abs = path.join(dir, e.name);
      out.push({ path: path.relative(root, abs).replaceAll('\\', '/'), directory: e.isDirectory() });
      if (opts.recursive && e.isDirectory() && depth < 6) await walk(abs, depth + 1);
    }
  }
  await walk(await checkedPath(root, rel), 0);
  return { entries: out, truncated: out.length >= max };
}

export type EditResult = { before: string; after: string; replacements: number };

/** Replace an exact snippet. Fails with an actionable message instead of guessing. */
export async function applyEdit(root: string, rel: string, oldText: string, newText: string, replaceAll = false): Promise<EditResult> {
  if (isSensitivePath(rel)) throw new Error('That file holds credentials, so Spark will not change it.');
  if (typeof oldText !== 'string' || oldText === '') throw new Error('old_text is empty. To create a new file use write_file; to change a file, give the exact text to replace.');
  if (oldText === newText) throw new Error('old_text and new_text are identical, so nothing would change.');
  const p = await checkedPath(root, rel);
  let before: string;
  try { before = await fs.readFile(p, 'utf8'); } catch { throw new Error(`The file "${rel}" does not exist. Use write_file to create it.`); }
  const normalized = before.includes('\r\n') && !oldText.includes('\r\n');
  const hay = normalized ? before.replace(/\r\n/g, '\n') : before;
  const count = hay.split(oldText).length - 1;
  if (count === 0) throw new Error(`old_text was not found in "${rel}". Read the file again (read_file) and copy the text exactly, including spaces and indentation.`);
  if (count > 1 && !replaceAll) throw new Error(`old_text appears ${count} times in "${rel}". Include more surrounding lines so it matches once, or set replace_all to true.`);
  let after = replaceAll ? hay.split(oldText).join(newText) : hay.replace(oldText, () => newText);
  if (normalized) after = after.replace(/\n/g, '\r\n');
  await fs.writeFile(p, after, 'utf8');
  return { before, after, replacements: replaceAll ? count : 1 };
}
