import React from 'react';
import {
  Activity,
  ArrowUp,
  Check,
  Code2,
  ExternalLink,
  File,
  FileCode2,
  Folder,
  GitBranch,
  LoaderCircle,
  RefreshCw,
  ShieldCheck,
  Square,
  Terminal,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import CodeMirror from '@uiw/react-codemirror';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { python } from '@codemirror/lang-python';
import { markdown } from '@codemirror/lang-markdown';
import { css } from '@codemirror/lang-css';
import { xml } from '@codemirror/lang-xml';
import { oneDark } from '@codemirror/theme-one-dark';
import DiffViewer from './DiffViewer';
import DirectorPanel from './DirectorPanel';
import type { DirectorConfig, DirectorEvent, DirectorRunRecord, FileChangeRecord, VerificationResult } from '../../../electron/core/contracts';

export type WorkTab = 'diff' | 'code' | 'terminal' | 'preview' | 'verification' | 'director';

const extFor = (f: string) => {
  const e = f.split('.').pop()?.toLowerCase();
  return e === 'json'
    ? json()
    : ['js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs'].includes(e || '')
      ? javascript({ typescript: ['ts', 'tsx'].includes(e || ''), jsx: ['jsx', 'tsx'].includes(e || '') })
      : e === 'py'
        ? python()
        : e === 'md'
          ? markdown()
          : e === 'css'
            ? css()
            : ['html', 'xml', 'svg'].includes(e || '')
              ? xml()
              : [];
};

type Props = {
  tab: WorkTab;
  onTabChange: (t: WorkTab) => void;
  onClose: () => void;
  project?: { id: string; name: string; path: string };
  tree: any[];
  setTree: (next: any[]) => void;
  openFiles: { path: string; content: string; dirty: boolean }[];
  setOpenFiles: React.Dispatch<React.SetStateAction<{ path: string; content: string; dirty: boolean }[]>>;
  filePath: string;
  setFilePath: (p: string) => void;
  onOpenFile: (p: string) => void;
  onSaveFile: () => void;
  diffs: FileChangeRecord[];
  gitStatus: string;
  gitDiff: string;
  onRefreshGit: () => void;
  onUndoFile: (rec: FileChangeRecord) => Promise<void>;
  onApplyFile: (rec: FileChangeRecord) => Promise<void>;
  onUndoTask?: () => Promise<void>;
  tasks: any[];
  setTasks: (next: any[]) => void;
  command: string;
  setCommand: (c: string) => void;
  onRunTerminal: () => void;
  previewUrl: string;
  setPreviewUrl: (u: string) => void;
  previewRunning: boolean;
  verification?: VerificationResult | null;
  onError: (msg: string) => void;
  directorPanelProps?: {
    run: DirectorRunRecord | null;
    events: DirectorEvent[];
    config: DirectorConfig;
    hasWorkspace: boolean;
    onStart: (prompt: string) => Promise<void>;
    onPause: (runId: string) => Promise<void>;
    onResume: (runId: string) => Promise<void>;
    onCancel: (runId: string) => Promise<void>;
    onRetryTask: (runId: string, taskId: string) => Promise<void>;
    onReassignTask: (runId: string, taskId: string, workerId: string) => Promise<void>;
    onRespondIntegration: (runId: string, approved: boolean) => Promise<void>;
    onUndoIntegration: (runId: string) => Promise<void>;
    onOpenSettings: () => void;
  };
};

export default function WorkPanel({
  tab, onTabChange, onClose, project, tree, setTree, openFiles, setOpenFiles,
  filePath, setFilePath, onOpenFile, onSaveFile, diffs, gitStatus, gitDiff,
  onRefreshGit, onUndoFile, onApplyFile, onUndoTask, tasks, setTasks, command,
  setCommand, onRunTerminal, previewUrl, setPreviewUrl, previewRunning, verification, onError,
  directorPanelProps,
}: Props) {
  const activeFile = openFiles.find(f => f.path === filePath);

  return (
    <section className="work-panel" aria-label="Workspace panel">
      <header className="work-panel-head">
        <div className="work-panel-tabs">
          <button type="button" className={tab === 'diff' ? 'active' : ''} onClick={() => onTabChange('diff')}>
            <GitBranch size={13} /> Changes {diffs.length > 0 && <i>{diffs.length}</i>}
          </button>
          <button type="button" className={tab === 'code' ? 'active' : ''} onClick={() => onTabChange('code')}>
            <Code2 size={13} /> Files
          </button>
          <button type="button" className={tab === 'terminal' ? 'active' : ''} onClick={() => onTabChange('terminal')}>
            <Terminal size={13} /> Terminal
          </button>
          <button type="button" className={tab === 'preview' ? 'active' : ''} onClick={() => onTabChange('preview')}>
            <ExternalLink size={13} /> Preview
          </button>
          <button type="button" className={tab === 'verification' ? 'active' : ''} onClick={() => onTabChange('verification')}>
            <ShieldCheck size={13} /> Verification
          </button>
          <button type="button" className={tab === 'director' ? 'active' : ''} onClick={() => onTabChange('director')}>
            <Users size={13} /> Director
          </button>
        </div>
        <button type="button" className="icon-btn" title="Close work panel" onClick={onClose}>
          <X size={15} />
        </button>
      </header>

      <div className="work-panel-body">
        {tab === 'diff' && (
          <DiffViewer
            diffs={diffs}
            projectPath={project?.path}
            gitStatus={gitStatus}
            gitDiff={gitDiff}
            onRefreshGit={onRefreshGit}
            onOpenFile={onOpenFile}
            onUndoFile={onUndoFile}
            onApplyFile={onApplyFile}
            onUndoTask={onUndoTask}
          />
        )}

        {tab === 'director' && directorPanelProps && (
          <DirectorPanel {...directorPanelProps} />
        )}

        {tab === 'code' && (
          <div className="editor-layout">
            <div className="file-tree">
              <div className="tree-heading">
                <span>EXPLORER</span>
                <button type="button" onClick={() => project && window.spark.listFiles(project.path, '.').then(setTree)}><RefreshCw size={13} /></button>
              </div>
              <div className="tree-root"><Folder size={14} />{project?.name || 'No workspace'}</div>
              {tree.map((f: any) => (
                <button
                  type="button"
                  key={f.path}
                  className={`tree-file ${f.path === filePath ? 'selected' : ''}`}
                  style={{ paddingLeft: f.directory ? 13 : 27 }}
                  onClick={() => (f.directory ? window.spark.listFiles(project?.path || '', f.path).then((children: any[]) => setTree([...tree, ...children])) : onOpenFile(f.path))}
                >
                  {f.directory ? <Folder size={13} /> : <File size={13} />}<span>{f.name}</span>
                </button>
              ))}
            </div>
            <div className="editor-main">
              <div className="editor-tabs">
                {openFiles.map(f => (
                  <button type="button" key={f.path} className={f.path === filePath ? 'active' : ''} onClick={() => setFilePath(f.path)}>
                    <FileCode2 size={13} />{f.path.split('/').pop()}{f.dirty && <i />}
                    <button type="button" className="tab-close" onClick={e => { e.stopPropagation(); setOpenFiles(openFiles.filter(x => x.path !== f.path)); if (f.path === filePath) setFilePath(''); }}>×</button>
                  </button>
                ))}
                {activeFile?.dirty && <button type="button" className="save-file" onClick={onSaveFile}>Save</button>}
              </div>
              {activeFile ? (
                <CodeMirror
                  value={activeFile.content}
                  height="100%"
                  theme={oneDark}
                  extensions={[extFor(activeFile.path)]}
                  onChange={v => setOpenFiles(old => old.map(x => (x.path === filePath ? { ...x, content: v, dirty: true } : x)))}
                  basicSetup={{ lineNumbers: true, foldGutter: true, highlightActiveLine: true, autocompletion: true }}
                />
              ) : (
                <div className="empty-panel"><FileCode2 size={27} /><p>Choose a file to open it here</p><small>Source files are read only from the selected workspace</small></div>
              )}
            </div>
          </div>
        )}

        {tab === 'terminal' && (
          <div className="terminal-layout">
            <div className="terminal-toolbar"><span><span className="terminal-dot" /> TERMINAL</span><button type="button" onClick={() => setTasks([])} title="Clear task list"><Trash2 size={13} /></button></div>
            <div className="task-list">
              {tasks.length ? tasks.map(t => (
                <div className="task-card" key={t.id}>
                  <div className="task-head">
                    <span className={`task-state ${t.status}`}>{t.status === 'running' ? <LoaderCircle className="spin" size={13} /> : t.status === 'completed' ? <Check size={13} /> : <Activity size={13} />} {t.status}</span>
                    <code>{t.command}</code>
                    <span className="task-exit">{t.exitCode === null ? '' : `exit ${t.exitCode}`}</span>
                    {t.status === 'running' && <button type="button" onClick={() => window.spark.stopTask(t.id)} title="Stop"><Square size={13} /></button>}
                  </div>
                  <pre>{t.stdout}{t.stderr && <span className="stderr">{t.stderr}</span>}{!t.stdout && !t.stderr && <span className="terminal-muted">Waiting for output…</span>}</pre>
                </div>
              )) : <div className="empty-panel"><Terminal size={25} /><p>No commands running</p><small>Commands from agent tasks show up here.</small></div>}
            </div>
            <div className="terminal-input"><span className="prompt-symbol">›</span><input value={command} onChange={e => setCommand(e.target.value)} onKeyDown={e => e.key === 'Enter' && onRunTerminal()} placeholder={project ? `Run a command in ${project.name}` : 'Attach a workspace first'} /><button type="button" onClick={onRunTerminal} disabled={!command.trim() || !project}><ArrowUp size={15} /></button></div>
          </div>
        )}

        {tab === 'preview' && (
          <div className="preview-layout">
            <div className="preview-toolbar">
              <span><span className={previewRunning ? 'live-dot' : 'stopped-dot'} />{previewRunning ? ' RUNNING' : ' PREVIEW'}</span>
              <div className="url-field"><ExternalLink size={13} /><input value={previewUrl} onChange={e => setPreviewUrl(e.target.value)} /><button type="button" onClick={() => { window.spark.openPreview(previewUrl).then(() => { const frame = document.getElementById('preview-frame') as HTMLIFrameElement | null; if (frame) frame.src = previewUrl; }).catch((e: any) => onError(e.message)); }}><RefreshCw size={13} /></button></div>
              <button type="button" className="icon-btn" onClick={() => window.spark.openPreview(previewUrl).then((u: string) => window.open(u, '_blank'))}><ExternalLink size={14} /></button>
            </div>
            {project ? <iframe id="preview-frame" title="Localhost preview" src={previewUrl} /> : <div className="empty-panel"><ExternalLink size={25} /><p>Attach a workspace to start</p></div>}
          </div>
        )}

        {tab === 'verification' && (
          <div className="diff-layout">
            <div className="diff-heading">
              <div>
                <h2>Verification</h2>
                <p>{verification ? `${verification.status.replaceAll('_', ' ')} · ${verification.reason}` : 'Verification checks run after coding tasks.'}</p>
              </div>
            </div>
            {verification?.checks?.length ? (
              <div className="task-list">
                {verification.checks.map((chk, idx) => (
                  <div className="task-card" key={idx}>
                    <div className="task-head">
                      <span className={`task-state ${chk.status === 'PASS' ? 'completed' : 'failed'}`}>
                        {chk.status === 'PASS' ? <Check size={13} /> : <Activity size={13} />} {chk.status}
                      </span>
                      <code>{chk.command}</code>
                      <span className="task-exit">exit {chk.exitCode ?? '?'} · {(chk.durationMs / 1000).toFixed(1)}s</span>
                    </div>
                    {chk.outputTail && <pre>{chk.outputTail}</pre>}
                  </div>
                ))}
              </div>
            ) : (
              <div className="empty-panel">
                <ShieldCheck size={25} />
                <p>{verification ? verification.status.replaceAll('_', ' ') : 'No verification run yet'}</p>
                <small>{verification?.reason || 'Automated checks appear here when the agent verifies changes.'}</small>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
