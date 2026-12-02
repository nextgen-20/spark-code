import React, { useMemo, useState } from 'react';
import { FileCode2, RefreshCw, RotateCcw, Check } from 'lucide-react';
import type { FileChangeRecord } from '../../../electron/core/contracts';

type DiffLine = { kind: 'same' | 'removed' | 'added'; text: string; oldNum: number | null; newNum: number | null };

export function alignDiffLines(before: string, after: string): DiffLine[] {
  const left = before ? before.split(/\r?\n/) : [];
  const right = after ? after.split(/\r?\n/) : [];
  let prefix = 0;
  let suffix = 0;
  while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) prefix++;
  while (
    suffix < left.length - prefix &&
    suffix < right.length - prefix &&
    left[left.length - 1 - suffix] === right[right.length - 1 - suffix]
  ) suffix++;
  return [
    ...left.slice(0, prefix).map((text, i) => ({ kind: 'same' as const, text, oldNum: i + 1, newNum: i + 1 })),
    ...left.slice(prefix, left.length - suffix).map((text, i) => ({ kind: 'removed' as const, text, oldNum: prefix + i + 1, newNum: null })),
    ...right.slice(prefix, right.length - suffix).map((text, i) => ({ kind: 'added' as const, text, oldNum: null, newNum: prefix + i + 1 })),
    ...right.slice(right.length - suffix).map((text, i) => ({ kind: 'same' as const, text, oldNum: left.length - suffix + i + 1, newNum: right.length - suffix + i + 1 })),
  ];
}

type Props = {
  diffs: FileChangeRecord[];
  projectPath?: string;
  gitStatus: string;
  gitDiff: string;
  onRefreshGit: () => void;
  onOpenFile: (path: string) => void;
  onUndoFile: (rec: FileChangeRecord) => Promise<void>;
  onApplyFile: (rec: FileChangeRecord) => Promise<void>;
  onUndoTask?: () => Promise<void>;
};

export default function DiffViewer({
  diffs,
  projectPath,
  gitStatus,
  gitDiff,
  onRefreshGit,
  onOpenFile,
  onUndoFile,
  onApplyFile,
  onUndoTask,
}: Props) {
  const [selected, setSelected] = useState(diffs[0]?.path || '');
  const [query, setQuery] = useState('');
  const [showAllLines, setShowAllLines] = useState(false);

  const activeDiff = diffs.find(d => d.path === selected) || diffs[0] || null;
  const filtered = diffs.filter(d => d.path.toLowerCase().includes(query.toLowerCase()));
  const aligned = useMemo(() => (activeDiff ? alignDiffLines(activeDiff.before, activeDiff.after) : []), [activeDiff]);
  const visibleLines = useMemo(() => {
    if (showAllLines || aligned.length <= 220) return aligned;
    const keep = new Set<number>();
    aligned.forEach((line, idx) => {
      if (line.kind !== 'same') {
        for (let k = Math.max(0, idx - 3); k <= Math.min(aligned.length - 1, idx + 3); k++) keep.add(k);
      }
    });
    return aligned.filter((_, idx) => keep.has(idx));
  }, [aligned, showAllLines]);

  return (
    <div className="diff-layout">
      <div className="diff-heading">
        <div>
          <h2>Changes</h2>
          <p>Line-aligned diffs from agent checkpoints and Git working tree.</p>
        </div>
        <div className="diff-head-actions">
          {projectPath && diffs.length > 0 && onUndoTask && (
            <button type="button" className="secondary-btn" onClick={onUndoTask}>
              <RotateCcw size={13} /> Undo task
            </button>
          )}
          <button type="button" className="secondary-btn" onClick={onRefreshGit}>
            <RefreshCw size={13} /> Refresh
          </button>
        </div>
      </div>

      {diffs.length > 0 ? (
        <div className="line-diff-shell">
          <aside className="line-diff-files">
            <input
              className="line-diff-filter"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Filter changed files…"
            />
            {filtered.map(d => (
              <button
                type="button"
                key={d.path}
                className={`line-diff-file-btn ${activeDiff?.path === d.path ? 'active' : ''}`}
                onClick={() => { setSelected(d.path); setShowAllLines(false); }}
                title={d.path}
              >
                <FileCode2 size={13} />
                <span>{d.path}</span>
                <small>+{d.addedLines}/-{d.removedLines}</small>
              </button>
            ))}
          </aside>

          {activeDiff && (
            <div className="line-diff-main">
              <div className="diff-file-head">
                <FileCode2 size={14} />
                <b>{activeDiff.path}</b>
                <span className="diff-tag">
                  {!activeDiff.existed ? 'Added' : !activeDiff.after ? 'Deleted' : 'Modified'} +{activeDiff.addedLines}/-{activeDiff.removedLines}
                </span>
                {projectPath && (
                  <>
                    <button type="button" onClick={() => onUndoFile(activeDiff)}>
                      <RotateCcw size={12} /> Reject / Undo
                    </button>
                    <button type="button" onClick={() => onApplyFile(activeDiff)}>
                      <Check size={12} /> Apply
                    </button>
                  </>
                )}
                <button type="button" onClick={() => onOpenFile(activeDiff.path)}>Open in editor</button>
              </div>
              <div className="line-diff-table">
                {visibleLines.map((line, idx) => (
                  <div key={idx} className={`diff-row ${line.kind}`}>
                    <span className="diff-num">{line.oldNum ?? ''}</span>
                    <span className="diff-num">{line.newNum ?? ''}</span>
                    <span className="diff-sign">{line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' '}</span>
                    <code>{line.text || ' '}</code>
                  </div>
                ))}
                {!showAllLines && aligned.length > visibleLines.length && (
                  <button type="button" className="diff-expand-btn" onClick={() => setShowAllLines(true)}>
                    Show all {aligned.length} lines
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      ) : gitDiff ? (
        <div className="diff-file">
          <div className="diff-file-head">
            <FileCode2 size={14} />
            <b>Git working tree</b>
            <span className="diff-tag">{Math.max(0, gitStatus.split('\n').filter(Boolean).length - 1)} changes</span>
          </div>
          <pre className="git-diff">{gitDiff}</pre>
        </div>
      ) : (
        <div className="empty-panel">
          <FileCode2 size={25} />
          <p>No changes to review yet</p>
          <small>Agent edits and Git changes will appear here.</small>
        </div>
      )}
    </div>
  );
}
