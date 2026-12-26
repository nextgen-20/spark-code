// Safe command execution for the agent: timeout, output cap, process-tree kill,
// secret-free environment and redaction. Electron-free so it is unit-testable.
import { spawn, type ChildProcess } from 'node:child_process';

export type RunResult = {
  command: string;
  cwd: string;
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
  aborted: boolean;
  truncated: boolean;
  durationMs: number;
};

const SECRET_ENV_RE = /(?:api[_-]?key|secret|token|passw(?:or)?d|credential|private[_-]?key)/i;

/** Environment for child processes: never hand app/provider secrets to project code. */
export function scrubEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) {
    if (SECRET_ENV_RE.test(k) || /^SPARK_/i.test(k) || /^ELECTRON_/i.test(k)) continue;
    out[k] = v;
  }
  return out;
}

const SECRET_TEXT_RES: RegExp[] = [
  /AIza[0-9A-Za-z_-]{30,}/g,
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\bgsk_[A-Za-z0-9]{20,}/g,
  /\bghp_[A-Za-z0-9]{20,}/g,
  /(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi,
  /((?:api[_-]?key|secret|token|password)["'\s:=]+)[A-Za-z0-9._~+/=-]{12,}/gi,
];
export function redactSecrets(text: string): string {
  let out = String(text ?? '');
  for (const re of SECRET_TEXT_RES) out = out.replace(re, (m, p1) => (typeof p1 === 'string' && p1 ? `${p1}[redacted]` : '[redacted]'));
  return out;
}

export function killTree(child: ChildProcess) {
  const pid = child.pid;
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill());
    } else {
      try { process.kill(-pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
    }
  } catch { try { child.kill(); } catch { /* already gone */ } }
}

/** Keeps the first `head` chars and the last `tail` chars of a stream. */
export class CappedText {
  private head = '';
  private tail = '';
  private dropped = 0;
  constructor(private readonly headMax = 20_000, private readonly tailMax = 60_000) {}
  push(chunk: string) {
    if (this.head.length < this.headMax) {
      const room = this.headMax - this.head.length;
      this.head += chunk.slice(0, room);
      chunk = chunk.slice(room);
    }
    if (!chunk) return;
    this.tail += chunk;
    if (this.tail.length > this.tailMax) {
      this.dropped += this.tail.length - this.tailMax;
      this.tail = this.tail.slice(-this.tailMax);
    }
  }
  get truncated() { return this.dropped > 0; }
  toString() { return this.dropped ? `${this.head}\n…[${this.dropped} characters of output omitted]…\n${this.tail}` : this.head + this.tail; }
}

export const DEFAULT_TIMEOUT_MS = 120_000;
export const INSTALL_TIMEOUT_MS = 600_000;
export const isInstallCommand = (cmd: string) => /\b(?:npm|pnpm|yarn|bun)\s+(?:i|install|add|ci)\b|\bpip3?\s+install\b|\bcargo\s+(?:add|install|fetch)\b|\bgo\s+(?:get|mod\s+download)\b|\bcomposer\s+(?:install|require)\b/i.test(cmd);

export function runCommand(opts: {
  command: string;
  cwd: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  onOutput?: (stream: 'stdout' | 'stderr', text: string) => void;
  onChild?: (child: ChildProcess) => void;
  env?: NodeJS.ProcessEnv;
}): Promise<RunResult> {
  const { command, cwd } = opts;
  const timeoutMs = opts.timeoutMs ?? (isInstallCommand(command) ? INSTALL_TIMEOUT_MS : DEFAULT_TIMEOUT_MS);
  const started = Date.now();
  return new Promise(resolve => {
    const out = new CappedText();
    const err = new CappedText();
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let child: ChildProcess;
    try {
      child = spawn(command, { cwd, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', env: opts.env ?? scrubEnv() });
    } catch (e: any) {
      resolve({ command, cwd, stdout: '', stderr: String(e?.message || e), exitCode: 1, timedOut: false, aborted: false, truncated: false, durationMs: 0 });
      return;
    }
    opts.onChild?.(child);
    const finish = (code: number | null, extraErr = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      if (extraErr) err.push(extraErr);
      resolve({
        command, cwd,
        stdout: redactSecrets(out.toString()),
        stderr: redactSecrets(err.toString()),
        exitCode: timedOut ? 124 : aborted ? 130 : (code ?? 1),
        timedOut, aborted,
        truncated: out.truncated || err.truncated,
        durationMs: Date.now() - started,
      });
    };
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs);
    const onAbort = () => { aborted = true; killTree(child); };
    if (opts.signal?.aborted) onAbort(); else opts.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout?.on('data', d => { const t = d.toString(); out.push(t); opts.onOutput?.('stdout', redactSecrets(t)); });
    child.stderr?.on('data', d => { const t = d.toString(); err.push(t); opts.onOutput?.('stderr', redactSecrets(t)); });
    child.on('error', e => finish(1, String(e?.message || e)));
    child.on('close', code => finish(code));
  });
}
