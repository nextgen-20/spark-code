import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { spawn } from 'node:child_process';

export type ProjectMetadata = {
  name: string;
  language: string;
  frameworks: string[];
  packageManager: string;
  scripts: string[];
  hasGit: boolean;
  keyFiles: string[];
};

export type GitState = {
  isRepo: boolean;
  branch: string;
  dirtyFiles: string[];
};

export async function inspectProject(root: string): Promise<ProjectMetadata> {
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  const names = new Set(entries.map(e => e.name));
  const keyFiles = ['package.json', 'tsconfig.json', 'vite.config.ts', 'vite.config.js', 'next.config.js', 'next.config.mjs', 'pyproject.toml', 'Cargo.toml', 'go.mod'].filter(f => names.has(f));
  let name = path.basename(root);
  let scripts: string[] = [];
  const frameworks: string[] = [];
  let language = names.has('tsconfig.json') ? 'TypeScript' : names.has('package.json') ? 'JavaScript' : names.has('pyproject.toml') ? 'Python' : 'Unknown';

  if (names.has('package.json')) {
    try {
      const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
      if (pkg.name) name = String(pkg.name);
      if (pkg.scripts && typeof pkg.scripts === 'object') scripts = Object.keys(pkg.scripts).slice(0, 12);
      const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      if (deps.react) frameworks.push('React');
      if (deps.next) frameworks.push('Next.js');
      if (deps.vite) frameworks.push('Vite');
      if (deps.electron) frameworks.push('Electron');
      if (deps.typescript) language = 'TypeScript';
    } catch {}
  }

  const packageManager = names.has('pnpm-lock.yaml') ? 'pnpm' : names.has('yarn.lock') ? 'yarn' : names.has('package-lock.json') ? 'npm' : names.has('package.json') ? 'npm' : 'none';
  return {
    name,
    language,
    frameworks,
    packageManager,
    scripts,
    hasGit: names.has('.git'),
    keyFiles,
  };
}

export function inspectGitState(root: string): Promise<GitState> {
  return new Promise(resolve => {
    const child = spawn('git', ['status', '--short', '--branch'], { cwd: root, windowsHide: true });
    let stdout = '';
    child.stdout.on('data', d => { stdout += d.toString(); });
    child.on('error', () => resolve({ isRepo: false, branch: '', dirtyFiles: [] }));
    child.on('close', code => {
      if (code !== 0) { resolve({ isRepo: false, branch: '', dirtyFiles: [] }); return; }
      const lines = stdout.split(/\r?\n/).filter(Boolean);
      const branch = lines[0]?.startsWith('## ') ? lines[0].slice(3).split('...')[0] : '';
      const dirtyFiles = lines.slice(1).map(l => l.slice(3).trim().replaceAll('\\', '/')).filter(Boolean);
      resolve({ isRepo: true, branch, dirtyFiles });
    });
  });
}
