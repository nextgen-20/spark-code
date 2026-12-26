import React, { useState } from 'react';
import { FolderOpen, GitBranch, Plus, RefreshCw, Search } from 'lucide-react';
import FileTree, { type FsEntry } from './FileTree';
import type { SideView } from './ActivityBar';

type Props = {
  view: SideView;
  project?: { id: string; name: string; path: string };
  tree: FsEntry[];
  treeRefreshKey: number;
  onRefreshTree: () => void;
  activePath: string;
  dirtyPaths: Set<string>;
  onOpenFile: (path: string) => void;
  onOpenFolder: () => void;
  onNewProject: () => void;
  // search
  search: string;
  setSearch: (v: string) => void;
  searchHits: string[];
  searching: boolean;
  onSearch: () => void;
  // git
  gitStatus: string;
  onRefreshGit: () => void;
  onReviewChanges: () => void;
  // chats
  chats: React.ReactNode;
  onNewChat: () => void;
};

const STATUS_LABEL: Record<string, string> = { M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', '?': 'Untracked' };

export function parseGitStatus(raw: string) {
  const lines = raw.split('\n').filter(Boolean);
  const head = lines.find(l => l.startsWith('## ')) || '';
  const branch = head.replace('## ', '').split('...')[0].replace(/^No commits yet on /, '');
  const files = lines.filter(l => !l.startsWith('## ')).map(l => ({ code: l.slice(0, 2).trim().charAt(0) || '?', path: l.slice(3).replace(/^.* -> /, '') }));
  return { branch, files };
}

export default function SidePanel(p: Props) {
  const [ranSearch, setRanSearch] = useState(false);
  const title = { explorer: 'Explorer', search: 'Search', git: 'Source Control', chats: 'Chats' }[p.view];
  const noFolder = (
    <div className="side-empty">
      <FolderOpen size={22} />
      <p>No folder open</p>
      <small>Open a project folder to browse files, search and use source control.</small>
      <button type="button" className="primary-btn" onClick={p.onOpenFolder}>Open folder</button>
      <button type="button" className="secondary-btn" onClick={p.onNewProject}>New project</button>
    </div>
  );

  const git = parseGitStatus(p.gitStatus);

  return (
    <aside className="side-panel" aria-label={title}>
      <div className="side-title">
        <span>{title}</span>
        <div className="side-title-actions">
          {p.view === 'explorer' && p.project && <button type="button" className="icon-btn" onClick={p.onRefreshTree} title="Refresh" aria-label="Refresh files"><RefreshCw size={13} /></button>}
          {p.view === 'git' && p.project && <button type="button" className="icon-btn" onClick={p.onRefreshGit} title="Refresh" aria-label="Refresh status"><RefreshCw size={13} /></button>}
          {p.view === 'chats' && <button type="button" className="icon-btn" onClick={p.onNewChat} title="New chat" aria-label="New chat"><Plus size={15} /></button>}
        </div>
      </div>

      <div className="side-body">
        {p.view === 'explorer' && (p.project ? (
          <>
            <div className="tree-root-row" title={p.project.path}>{p.project.name}</div>
            <FileTree projectPath={p.project.path} root={p.tree} activePath={p.activePath} dirtyPaths={p.dirtyPaths} onOpenFile={p.onOpenFile} refreshKey={p.treeRefreshKey} />
          </>
        ) : noFolder)}

        {p.view === 'search' && (p.project ? (
          <>
            <form className="side-search" onSubmit={e => { e.preventDefault(); setRanSearch(true); p.onSearch(); }}>
              <Search size={13} />
              <input value={p.search} onChange={e => { p.setSearch(e.target.value); setRanSearch(false); }} placeholder="Search in files" aria-label="Search in files" autoFocus />
            </form>
            {p.searching && <div className="tree-note">Searching…</div>}
            {!p.searching && ranSearch && !p.searchHits.length && <div className="tree-note">No results for “{p.search}”.</div>}
            <div className="hits">
              {p.searchHits.map((h, i) => {
                const m = h.match(/^(.*?):(\d+): (.*)$/);
                return (
                  <button type="button" className="hit" key={i} onClick={() => p.onOpenFile(m ? m[1] : h.split(':')[0])}>
                    <span className="hit-path">{m ? `${m[1]}:${m[2]}` : h}</span>
                    {m && <span className="hit-text">{m[3]}</span>}
                  </button>
                );
              })}
            </div>
            {p.searchHits.length >= 100 && <div className="tree-note">Showing the first 100 matches.</div>}
          </>
        ) : noFolder)}

        {p.view === 'git' && (p.project ? (
          <>
            <div className="git-branch"><GitBranch size={13} /> {git.branch || 'Not a git repository'}</div>
            {git.files.length ? (
              <>
                <div className="side-section-label">Changes <span>{git.files.length}</span></div>
                {git.files.map(f => (
                  <button type="button" key={f.path} className="git-row" onClick={() => p.onOpenFile(f.path)} title={f.path}>
                    <span className={`git-code c-${f.code}`} title={STATUS_LABEL[f.code] || f.code}>{f.code === '?' ? 'U' : f.code}</span>
                    <span className="git-path">{f.path}</span>
                  </button>
                ))}
                <button type="button" className="secondary-btn wide" onClick={p.onReviewChanges}>Review diff</button>
              </>
            ) : <div className="tree-note">{p.gitStatus ? 'No changes.' : 'Status unavailable. Refresh to check.'}</div>}
          </>
        ) : noFolder)}

        {p.view === 'chats' && p.chats}
      </div>
    </aside>
  );
}
