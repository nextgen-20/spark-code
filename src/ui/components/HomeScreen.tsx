import React from 'react';
import { FolderOpen, FolderPlus, GitBranch } from 'lucide-react';
import sparkMark from '../../../assets/brand/spark-mark-512.png';

type Props = {
  github: { connected: boolean; login: string };
  setupNeeded: boolean;
  onOpenFolder: () => void;
  onNewProject: () => void;
  onGitHub: () => void;
  onSetup: () => void;
  children: React.ReactNode; // the composer
};

const greeting = (d = new Date()) => {
  const h = d.getHours();
  return h < 5 ? 'Working late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
};

export default function HomeScreen({ github, setupNeeded, onOpenFolder, onNewProject, onGitHub, onSetup, children }: Props) {
  const who = github.connected && github.login ? `, ${github.login}` : '';
  return (
    <div className="home">
      <div className="home-hero">
        <div className="home-mark" aria-hidden={false}>
          <span className="home-glow" aria-hidden="true" />
          <img src={sparkMark} alt="Spark Code" width={128} height={128} />
        </div>
        <p className="home-greet">{greeting()}{who}</p>
        <h1 className="home-title">What should we build?</h1>
      </div>

      <div className="home-composer">{children}</div>

      {setupNeeded && <button type="button" className="home-setup" onClick={onSetup}>Connect a model to get started</button>}

      <div className="home-actions" role="group" aria-label="Quick actions">
        <button type="button" className="home-card" onClick={onOpenFolder}>
          <FolderOpen size={18} /><strong>Open a folder</strong><span>Let Spark read and edit a project.</span>
        </button>
        <button type="button" className="home-card" onClick={onNewProject}>
          <FolderPlus size={18} /><strong>Start a project</strong><span>Begin in a clean workspace.</span>
        </button>
        <button type="button" className="home-card" onClick={onGitHub}>
          <GitBranch size={18} /><strong>{github.connected ? 'Clone from GitHub' : 'Connect GitHub'}</strong>
          <span>{github.connected ? `Signed in as ${github.login || 'your account'}.` : 'Browse and clone your repositories.'}</span>
        </button>
      </div>
    </div>
  );
}
