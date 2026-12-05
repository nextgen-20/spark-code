import React, { useEffect, useRef, useState } from 'react';
import { ArrowUp, ChevronDown, FolderOpen, Plus, Square, X } from 'lucide-react';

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
};

export default function Composer({
  project, prompt, setPrompt, isBusy, selectedModel, selectableModels,
  onSelectModel, onSend, onStop, onAttachWorkspace, onNewProject, onDetachWorkspace,
}: Props) {
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [prompt]);

  return (
    <div className="composer-zone">
      <div className="composer">
        <div className="composer-head">
          <button
            type="button"
            className={`workspace-label ${project ? '' : 'no-workspace'}`}
            onClick={onAttachWorkspace}
            title={project?.path || 'Attach a project folder (optional)'}
          >
            <FolderOpen size={13} />
            <span>{project?.name || 'No workspace'}</span>
            <ChevronDown size={12} />
          </button>
          {project && (
            <button
              type="button"
              className="workspace-detach"
              onClick={onDetachWorkspace}
              title="Detach workspace (return to chat mode)"
            >
              <X size={11} />
            </button>
          )}
          {project && <span className="composer-path" title={project.path}>{project.path}</span>}
          <div className="composer-head-spacer" />
          <span className="composer-mode-badge">{project ? 'Agent' : 'Chat'}</span>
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
          placeholder={project ? `Ask Spark to work in ${project.name}…` : 'Do anything…'}
          rows={2}
        />

        <div className="composer-foot">
          <div className="composer-left">
            <div className="plus-wrap">
              <button
                type="button"
                className="plus-btn"
                title="Attach workspace or create project"
                onClick={() => setPlusMenuOpen(o => !o)}
              >
                <Plus size={14} />
              </button>
              {plusMenuOpen && (
                <div className="plus-menu">
                  <button type="button" onClick={() => { setPlusMenuOpen(false); onAttachWorkspace(); }}>
                    <FolderOpen size={13} /> Attach workspace folder
                  </button>
                  <button type="button" onClick={() => { setPlusMenuOpen(false); onNewProject(); }}>
                    <Plus size={13} /> New project folder
                  </button>
                  {project && (
                    <button type="button" onClick={() => { setPlusMenuOpen(false); onDetachWorkspace(); }}>
                      <X size={13} /> Detach workspace
                    </button>
                  )}
                </div>
              )}
            </div>
            <span className="composer-keys"><kbd>Enter</kbd> send <span>·</span> <kbd>Shift+Enter</kbd> newline</span>
          </div>

          <div className="composer-right">
            <label className="model-label">
              <select aria-label="AI provider and model" value={selectedModel} onChange={e => onSelectModel(e.target.value)}>
                {selectableModels.map(model => {
                  const providerName = model.startsWith('gemini:') ? 'Gemini' : model.startsWith('nvidia:') ? 'NVIDIA' : model.startsWith('groq:') ? 'Groq' : model.startsWith('openai:') ? 'OpenAI' : 'FreeLLMAPI';
                  const label = model === 'auto' ? 'Auto' : model === 'auto:fast' ? 'Auto · Fast' : `${providerName} · ${model.replace(/^(gemini|nvidia|groq|openai):/, '')}`;
                  return <option key={model} value={model}>{label}</option>;
                })}
              </select>
              <ChevronDown size={12} />
            </label>
            <button
              type="button"
              className={`send-btn ${isBusy ? 'stop' : ''}`}
              onClick={isBusy ? onStop : onSend}
              disabled={!prompt.trim() && !isBusy}
              title={isBusy ? 'Stop' : 'Send'}
            >
              {isBusy ? <Square size={13} /> : <ArrowUp size={15} />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
