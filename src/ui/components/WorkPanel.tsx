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
import sparkMark from '../../../assets/brand/spark-mark-64.png';
import DiffViewer from './DiffViewer';
import DirectorPanel from './DirectorPanel';
import type { DirectorConfig, DirectorEvent, DirectorRunRecord, FileChangeRecord, VerificationResult } from '../../../electron/core/contracts';

export type WorkTab = 'diff' | 'code' | 'preview' | 'verification' | 'director';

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
  theme: 'dark' | 'light';
  project?: { id: string; name: string; path: string };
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
  tab, onTabChange, theme, project, openFiles, setOpenFiles,
  filePath, setFilePath, onOpenFile, onSaveFile, diffs, gitStatus, gitDiff,
  onRefreshGit, onUndoFile, onApplyFile, onUndoTask, previewUrl, setPreviewUrl, previewRunning, verification, onError,
  directorPanelProps,
}: Props) {
  const activeFile = openFiles.find(f => f.path === filePath);
  const closeFile = (path: string) => {
    const f = openFiles.find(x => x.path === path);
    if (f?.dirty && !window.confirm(`${path.split('/').pop()} has unsaved changes. Close without saving?`)) return;
    const remaining = openFiles.filter(x => x.path !== path);
    setOpenFiles(remaining);
    if (path === filePath) setFilePath(remaining[remaining.length - 1]?.path || '');
  };

  return (
    <section className="work-panel" aria-label="Editor area">
      <header className="editor-strip" role="tablist">
        <div className="file-tabs">
          {openFiles.map(f => {
            const active = tab === 'code' && f.path === filePath;
            return (
              <div key={f.path} role="tab" aria-selected={active} className={`ftab ${active ? 'active' : ''}`} title={f.path}>
                <button type="button" className="ftab-main" onClick={() => { setFilePath(f.path); onTabChange('code'); }}>
                  <FileCode2 size={13} /><span>{f.path.split('/').pop()}</span>{f.dirty && <i aria-label="Unsaved changes" />}
                </button>
                <button type="button" className="ftab-close" aria-label={`Close ${f.path.split('/').pop()}`} onClick={() => closeFile(f.path)}><X size={12} /></button>
              </div>
            );
          })}
        </div>
        <div className="view-tabs">
          <button type="button" role="tab" aria-selected={tab === 'code'} className={tab === 'code' ? 'active' : ''} onClick={() => onTabChange('code')}><Code2 size={13} /> Editor</button>
          <button type="button" role="tab" aria-selected={tab === 'diff'} className={tab === 'diff' ? 'active' : ''} onClick={() => onTabChange('diff')}><GitBranch size={13} /> Changes{diffs.length > 0 && <b>{diffs.length}</b>}</button>
          <button type="button" role="tab" aria-selected={tab === 'preview'} className={tab === 'preview' ? 'active' : ''} onClick={() => onTabChange('preview')}><ExternalLink size={13} /> Preview</button>
          <button type="button" role="tab" aria-selected={tab === 'verification'} className={tab === 'verification' ? 'active' : ''} onClick={() => onTabChange('verification')}><ShieldCheck size={13} /> Verify</button>
          <button type="button" role="tab" aria-selected={tab === 'director'} className={tab === 'director' ? 'active' : ''} onClick={() => onTabChange('director')}><Users size={13} /> Director</button>
        </div>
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
          <div className="editor-main">
            {activeFile ? (
              <>
                <div className="crumb-bar">
                  <div className="crumbs-path">{activeFile.path.split('/').map((seg, i, arr) => <React.Fragment key={i}>{i > 0 && <span className="sep">/</span>}<span className={i === arr.length - 1 ? 'leaf' : ''}>{seg}</span></React.Fragment>)}</div>
                  {activeFile.dirty ? <button type="button" className="secondary-btn sm" onClick={onSaveFile}>Save <kbd>Ctrl S</kbd></button> : <span className="saved-note"><Check size={12} /> Saved</span>}
                </div>
                <CodeMirror
                  key={activeFile.path}
                  className="cm-host"
                  value={activeFile.content}
                  height="100%"
                  theme={theme === 'dark' ? oneDark : 'light'}
                  extensions={[extFor(activeFile.path)]}
                  onChange={v => setOpenFiles(old => old.map(x => (x.path === filePath ? { ...x, content: v, dirty: true } : x)))}
                  basicSetup={{ lineNumbers: true, foldGutter: true, highlightActiveLine: true, autocompletion: true }}
                />
              </>
            ) : (
              <div className="editor-empty">
                <img src={sparkMark} alt="" />
                <h2>{project ? project.name : 'Spark Code'}</h2>
                {project ? (
                  <>
                    <p>Open a file from the Explorer, or ask Spark to make changes in the AI panel.</p>
                    <ul className="key-hints">
                      <li><span>Command palette</span><kbd>Ctrl K</kbd></li>
                      <li><span>Focus AI panel</span><kbd>Ctrl L</kbd></li>
                      <li><span>Toggle terminal</span><kbd>Ctrl `</kbd></li>
                      <li><span>Search files</span><kbd>Ctrl Shift F</kbd></li>
                    </ul>
                  </>
                ) : <p>Open a folder to start working with files, or just chat in the AI panel.</p>}
              </div>
            )}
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
