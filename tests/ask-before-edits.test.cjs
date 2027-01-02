// Ask-before-edits: REAL task engine with a scripted (mock) model. Proves the permission
// setting is enforced by the engine, not only shown in the UI.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp, call, say, act, makeEnv, lastToolResult } = require('./helpers/harness.cjs');

const PROMPT = 'create a file called hello.txt that says hi';
const steps = () => [
  () => act(call('write_file', { path: 'hello.txt', content: 'hi' })),
  ({ messages }) => say(String(lastToolResult(messages, 'write_file'))),
];
const waitPending = async (env) => {
  let pending = [];
  for (let i = 0; i < 100 && !pending.length; i++) { await new Promise(r => setTimeout(r, 30)); pending = env.approvals.listPending(); }
  return pending;
};

test('[ask-before-edits] on: the edit waits for approval, and denying writes nothing', async () => {
  const root = tmp('proj-');
  const env = makeEnv(steps());
  const p = env.tm.startTask({ chatId: 'c', projectId: null, root, prompt: PROMPT, history: [], model: 'auto', trusted: true, askBeforeEdits: true });
  const pending = await waitPending(env);
  assert.equal(pending.length, 1, 'an approval was requested');
  assert.equal(pending[0].capability, 'filesystem.write');
  assert.match(pending[0].summary, /hello\.txt/);
  assert.equal(fs.existsSync(path.join(root, 'hello.txt')), false, 'nothing is written while waiting');
  env.approvals.respond({ approvalId: pending[0].approvalId, decision: 'deny', scope: 'once' });
  const task = await p;
  assert.match(task.finalResponse, /denied/i);
  assert.equal(fs.existsSync(path.join(root, 'hello.txt')), false);
});

test('[ask-before-edits] on: approving lets the edit happen', async () => {
  const root = tmp('proj-');
  const env = makeEnv(steps());
  const p = env.tm.startTask({ chatId: 'c', projectId: null, root, prompt: PROMPT, history: [], model: 'auto', trusted: true, askBeforeEdits: true });
  const pending = await waitPending(env);
  assert.equal(pending.length, 1);
  env.approvals.respond({ approvalId: pending[0].approvalId, decision: 'approve', scope: 'once' });
  await p;
  assert.equal(fs.readFileSync(path.join(root, 'hello.txt'), 'utf8'), 'hi');
});

test('[ask-before-edits] off (default): edits run without any approval', async () => {
  const root = tmp('proj-');
  const env = makeEnv(steps());
  await env.tm.startTask({ chatId: 'c', projectId: null, root, prompt: PROMPT, history: [], model: 'auto', trusted: true });
  assert.equal(env.approvals.listPending().length, 0);
  assert.equal(fs.readFileSync(path.join(root, 'hello.txt'), 'utf8'), 'hi');
});
