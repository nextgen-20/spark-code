// ADAPTIVE INTERACTION tests. The model is a MOCK (scripted); classifier, direct-chat path,
// task engine, tools, command runner and verification are REAL. These are not real-model tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp, call, say, act, makeEnv } = require('./helpers/harness.cjs');
const { classifyMessage, isDirectChat, shouldEscalate } = require('../dist-electron/core/message-classifier.js');
const { runDirectChat } = require('../dist-electron/core/direct-chat.js');

const cls = (m, ws = false) => classifyMessage(m, { hasWorkspace: ws }).kind;
const settled = (t) => ['completed', 'failed', 'interrupted', 'cancelled'].includes(t.status);

test('[classifier] categories for typical messages', () => {
  for (const m of ['hi', 'Hello!', 'thanks', 'thank you so much', 'ok', 'what can you do']) assert.equal(cls(m), 'conversational', m);
  for (const m of ['What is a closure in JavaScript?', 'Explain the difference between let and const', 'how does git rebase work']) assert.equal(cls(m), 'informational', m);
  for (const m of ['Fix the typo in README.md', 'rename the function foo to bar in utils.js', 'change the button color in styles.css']) assert.equal(cls(m, true), 'small_task', m);
  for (const m of ['Create a simple calculator', 'Build a todo app with a backend and frontend', 'Refactor the whole codebase to TypeScript']) assert.equal(cls(m, false), 'complex_task', m);
  assert.equal(cls('Explain how to build a todo app'), 'informational', 'a how-to question is not a build request');
  assert.equal(isDirectChat({ kind: 'small_task' }), false);
});

test('[classifier] never routes work that needs tools to direct chat', () => {
  assert.equal(isDirectChat(classifyMessage('fix the bug in src/app.js', { hasWorkspace: true })), false);
  assert.equal(isDirectChat(classifyMessage('Create a simple calculator', { hasWorkspace: false })), false);
});

test('[scenario 1: greeting] instant direct reply, streamed, no task / tools / events', async () => {
  const env = makeEnv([() => { throw new Error('agent loop must not run'); }]);
  const deltas = [];
  let toolsOffered = 'unset';
  const t0 = Date.now();
  const r = await runDirectChat({ userMessage: 'hello' }, {
    callModel: async (messages, signal, onDelta) => { toolsOffered = false; onDelta('Hi'); onDelta(' there!'); return say('Hi there!'); },
    onDelta: d => deltas.push(d),
  }, new AbortController());
  assert.equal(r.ok, true);
  assert.equal(r.answer, 'Hi there!');
  assert.deepEqual(deltas, ['Hi', ' there!'], 'response streams');
  assert.equal(toolsOffered, false);
  assert.equal(env.events.length, 0, 'no task events');
  assert.equal(env.tm.listTasks().length, 0, 'no task record');
  assert.ok(Date.now() - t0 < 200, 'no artificial delay');
});

test('[scenario 2: simple question] normal chat, no terminal, no task', async () => {
  const env = makeEnv([() => { throw new Error('agent loop must not run'); }]);
  const r = await runDirectChat({ userMessage: 'What is a closure in JavaScript?' }, {
    callModel: async (messages) => { assert.ok(!messages.some(m => m.role === 'tool')); return say('A closure is a function that remembers its scope.'); },
    onDelta: () => {},
  }, new AbortController());
  assert.equal(r.ok, true);
  assert.equal(env.tm.listTasks().length, 0);
});

test('[direct chat] a message that needs tools is escalated, not answered blind', async () => {
  let called = false;
  const r = await runDirectChat({ userMessage: 'Create a simple calculator' }, { callModel: async () => { called = true; return say('x'); }, onDelta: () => {} }, new AbortController());
  assert.equal(r.escalate, true);
  assert.equal(called, false);
});

test('[direct chat] failure is reported honestly and secrets are redacted', async () => {
  const r = await runDirectChat({ userMessage: 'hi' }, {
    callModel: async () => { throw new Error('upstream 503 key=' + 'AIza' + 'x'.repeat(35)); },
    onDelta: () => {}, redact: s => s.replace(/AIza\w+/g, '[redacted]'),
  }, new AbortController());
  assert.equal(r.ok, false);
  assert.match(r.error, /503/);
  assert.doesNotMatch(r.error, /AIza/);
});

test('[direct chat] user can stop a reply mid-stream and keeps the partial text', async () => {
  const ctl = new AbortController();
  const r = await runDirectChat({ userMessage: 'tell me about promises?' }, {
    callModel: (m, signal, onDelta) => new Promise((_, rej) => { onDelta('Promises are'); signal.addEventListener('abort', () => rej(new Error('aborted'))); setTimeout(() => ctl.abort(), 10); }),
    onDelta: () => {},
  }, ctl);
  assert.equal(r.interrupted, true);
  assert.equal(r.answer, 'Promises are');
});

