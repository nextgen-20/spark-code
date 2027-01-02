import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { ArrowUp, FileCode2, FolderOpen, Hand, Plus, Square, Zap, X } from 'lucide-react';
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
  onConnectModels?: () => void;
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
  askBeforeEdits: boolean;
  onToggleAskBeforeEdits: () => void;
  enterToSend: boolean;
  variant?: 'home' | 'panel';
};

const Composer = forwardRef<ComposerHandle, Props>(function Composer({
  project, prompt, setPrompt, isBusy, selectedModel, selectableModels,
  onSelectModel, onConnectModels, onSend, onStop, onAttachWorkspace, onNewProject, onDetachWorkspace,
  providerMode, connection, hasModels, activeFile, attachActiveFile, setAttachActiveFile,
  askBeforeEdits, onToggleAskBeforeEdits, enterToSend, variant = 'panel',
}, ref) {
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  useImperativeHandle(ref, () => ({ focus: () => composerRef.current?.focus() }));

  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [prompt]);

  return (
    <div className={`composer-zone ${variant === 'home' ? 'home-variant' : ''}`}>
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
            const sendKey = enterToSend ? (e.key === 'Enter' && !e.shiftKey) : (e.key === 'Enter' && (e.ctrlKey || e.metaKey));
            if (sendKey) {
              e.preventDefault();
              onSend();
            }
          }}
          placeholder={project ? `Ask Spark to work in ${project.name}…` : 'Ask anything, or open a folder to let Spark edit code'}
          aria-label="Message Spark Code"
          rows={2}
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
            <ModelPicker value={selectedModel} models={selectableModels} onChange={onSelectModel} connection={connection} mode={providerMode} hasModels={hasModels} onConnect={onConnectModels} />
            <button type="button" className={`perm-chip ${askBeforeEdits ? 'on' : ''}`} aria-pressed={askBeforeEdits} onClick={onToggleAskBeforeEdits}
              title={askBeforeEdits ? 'Spark asks before it creates or changes a file. Click to let it edit automatically.' : 'Spark edits files without asking. Click to require your approval for each edit.'}>
              {askBeforeEdits ? <Hand size={13} /> : <Zap size={13} />}
              <span>{askBeforeEdits ? 'Ask before edits' : 'Edit automatically'}</span>
            </button>
          </div>
          <div className="composer-right">
            <span className="composer-keys">{enterToSend ? <><kbd>Enter</kbd> send</> : <><kbd>Ctrl</kbd>+<kbd>Enter</kbd> send</>}</span>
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
