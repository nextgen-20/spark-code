import React, { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, File, FileCode2, FileJson, FileText, Folder, FolderOpen } from 'lucide-react';

export type FsEntry = { name: string; path: string; directory: boolean };

type Props = {
  projectPath: string;
  root: FsEntry[];
  activePath: string;
  dirtyPaths: Set<string>;
  onOpenFile: (path: string) => void;
  refreshKey: number;
};

const sortEntries = (list: FsEntry[]) =>
  [...list].sort((a, b) => (a.directory === b.directory ? a.name.localeCompare(b.name) : a.directory ? -1 : 1));

const fileIcon = (name: string) => {
  const ext = name.split('.').pop()?.toLowerCase() || '';
  if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rs', 'css', 'html', 'sql', 'xml'].includes(ext)) return <FileCode2 size={14} />;
  if (ext === 'json') return <FileJson size={14} />;
  if (['md', 'txt'].includes(ext)) return <FileText size={14} />;
  return <File size={14} />;
};

export default function FileTree({ projectPath, root, activePath, dirtyPaths, onOpenFile, refreshKey }: Props) {
  const [children, setChildren] = useState<Record<string, FsEntry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');

  // New workspace or explicit refresh: drop cached folders and reload the ones that are open.
  useEffect(() => {
    setChildren({});
    setError('');
    const open = [...expanded];
    open.forEach(p => {
      window.spark.listFiles(projectPath, p).then((list: FsEntry[]) => setChildren(c => ({ ...c, [p]: sortEntries(list) }))).catch(() => {});
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectPath, refreshKey]);

  useEffect(() => { setExpanded(new Set()); }, [projectPath]);

  const toggle = useCallback(async (entry: FsEntry) => {
    const isOpen = expanded.has(entry.path);
    setExpanded(prev => { const n = new Set(prev); isOpen ? n.delete(entry.path) : n.add(entry.path); return n; });
    if (!isOpen && !children[entry.path]) {
      setLoading(prev => new Set(prev).add(entry.path));
      try {
        const list: FsEntry[] = await window.spark.listFiles(projectPath, entry.path);
        setChildren(c => ({ ...c, [entry.path]: sortEntries(list) }));
      } catch (e: any) {
        setError(e?.message || 'Could not read folder');
      } finally {
        setLoading(prev => { const n = new Set(prev); n.delete(entry.path); return n; });
      }
    }
  }, [expanded, children, projectPath]);

  const renderLevel = (entries: FsEntry[], depth: number): React.ReactNode =>
    sortEntries(entries).map(entry => {
      const isOpen = expanded.has(entry.path);
      return (
        <React.Fragment key={entry.path}>
          <button
            type="button"
            role="treeitem"
            aria-expanded={entry.directory ? isOpen : undefined}
            className={`tree-row ${entry.path === activePath ? 'selected' : ''}`}
            style={{ paddingLeft: 8 + depth * 14 }}
            onClick={() => (entry.directory ? void toggle(entry) : onOpenFile(entry.path))}
            title={entry.path}
          >
            <span className="tree-chevron">{entry.directory ? (isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />) : null}</span>
            <span className={`tree-icon ${entry.directory ? 'dir' : ''}`}>{entry.directory ? (isOpen ? <FolderOpen size={14} /> : <Folder size={14} />) : fileIcon(entry.name)}</span>
            <span className="tree-name">{entry.name}</span>
            {dirtyPaths.has(entry.path) && <span className="tree-dirty" aria-label="Unsaved changes" />}
          </button>
          {entry.directory && isOpen && (
            loading.has(entry.path) && !children[entry.path]
              ? <div className="tree-note" style={{ paddingLeft: 36 + depth * 14 }}>Loading…</div>
              : children[entry.path] && (children[entry.path].length
                ? renderLevel(children[entry.path], depth + 1)
                : <div className="tree-note" style={{ paddingLeft: 36 + depth * 14 }}>Empty folder</div>)
          )}
        </React.Fragment>
      );
    });

  return (
    <div className="file-tree-v2" role="tree" aria-label="Project files">
      {root.length ? renderLevel(root, 0) : <div className="tree-note">This folder is empty.</div>}
      {error && <div className="tree-note error">{error}</div>}
    </div>
  );
}