test('[scenario 3: small edit] quiet run: one edit, verified, concise result, no escalation', async () => {
  const root = tmp('proj-');
  fs.writeFileSync(path.join(root, 'app.js'), 'var greeting = "helo";\n');
  const prompt = 'Fix the typo in app.js';
  assert.equal(cls(prompt, true), 'small_task');
  const env = makeEnv([
    () => act(call('read_file', { path: 'app.js' })),
    () => act(call('edit_file', { path: 'app.js', old_text: 'helo', new_text: 'hello' })),
    () => say('Fixed the typo in app.js ("helo" to "hello"). Its syntax check passed.'),
  ]);
  const task = await env.tm.startTask({ chatId: 'c', projectId: null, root, prompt, history: [], model: 'auto', trusted: true });
  assert.equal(task.status, 'completed', task.error || '');
  assert.equal(fs.readFileSync(path.join(root, 'app.js'), 'utf8'), 'var greeting = "hello";\n');
  assert.equal(task.verification.status, 'VERIFIED');
  assert.ok(task.finalResponse.length < 200, 'concise summary');
  const tools = env.events.filter(e => e.type === 'tool.started').length;
  const files = env.events.filter(e => e.type === 'file.changed').length;
  assert.equal(shouldEscalate({ toolCalls: tools, filesChanged: files, installs: 0, devServer: false, elapsedMs: 1000 }), false, 'stays quiet');
});

test('[scenario 4: large project] visible plan stages, real tool events, files, verification, escalation', async () => {
  const root = tmp('proj-');
  const prompt = 'Build a todo app with a backend and frontend';
  assert.equal(cls(prompt, true), 'complex_task');
  const env = makeEnv([
    () => act(call('list_files', { recursive: true })),
    () => act(call('write_file', { path: 'index.html', content: '<html><script src="a.js"></script></html>' }), call('write_file', { path: 'a.js', content: 'var a=1;' }), call('write_file', { path: 'server.js', content: 'var s=1;' })),
    () => say('Built the todo app: index.html, a.js and server.js. Syntax checks passed.'),
  ]);
  const task = await env.tm.startTask({ chatId: 'c', projectId: null, root, prompt, history: [], model: 'auto', trusted: true });
  assert.equal(task.status, 'completed', task.error || '');
  const types = env.events.map(e => e.type);
  assert.ok(types.includes('agent.stage_started'), 'real stages are emitted for the plan/progress view');
  assert.ok(types.filter(t => t === 'tool.started').length >= 2);
  assert.equal(env.events.filter(e => e.type === 'file.changed').length, 3);
  assert.ok(types.includes('verification.completed'));
  assert.equal(task.verification.status, 'VERIFIED');
  assert.equal(shouldEscalate({ toolCalls: 2, filesChanged: 3, installs: 0, devServer: false, elapsedMs: 1000 }), true);
});

test('[scenario 5: failed task] failure is visible, honest, and not reported as success', async () => {
  const root = tmp('proj-');
  fs.writeFileSync(path.join(root, 'a.js'), 'var a=1;\n');
  const failing = makeEnv([() => { throw new Error('upstream provider returned 503'); }]);
  const t1 = await failing.tm.startTask({ chatId: 'c', projectId: null, root, prompt: 'Fix a.js', history: [], model: 'auto', trusted: true });
  assert.equal(t1.status, 'failed');
  assert.match(t1.error, /503/);

  // The model claims success but the code is still broken: the engine must say so.
  const broken = makeEnv([
    () => act(call('write_file', { path: 'b.js', content: 'function (' })),
    () => say('All done, everything works.'),
  ]);
  const t2 = await broken.tm.startTask({ chatId: 'c2', projectId: null, root, prompt: 'Fix b.js', history: [], model: 'auto', trusted: true });
  assert.notEqual(t2.verification.status, 'VERIFIED');
  assert.match(t2.finalResponse, /still fails/i, 'failure stated in the response');
});

test('[scenario 6: interruption] Stop cancels a running command promptly and safely', async () => {
  const root = tmp('proj-');
  const env = makeEnv([
    () => act(call('run_command', { command: 'sleep 30' })),
    () => say('done'),
  ]);
  const started = Date.now();
  const p = env.tm.startTask({ chatId: 'c', projectId: null, root, prompt: 'Run the tests', history: [], model: 'auto', trusted: true });
  // Approve anything that asks (running a command needs no install approval for sleep, but be safe).
  const tick = setInterval(() => { for (const a of env.approvals.listPending?.() || []) env.approvals.respond?.({ id: a.id, decision: 'allow_once' }); }, 50);
  await new Promise(r => setTimeout(r, 1200));
  const live = env.tm.listTasks().find(t => !settled(t));
  assert.ok(live, 'task is running');
  assert.equal(env.tm.cancelTask(live.id), true);
  const task = await p;
  clearInterval(tick);
  assert.ok(['cancelled', 'interrupted'].includes(task.status), task.status);
  assert.ok(Date.now() - started < 15000, 'did not wait for the 30s command');
  const follow = makeEnv([() => say('Understood, stopping there.')]);
  const t2 = await follow.tm.startTask({ chatId: 'c', projectId: null, root, prompt: 'what is a process?', history: [], model: 'auto', trusted: true });
  assert.equal(t2.status, 'completed', 'a follow-up instruction works after stopping');
});
