import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vm from 'node:vm';
import { runCommand } from './command-runner';
import type { VerificationEvidence, VerificationResult } from './contracts';
import { inspectProject } from '../project-intel';

async function runVerifyCommand(command: string, argv: string[], cwd: string): Promise<VerificationEvidence> {
  const r = await runCommand({ command, cwd, timeoutMs: 180_000 });
  const passed = r.exitCode === 0;
  const tail = `${r.stdout}\n${r.stderr}`.trim().slice(-2000);
  return {
    name: argv.join(' '), command, argv, exitCode: r.exitCode, durationMs: r.durationMs,
    status: passed ? 'PASS' : 'FAIL',
    outputTail: tail,
    summary: passed ? `${command} passed` : r.timedOut ? `${command} timed out` : `${command} failed (exit ${r.exitCode})`,
  };
}

/** In-process syntax check for classic browser/Node scripts: needs no installed Node. */
async function checkJsSyntax(root: string, files: string[]): Promise<VerificationEvidence[]> {
  const out: VerificationEvidence[] = [];
  for (const rel of files.filter(f => /\.(?:js|cjs)$/i.test(f)).slice(0, 12)) {
    const started = Date.now();
    let code = '';
    try { code = await fs.readFile(path.join(root, rel), 'utf8'); } catch { continue; }
    if (/^\s*(?:import|export)\s/m.test(code)) continue; // ES modules cannot be checked here; do not claim they were
    let error = '';
    try { new vm.Script(code, { filename: rel }); } catch (e: any) { error = String(e?.message || e); }
    out.push({
      name: `syntax ${rel}`, command: `syntax check ${rel}`, argv: ['syntax', rel], exitCode: error ? 1 : 0,
      durationMs: Date.now() - started, status: error ? 'FAIL' : 'PASS',
      outputTail: error, summary: error ? `${rel} has a syntax error: ${error}` : `${rel} syntax OK`,
    });
  }
  return out;
}

export async function runVerification(root: string, changedFiles: string[]): Promise<VerificationResult> {
  if (!changedFiles.length) {
    return { status: 'COMPLETED_UNVERIFIED', reason: 'No workspace files were modified.', checks: [] };
  }
  const project = await inspectProject(root);
  const hasTsChanges = changedFiles.some(f => /\.(ts|tsx)$/i.test(f));
  const hasPackageChange = changedFiles.some(f => f === 'package.json');
  const checks: VerificationEvidence[] = [...(await checkJsSyntax(root, changedFiles))];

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
