// Process titles shown beside the SPARK mark. Every title is derived from a REAL engine event;
// nothing is driven by timers. When no operation is known to be running the title is "Thinking",
// which is accurate: Spark is waiting on the model.
import { INVESTIGATE_RE } from './router';

export const TITLE = {
  thinking: 'Thinking',
  understanding: 'Understanding your request',
  exploring: 'Exploring project files',
  investigating: 'Investigating the issue',
  updating: 'Updating files',
  installing: 'Installing dependencies',
  checks: 'Running checks',
  fixing: 'Fixing an issue',
  preview: 'Preparing live preview',
  approval: 'Waiting for your approval',
  done: 'Done',
  failed: 'Something needs attention',
  stopped: 'Stopped',
} as const;

const INSTALL_RE = /\b(?:npm|pnpm|yarn|bun)\s+(?:i|install|add|ci)\b|\bpip3?\s+install\b|\bcargo\s+add\b/i;
const CHECK_RE = /\b(?:test|tests|lint|build|tsc|typecheck|check|pytest|jest|vitest|mocha|verify)\b/i;

export const isInvestigationPrompt = (prompt: string) => INVESTIGATE_RE.test(String(prompt || ''));

export function titleForTool(tool: string, args: any, investigating: boolean): string {
  switch (tool) {
    case 'list_files': case 'read_file': case 'search_files': case 'git_status':
      return investigating ? TITLE.investigating : TITLE.exploring;
    case 'edit_file': case 'write_file': return TITLE.updating;
    case 'start_dev_server': return TITLE.preview;
    case 'run_command': {
      const c = String(args?.command || '');
      return INSTALL_RE.test(c) ? TITLE.installing : CHECK_RE.test(c) ? TITLE.checks : 'Running a command';
    }
    default: return TITLE.thinking;
  }
}

/** The title an engine event implies, or null when the event does not change what Spark is doing. */
export function titleForEvent(ev: { type: string; payload?: any }, ctx: { investigating: boolean }): string | null {
  const p = ev.payload || {};
  switch (ev.type) {
    case 'task.created': return TITLE.understanding;
    case 'agent.stage_started': {
      const st = String(p.stage || '');
      if (/^Reading project context/i.test(st)) return TITLE.understanding;
      if (/^Verification/i.test(st)) return TITLE.checks;
      if (/^Fixing/i.test(st)) return TITLE.fixing;
      return TITLE.thinking;
    }
    case 'tool.started': return titleForTool(String(p.tool || ''), p.args, ctx.investigating);
    case 'tool.completed': case 'tool.failed': return TITLE.thinking;
    case 'verification.started': return TITLE.checks;
    case 'task.state_changed': {
      const to = String(p.to || '');
      if (to === 'waiting_for_approval') return TITLE.approval;
      if (to === 'completed') return TITLE.done;
      if (to === 'failed') return TITLE.failed;
      if (to === 'cancelled' || to === 'interrupted') return TITLE.stopped;
      if (to === 'running') return TITLE.thinking;
      return null;
    }
    default: return null;
  }
}

/**
 * Step label recorded on the task for a REAL tool call. Steps are only ever created from calls
 * that happen, so a run that never edits can never show "Editing files".
 */
export function stepForTool(tool: string, args: any): string {
  const a = args && typeof args === 'object' ? args : {};
  switch (tool) {
    case 'list_files': case 'read_file': case 'git_status': return 'Reading project files';
    case 'search_files': return 'Searching the project';
    case 'edit_file': case 'write_file': return 'Editing files';
    case 'start_dev_server': return 'Starting preview';
    case 'run_command': {
      const c = String(a.command || '').trim();
      if (INSTALL_RE.test(c)) return 'Installing dependencies';
      if (CHECK_RE.test(c)) return 'Running checks';
      return `Running ${c.length > 48 ? c.slice(0, 48) + '…' : c}`;
    }
    default: return `Using ${tool.replace(/_/g, ' ')}`;
  }
}
