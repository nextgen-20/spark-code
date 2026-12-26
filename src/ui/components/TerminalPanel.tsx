import React from 'react';
import { Activity, Check, LoaderCircle, Square, Terminal, Trash2, X } from 'lucide-react';

type Props = {
  project?: { name: string; path: string };
  tasks: any[];
  setTasks: (next: any[]) => void;
  command: string;
  setCommand: (c: string) => void;
  onRun: () => void;
  onClose: () => void;
};

export default function TerminalPanel({ project, tasks, setTasks, command, setCommand, onRun, onClose }: Props) {
  const running = tasks.filter(t => t.status === 'running').length;
  return (
    <section className="terminal-dock" aria-label="Terminal">
      <header className="dock-head">
        <div className="dock-title"><Terminal size={13} /> Terminal {running > 0 && <span className="count">{running} running</span>}</div>
        <div className="dock-actions">
          <button type="button" className="icon-btn" onClick={() => setTasks([])} title="Clear output" aria-label="Clear terminal output"><Trash2 size={13} /></button>
          <button type="button" className="icon-btn" onClick={onClose} title="Hide terminal (Ctrl+`)" aria-label="Hide terminal"><X size={14} /></button>
        </div>
      </header>
      <div className="term-scroll">
        {tasks.length ? tasks.map(t => (
          <div className="term-block" key={t.id}>
            <div className="term-cmd">
              <span className={`term-state ${t.status}`}>{t.status === 'running' ? <LoaderCircle className="spin" size={12} /> : t.status === 'completed' ? <Check size={12} /> : <Activity size={12} />}</span>
              <code>{t.command}</code>
              <span className="term-meta">{t.exitCode === null || t.exitCode === undefined ? t.status : `exit ${t.exitCode}`}</span>
              {t.status === 'running' && <button type="button" className="icon-btn" onClick={() => window.spark.stopTask(t.id)} title="Stop process" aria-label="Stop process"><Square size={12} /></button>}
            </div>
            <pre>{t.stdout}{t.stderr && <span className="stderr">{t.stderr}</span>}{!t.stdout && !t.stderr && <span className="term-muted">Waiting for output…</span>}</pre>
          </div>
        )) : (
          <div className="term-empty">{project ? 'No commands yet. Run one below, or let the agent run commands for you.' : 'Open a folder to run commands in it.'}</div>
        )}
      </div>
      <div className="term-input">
        <span className="prompt-symbol">›</span>
        <input
          value={command}
          disabled={!project}
          onChange={e => setCommand(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && onRun()}
          placeholder={project ? `Run a command in ${project.name}` : 'No workspace open'}
          aria-label="Terminal command"
          spellCheck={false}
        />
      </div>
    </section>
  );
}
