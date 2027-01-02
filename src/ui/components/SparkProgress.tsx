import React, { useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import sparkMark from '../../../assets/brand/spark-mark-512.png';

const BANDS = 5;

type Props = {
  running: boolean;
  /** The one line shown while collapsed: what Spark is doing right now. */
  current: string;
  steps: string[];
  actions?: number;
};

/**
 * One-line progress. The original Spark mark is cut into horizontal bands with CSS clip-path
 * (the artwork itself is never redrawn). While Spark works the unfinished bands drift apart;
 * each completed step locks one more band back into place, and they are whole when it is done.
 */
export default function SparkProgress({ running, current, steps, actions }: Props) {
  const [open, setOpen] = useState(false);
  const done = running ? Math.max(0, steps.length - 1) : steps.length;
  const locked = running ? Math.min(BANDS - 1, done) : BANDS;
  return (
    <div className={`sp ${running ? 'running' : 'done'}`} role="status" aria-live="polite">
      <button type="button" className="sp-line" aria-expanded={open} onClick={() => setOpen(o => !o)} disabled={steps.length === 0}>
        <span className="sp-mark" aria-hidden="true">
          {Array.from({ length: BANDS }, (_, i) => (
            <span key={i} className={`sp-band ${i < locked ? 'locked' : 'free'}`} style={{ ['--i' as any]: i, ['--top' as any]: `${(i / BANDS) * 100}%`, ['--bot' as any]: `${100 - ((i + 1) / BANDS) * 100}%` }}>
              <img src={sparkMark} alt="" />
            </span>
          ))}
        </span>
        <span className="sp-text">{running ? (current || 'Working…') : 'Finished'}</span>
        {typeof actions === 'number' && actions > 0 && <span className="sp-count">{actions} action{actions === 1 ? '' : 's'}</span>}
        {steps.length > 0 && <ChevronDown size={14} className={`sp-chev ${open ? 'rot' : ''}`} />}
      </button>
      {open && steps.length > 0 && (
        <ol className="sp-steps">
          {steps.map((s, i) => {
            const isCurrent = running && i === steps.length - 1;
            return <li key={i} className={isCurrent ? 'current' : 'done'}>{isCurrent ? <span className="sp-dot" /> : <Check size={12} />}<span>{s}</span></li>;
          })}
        </ol>
      )}
    </div>
  );
}
