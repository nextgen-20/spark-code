import { spawn } from 'node:child_process';
import type { VerificationEvidence, VerificationResult } from './contracts';
import { inspectProject } from '../project-intel';

function runVerifyCommand(command: string, argv: string[], cwd: string): Promise<VerificationEvidence> {
  const started = Date.now();
  return new Promise(resolve => {
    const child = spawn(command, { cwd, shell: true, windowsHide: true });
    let out = '';
    child.stdout.on('data', d => { out = (out + d.toString()).slice(-16000); });
    child.stderr.on('data', d => { out = (out + d.toString()).slice(-16000); });
    child.on('error', err => {
      resolve({
        name: argv.join(' '),
        command,
        argv,
        exitCode: 1,
        durationMs: Date.now() - started,
        status: 'FAIL',
        outputTail: String(err.message || err),
        summary: `${command} failed to start`,
      });
    });
    child.on('close', code => {
      const durationMs = Date.now() - started;
      const passed = code === 0;
      resolve({
        name: argv.join(' '),
        command,
        argv,
        exitCode: code ?? 1,
        durationMs,
        status: passed ? 'PASS' : 'FAIL',
        outputTail: out.trim().slice(-2000),
        summary: passed ? `${command} passed` : `${command} failed (exit ${code ?? 1})`,
      });
    });
  });
}

export async function runVerification(root: string, changedFiles: string[]): Promise<VerificationResult> {
  if (!changedFiles.length) {
    return { status: 'COMPLETED_UNVERIFIED', reason: 'No workspace files were modified.', checks: [] };
  }
  const project = await inspectProject(root);
  const hasTsChanges = changedFiles.some(f => /\.(ts|tsx)$/i.test(f));
  const hasPackageChange = changedFiles.some(f => f === 'package.json');
  const checks: VerificationEvidence[] = [];

  if (hasTsChanges && project.keyFiles.includes('tsconfig.json')) {
    checks.push(await runVerifyCommand('npx tsc --noEmit', ['npx', 'tsc', '--noEmit'], root));
  }
  if ((hasTsChanges || hasPackageChange) && project.scripts.includes('build')) {
    checks.push(await runVerifyCommand('npm run build', ['npm', 'run', 'build'], root));
  } else if (changedFiles.length > 0 && project.scripts.includes('test')) {
    checks.push(await runVerifyCommand('npm test', ['npm', 'test'], root));
  }

  if (!checks.length) {
    return {
      status: 'COMPLETED_UNVERIFIED',
      reason: 'Completed, but no automated verification script was configured for these file types.',
      checks: [],
    };
  }
  const failed = checks.find(c => c.status === 'FAIL');
  if (failed) {
    return { status: 'FAILED', reason: failed.summary, checks };
  }
  return {
    status: 'VERIFIED',
    reason: checks.map(c => c.summary).join(' · '),
    checks,
  };
}
