// The agent's tool executor, separated from Electron so the real thing can be tested.
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { checkedPath, isSensitivePath } from '../permissions';
import { lineStats } from '../change-manager';
import type { FileChangeRecord } from './contracts';
import type { ToolExecutor } from './task-manager';
import { runCommand } from './command-runner';
import { applyEdit, listTree, readRange } from './file-tools';
import { BROWSE_TOOL, formatSnapshot, validateBrowseUrl, type PageReader } from './browser-tool';

export const TOOL_DEFINITIONS=[
{type:'function',function:{name:'list_files',description:'List files and folders in the project. Set recursive to see the whole tree (skips node_modules, .git, dist).',parameters:{type:'object',properties:{path:{type:'string',description:'Relative folder, default .'},recursive:{type:'boolean'}},required:[]}}},
{type:'function',function:{name:'read_file',description:'Read a text file with line numbers. For big files pass start_line and end_line.',parameters:{type:'object',properties:{path:{type:'string'},start_line:{type:'number'},end_line:{type:'number'}},required:['path']}}},
{type:'function',function:{name:'search_files',description:'Search text in project files.',parameters:{type:'object',properties:{query:{type:'string'}},required:['query']}}},
{type:'function',function:{name:'edit_file',description:'Change an existing file by replacing an exact snippet. Preferred over write_file for any change to an existing file. old_text must match exactly once (include surrounding lines), or set replace_all.',parameters:{type:'object',properties:{path:{type:'string'},old_text:{type:'string'},new_text:{type:'string'},replace_all:{type:'boolean'}},required:['path','old_text','new_text']}}},
{type:'function',function:{name:'write_file',description:'Create a new file, or fully replace a file. Use edit_file for small changes to existing files.',parameters:{type:'object',properties:{path:{type:'string'},content:{type:'string'}},required:['path','content']}}},
{type:'function',function:{name:'run_command',description:'Run a command in the project folder (install, build, test, git). Times out after 2 minutes (10 for installs). Output is trimmed. Read the exit code and output before claiming success.',parameters:{type:'object',properties:{command:{type:'string'}},required:['command']}}},
{type:'function',function:{name:'start_dev_server',description:'Start a long-running dev server in the background. Spark detects the localhost URL and shows it in Preview.',parameters:{type:'object',properties:{command:{type:'string'}},required:['command']}}},
{type:'function',function:{name:'get_task_output',description:'Inspect output and status of a background task.',parameters:{type:'object',properties:{taskId:{type:'string'}},required:['taskId']}}},
{type:'function',function:{name:'git_status',description:'Get current git status and diff summary.',parameters:{type:'object',properties:{},required:[]}}},
BROWSE_TOOL];

export type ToolDeps = {
  recordChange: (taskId: string, change: FileChangeRecord) => void;
  search: (root: string, query: string) => Promise<unknown>;
  git: (root: string, args: string) => Promise<{ stdout: string }>;
  startBackground: (command: string, cwd: string, chatId?: string) => unknown;
  getBackground: (id: string) => unknown | undefined;
  /** Built-in browser. When absent the browse_page tool reports that it is unavailable. */
  readPage?: PageReader;
};

