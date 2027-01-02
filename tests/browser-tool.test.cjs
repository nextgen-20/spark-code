// Built-in browser: URL safety, and that the access setting is enforced by the task engine.
const test = require('node:test');
const assert = require('node:assert/strict');
const { tmp, call, say, act, makeEnv, lastToolResult } = require('./helpers/harness.cjs');
const { validateBrowseUrl, formatSnapshot } = require('../dist-electron/core/browser-tool.js');

test('[browser] only public http(s) pages and loopback are allowed', () => {
  assert.equal(validateBrowseUrl('https://example.com/docs').hostname, 'example.com');
  assert.equal(validateBrowseUrl('http://localhost:5173/').hostname, 'localhost');
  for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'ftp://x.com', 'not a url', 'https://user:pw@example.com',
    'http://169.254.169.254/latest/meta-data', 'http://10.0.0.5/', 'http://192.168.1.1/', 'http://172.20.0.1/', 'http://printer.local/', 'http://[fd00::1]/']) {
    assert.throws(() => validateBrowseUrl(bad), undefined, bad);
  }
});

test('[browser] page text is clipped and marked as untrusted', () => {
  const out = formatSnapshot({ url: 'https://e.com', title: 'T', text: 'x'.repeat(20000), links: [{ text: 'a', href: 'https://e.com/a' }] }, 100);
  assert.match(out, /clipped at 100/);
  assert.match(out, /Untrusted web content/);
  assert.match(out, /https:\/\/e\.com\/a/);
});

const PROMPT = 'create a file called hello.txt that says hi';
const steps = () => [
  () => act(call('browse_page', { url: 'https://example.com/docs' })),
  ({ messages }) => say(String(lastToolResult(messages, 'browse_page'))),
];
const reader = (log) => async (url) => { log.push(url); return { url, title: 'Docs', text: 'hello from the page', links: [] }; };
const waitPending = async (env) => {
  let pending = [];
  for (let i = 0; i < 100 && !pending.length; i++) { await new Promise(r => setTimeout(r, 30)); pending = env.approvals.listPending(); }
  return pending;
};
const start = (env, extra) => env.tm.startTask({ chatId: 'c', projectId: null, root: tmp('proj-'), prompt: PROMPT, history: [], model: 'auto', trusted: true, ...extra });

test('[browser] off: the tool is not offered to the model at all', async () => {
  const log = [];
  const env = makeEnv(steps(), { readPage: reader(log) });
  await start(env, { browserAccess: 'off' });
  assert.ok(!env.modelCalls[0].tools.includes('browse_page'));
  assert.equal(log.length, 0);
});

test('[browser] ask (default): denying stops the page from being opened', async () => {
  const log = [];
  const env = makeEnv(steps(), { readPage: reader(log) });
  const p = start(env, {});
  const pending = await waitPending(env);
  assert.equal(pending.length, 1);
  assert.match(pending[0].summary, /example\.com\/docs/);
  env.approvals.respond({ approvalId: pending[0].approvalId, decision: 'deny', scope: 'once' });
  const task = await p;
  assert.equal(log.length, 0, 'the reader was never called');
  assert.match(task.finalResponse, /denied/i);
});

test('[browser] ask: approving opens the page and returns its text', async () => {
  const log = [];
  const env = makeEnv(steps(), { readPage: reader(log) });
  const p = start(env, { browserAccess: 'ask' });
  const pending = await waitPending(env);
  env.approvals.respond({ approvalId: pending[0].approvalId, decision: 'approve', scope: 'once' });
  const task = await p;
  assert.deepEqual(log, ['https://example.com/docs']);
  assert.match(task.finalResponse, /hello from the page/);
});

test('[browser] on: reads without asking; blocked addresses are refused even then', async () => {
  const log = [];
  const env = makeEnv(steps(), { readPage: reader(log) });
  const task = await start(env, { browserAccess: 'on' });
  assert.equal(env.approvals.listPending().length, 0);
  assert.match(task.finalResponse, /hello from the page/);
  const env2 = makeEnv([() => act(call('browse_page', { url: 'http://169.254.169.254/' })), ({ messages }) => say(String(lastToolResult(messages, 'browse_page')))], { readPage: reader(log) });
  const t2 = await start(env2, { browserAccess: 'on' });
  assert.match(t2.finalResponse, /not allowed|Could not read/i);
  assert.equal(log.length, 1, 'the metadata address was never fetched');
});
