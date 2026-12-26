import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { AgentBrainPlan } from './agent-brain';

export type CapabilitySet = {
  'filesystem.read': boolean;
  'filesystem.write': boolean;
  'filesystem.delete': boolean;
  'filesystem.rename': boolean;
  'terminal.execute': boolean;
  'git.read': boolean;
  'git.write': boolean;
  network: boolean;
  github: boolean;
};

export function resolveCapabilities(plan: AgentBrainPlan, hasWorkspace: boolean): CapabilitySet {
  if (!hasWorkspace) {
    return {
      'filesystem.read': false,
      'filesystem.write': false,
      'filesystem.delete': false,
      'filesystem.rename': false,
      'terminal.execute': false,
      'git.read': false,
      'git.write': false,
      network: true,
      github: plan.capabilities.github,
    };
  }
  return {
    'filesystem.read': plan.capabilities.readFiles,
    'filesystem.write': plan.capabilities.writeFiles,
    'filesystem.delete': plan.capabilities.writeFiles && plan.riskLevel === 'destructive',
    'filesystem.rename': plan.capabilities.writeFiles && plan.riskLevel !== 'read_only',
    'terminal.execute': plan.capabilities.terminal,
    'git.read': plan.capabilities.readFiles,
    'git.write': false,
    network: true,
    github: plan.capabilities.github,
  };
}

export function resolveInside(root: string, rel: string): string {
  if (typeof root !== 'string' || !root.trim() || !path.isAbsolute(root)) {
    throw new Error('No workspace folder is selected.');
  }
  const absolute = path.resolve(root, rel || '.');
  const normalized = path.relative(root, absolute);
  if (normalized.startsWith('..') || path.isAbsolute(normalized)) {
    throw new Error('Path is outside the selected workspace.');
  }
  return absolute;
}

export async function checkedPath(root: string, rel: string): Promise<string> {
  const dest = resolveInside(root, rel);
  const realRoot = await fs.realpath(root);
  let ancestor = dest;
  while (true) {
    try {
      const real = await fs.realpath(ancestor);
      const relReal = path.relative(realRoot, real);
      if (relReal.startsWith('..') || path.isAbsolute(relReal)) {
        throw new Error('Path resolves outside the selected workspace.');
      }
      break;
    } catch (e: any) {
      if (e.code !== 'ENOENT') throw e;
      const parent = path.dirname(ancestor);
      if (parent === ancestor) throw e;
      ancestor = parent;
    }
  }
  return dest;
}

const SENSITIVE_NAME_RE = /(?:^\.env(?:\.(?!example$|sample$|template$).+)?$|credentials\.enc$|\.(?:pem|key|p12|pfx|jks)$|^id_(?:rsa|ed25519|ecdsa)$|\.git\/(?:config|credentials)$)/i;
export function isSensitivePath(rel: string): boolean {
  const normalized = String(rel || '').replaceAll('\\', '/').replace(/^\.\//, '');
  const base = path.posix.basename(normalized);
  return SENSITIVE_NAME_RE.test(normalized) || SENSITIVE_NAME_RE.test(base);
}

const BINARY_EXT_RE = /\.(?:png|jpe?g|gif|webp|ico|bmp|svgz|mp4|mov|avi|mkv|mp3|wav|zip|7z|tar|gz|rar|exe|dll|so|dylib|asar|db|sqlite|sqlite3|pdf|woff2?|ttf|eot)$/i;
export function isBinaryOrGeneratedPath(rel: string): boolean {
  const normalized = String(rel || '').replaceAll('\\', '/');
  if (/(?:^|\/)(?:node_modules|\.git|dist|dist-electron|release|\.next)(?:\/|$)/i.test(normalized)) return true;
  return BINARY_EXT_RE.test(normalized);
}

const HIGH_RISK_CMD_RE = /(?:rm\s+-rf|git\s+reset\s+--hard|git\s+clean|git\s+push\s+.*--force|format\s+[a-z]:|diskpart|del\s+\/s|rmdir\s+\/s|remove-item\s+.*-recurse|reg\s+(?:add|delete)|runas\b|sudo\b|credentials\.enc|APPDATA|safeStorage|credential)/i;
const SAFE_DEV_CMD_RE = /^\s*(?:npm|npx|node|tsc|vite|vitest|jest|pytest|python|cargo|go|git\s+(?:status|diff|log|branch|show))\b/i;

import { isInstallCommand } from './core/command-runner';

export function assessCommandRisk(command: string, workspaceTrusted: boolean): { allowed: boolean; reason?: string } {
  const cmd = String(command || '').trim();
  if (!cmd) return { allowed: false, reason: 'Empty command.' };
  if (HIGH_RISK_CMD_RE.test(cmd)) {
    return { allowed: false, reason: 'Blocked high-risk command: requires explicit user confirmation in Terminal.' };
  }
  // Installing packages runs third-party code, so it always needs the user's approval.
  if (isInstallCommand(cmd)) {
    return { allowed: false, reason: 'This installs packages from the internet. Approve it to let Spark continue.' };
  }
  if (!workspaceTrusted && !SAFE_DEV_CMD_RE.test(cmd)) {
    return { allowed: false, reason: 'Untrusted workspace: only standard build/test/git-read commands run automatically.' };
  }
  return { allowed: true };
}