export function createToolExecutor(deps: ToolDeps): ToolExecutor {
  return async ({
  abortSignal, name, args, root, chatId, taskId, capabilities, allowedTools, dirtyFiles,
  onCommandStart, onCommandOutput, onCommandComplete, onFileChanged, registerProcess, unregisterProcess,
}) => {
  if (typeof root !== 'string' || !root.trim() || !path.isAbsolute(root)) {
    return 'No workspace folder is selected. Ask the user to select a workspace folder first.';
  }
  if (!allowedTools.has(name)) return `Tool ${name} is not permitted for this request.`;
  if (name === 'list_files') {
    if (!capabilities['filesystem.read']) return 'filesystem.read is not permitted.';
    return JSON.stringify(await listTree(root, args.path || '.', { recursive: !!args.recursive }));
  }
  if (name === 'read_file') {
    if (!capabilities['filesystem.read']) return 'filesystem.read is not permitted.';
    return await readRange(root, String(args.path || ''), args.start_line, args.end_line);
  }
  if (name === 'search_files') {
    if (!capabilities['filesystem.read']) return 'filesystem.read is not permitted.';
    return JSON.stringify(await deps.search(root, String(args.query || '')));
  }
  if (name === 'edit_file') {
    if (!capabilities['filesystem.write']) return 'filesystem.write is not permitted for this request.';
    const rel = String(args.path || '');
    const normRel = rel.replaceAll('\\', '/').replace(/^\.\//, '');
    const res = await applyEdit(root, rel, String(args.old_text ?? ''), String(args.new_text ?? ''), !!args.replace_all);
    const stats = lineStats(res.before, res.after);
    deps.recordChange(taskId, { path: normRel, before: res.before, after: res.after, existed: true, ...stats, hadUserChanges: dirtyFiles.has(normRel) });
    onFileChanged(normRel, stats.addedLines, stats.removedLines);
    return `Edited ${rel} (${res.replacements} replacement${res.replacements === 1 ? '' : 's'}, +${stats.addedLines}/-${stats.removedLines})`;
  }
  if (name === 'write_file') {
    if (!capabilities['filesystem.write']) return 'filesystem.write is not permitted for this request.';
    const rel = String(args.path || '');
    if (isSensitivePath(rel)) return 'Blocked: sensitive/credential file cannot be modified.';
    const dest = await checkedPath(root, rel);
    let before = '';
    let existed = false;
    try { before = await fs.readFile(dest, 'utf8'); existed = true; } catch {}
    const after = String(args.content ?? '');
    const stats = lineStats(before, after);
    const normRel = rel.replaceAll('\\', '/').replace(/^\.\//, '');
    deps.recordChange(taskId, { path: normRel, before, after, existed, ...stats, hadUserChanges: dirtyFiles.has(normRel) });
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, after, 'utf8');
    onFileChanged(normRel, stats.addedLines, stats.removedLines);
    return `Updated ${rel} (+${stats.addedLines}/-${stats.removedLines})`;
  }
  if (name === 'git_status') {
    if (!capabilities['git.read']) return 'git.read is not permitted.';
    const [s, d] = await Promise.all([deps.git(root, 'status --short --branch'), deps.git(root, 'diff --no-ext-diff')]);
    return JSON.stringify({ status: s.stdout, diff: d.stdout.slice(0, 18000) });
  }
  if (name === 'run_command' || name === 'start_dev_server') {
    if (!capabilities['terminal.execute']) return 'terminal.execute is not permitted for this request.';
    const cmd = String(args.command || '');
    if (name === 'start_dev_server') return JSON.stringify(deps.startBackground(cmd, root, chatId));
    const commandId = randomUUID();
    onCommandStart(commandId, cmd);
    const result = await runCommand({
      command: cmd, cwd: root, signal: abortSignal,
      onChild: c => { registerProcess(c as any); c.once('close', () => unregisterProcess(c as any)); },
      onOutput: (stream, text) => onCommandOutput(commandId, stream, text),
    });
    onCommandComplete(commandId, result.exitCode, result.durationMs);
    const note = result.timedOut ? 'The command was stopped because it ran too long.' : result.aborted ? 'The command was stopped by the user.' : result.exitCode === 0 ? '' : `The command FAILED with exit code ${result.exitCode}.`;
    return JSON.stringify({ ...result, ...(note ? { note } : {}), success: result.exitCode === 0 });
  }
  if (name === 'browse_page') {
    if (!capabilities.network) return 'network is not permitted for this request.';
    if (!deps.readPage) return 'The built-in browser is not available in this build.';
    try {
      const url = validateBrowseUrl(String(args.url || ''));
      return formatSnapshot(await deps.readPage(url.toString(), abortSignal));
    } catch (e: any) {
      return `Could not read that page: ${e?.message || 'unknown error'}`;
    }
  }
  if (name === 'get_task_output') {
    const t = deps.getBackground(String(args.taskId));
    return t ? JSON.stringify(t) : 'Task not found.';
  }
  return 'Unknown tool';
};
}
