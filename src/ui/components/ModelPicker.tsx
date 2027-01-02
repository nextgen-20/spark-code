import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Lock } from 'lucide-react';
import ModelMark from './ModelMark';
import { isFreeModel } from '../modelBrand';
import { MODE_LABEL, SPARQ, groupModels, modeOf, modelName, providerOf } from '../providers';

type Props = {
  value: string;
  models: string[];
  onChange: (model: string) => void;
  connection: 'checking' | 'connected' | 'disconnected';
  mode: string;
  hasModels: boolean;
  direction?: 'up' | 'down';
  /** Opens Settings so the user can add a provider key. */
  onConnect?: () => void;
};

export default function ModelPicker({ value, models, onChange, connection, mode, hasModels, direction = 'up', onConnect }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  const groups = groupModels(models.includes(value) ? models : [value, ...models]);
  const provider = providerOf(value);

  return (
    <div className="model-picker" ref={ref}>
      <button type="button" className="model-trigger" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(o => !o)} title={`${MODE_LABEL[modeOf(mode)]} · ${provider.label} · ${modelName(value)}`}>
        <span className={`dot ${connection === 'disconnected' ? 'bad' : connection === 'checking' || !hasModels ? 'wait' : 'ok'}`} />
        {value !== 'auto' && value !== 'auto:fast' && <ModelMark model={value} size={14} />}
        <span className="model-trigger-name">{modelName(value)}</span>
        <ChevronDown size={12} />
      </button>
      {open && (
        <div className={`model-menu ${direction}`} role="listbox" aria-label="Provider and model">
          <div className="model-mode">Mode: <strong>{MODE_LABEL[modeOf(mode)]}</strong></div>
          {!hasModels && (
            <div className="model-note">{connection === 'disconnected' ? 'The AI service is unreachable, so no models can be listed.' : connection === 'checking' ? 'Checking the AI service…' : 'The service reports no available models. Check provider keys in Settings, or the server configuration.'}</div>
          )}
          {groups.map(g => (
            <div className="model-group" key={g.id}>
              {g.id !== 'auto' && <div className="model-group-label">{g.label}</div>}
              {g.models.map(m => (
                <button type="button" role="option" aria-selected={m === value} key={m} className={`model-option ${m === value ? 'selected' : ''}`} onClick={() => { onChange(m); setOpen(false); }}>
                  <span className="model-option-name">{m !== 'auto' && m !== 'auto:fast' && <ModelMark model={m} size={15} />}<span className="model-option-label">{modelName(m)}</span>{isFreeModel(m) && <span className="model-free">Free</span>}</span>
                  {m === value && <Check size={13} />}
                </button>
              ))}
            </div>
          ))}
          {!models.some(isFreeModel) && (
            <div className="model-group">
              <div className="model-group-label">Free open models</div>
              <div className="model-free-hint">
                <div className="model-free-marks">
                  {['meta-llama/llama', 'qwen/qwen3', 'deepseek/deepseek-r1', 'mistralai/mistral', 'google/gemma', 'openai/gpt-oss', 'nvidia/nemotron'].map(m => <ModelMark key={m} model={m} size={16} />)}
                </div>
                <p>Llama, Qwen, DeepSeek, Mistral, Gemma, gpt-oss and more appear here once a provider that offers them is connected. Their exact names come from the provider.</p>
                {onConnect && <button type="button" className="secondary-btn" onClick={() => { setOpen(false); onConnect(); }}>Connect OpenRouter</button>}
              </div>
            </div>
          )}
          <div className="model-group">
            <div className="model-group-label">Local</div>
            <button type="button" className="model-option disabled" disabled title="Reserved for the future SPARQ local model. Not available yet.">
              <span>{SPARQ.label}</span><span className="model-soon"><Lock size={11} /> Not available yet</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
