import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { ArrowUp, FileCode2, FolderOpen, Plus, Square, X } from 'lucide-react';
import ModelPicker from './ModelPicker';

export type ComposerHandle = { focus: () => void };

type Props = {
  project?: { id: string; name: string; path: string };
  prompt: string;
  setPrompt: (val: string) => void;
  isBusy: boolean;
  selectedModel: string;
  selectableModels: string[];
  onSelectModel: (model: string) => void;
  onSend: () => void;
  onStop: () => void;
  onAttachWorkspace: () => void;
  onNewProject: () => void;
  onDetachWorkspace: () => void;
  providerMode: string;
  connection: 'checking' | 'connected' | 'disconnected';
  hasModels: boolean;
  activeFile: string;
  attachActiveFile: boolean;
  setAttachActiveFile: (v: boolean) => void;
  /** 'large' for a brand-new chat, 'compact' once a conversation exists. */
  size?: 'large' | 'compact';
};

const Composer = forwardRef<ComposerHandle, Props>(function Composer({
  project, prompt, setPrompt, isBusy, selectedModel, selectableModels,
  onSelectModel, onSend, onStop, onAttachWorkspace, onNewProject, onDetachWorkspace,
  providerMode, connection, hasModels, activeFile, attachActiveFile, setAttachActiveFile, size = 'compact',
}, ref) {
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  useImperativeHandle(ref, () => ({ focus: () => composerRef.current?.focus() }));

  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, size === 'large' ? 320 : 180)}px`;
  }, [prompt, size]);

  return (
    <div className={`composer-zone ${size === 'large' ? 'is-large' : 'is-compact'}`}>
      <div className="composer">
        <div className="context-row" aria-label="Context">
          <button type="button" className={`ctx-chip ${project ? '' : 'warn'}`} onClick={onAttachWorkspace} title={project?.path || 'Open a folder so the agent can work on files'}>
            <FolderOpen size={12} /> {project?.name || 'No folder'}
          </button>
          {project && activeFile && (
            <button type="button" className={`ctx-chip ${attachActiveFile ? 'on' : ''}`} aria-pressed={attachActiveFile} onClick={() => setAttachActiveFile(!attachActiveFile)} title="Tell the agent which file you have open">
              <FileCode2 size={12} /> {activeFile.split('/').pop()}
              {attachActiveFile ? <X size={11} /> : <Plus size={11} />}
            </button>
          )}
          <span className="ctx-mode">{project ? 'Agent' : 'Chat'}</span>
        </div>

        <textarea
          ref={composerRef}
          value={prompt}
          onChange={e => setPrompt(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              onSend();
            }
          }}
          placeholder={project ? `Ask Spark to work in ${project.name}…` : 'Ask anything, or open a folder to let Spark edit code'}
          aria-label="Message Spark Code"
          rows={size === 'large' ? 4 : 1}
        />

        <div className="composer-foot">
          <div className="composer-left">
            <div className="plus-wrap">
              <button type="button" className="icon-btn" title="Workspace options" aria-label="Workspace options" aria-expanded={plusMenuOpen} onClick={() => setPlusMenuOpen(o => !o)}>
                <Plus size={15} />
              </button>
              {plusMenuOpen && (
                <div className="plus-menu" role="menu" onMouseLeave={() => setPlusMenuOpen(false)}>
                  <button type="button" role="menuitem" onClick={() => { setPlusMenuOpen(false); onAttachWorkspace(); }}><FolderOpen size={13} /> Open folder…</button>
                  <button type="button" role="menuitem" onClick={() => { setPlusMenuOpen(false); onNewProject(); }}><Plus size={13} /> New project…</button>
                  {project && <button type="button" role="menuitem" onClick={() => { setPlusMenuOpen(false); onDetachWorkspace(); }}><X size={13} /> Close folder</button>}
                </div>
              )}
            </div>
            <ModelPicker value={selectedModel} models={selectableModels} onChange={onSelectModel} connection={connection} mode={providerMode} hasModels={hasModels} />
          </div>
          <div className="composer-right">
            <span className="composer-keys"><kbd>Enter</kbd> send</span>
            <button type="button" className={`send-btn ${isBusy ? 'stop' : ''}`} onClick={isBusy ? onStop : onSend} disabled={!prompt.trim() && !isBusy} title={isBusy ? 'Stop' : 'Send'} aria-label={isBusy ? 'Stop' : 'Send'}>
              {isBusy ? <Square size={12} /> : <ArrowUp size={15} />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
});

export default Composer;
