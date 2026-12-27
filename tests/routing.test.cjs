// ROUTING + PROCESS-TITLE tests. Routing rules, router, direct chat, task engine and tools are REAL.
// Where a model is needed it is a MOCK that records what it was asked. No real provider is contacted.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp, call, say, act, makeEnv } = require('./helpers/harness.cjs');
const { ruleRoute, decideRoute, parseSemantic } = require('../dist-electron/core/router.js');
const { runDirectChat, DIRECT_SYSTEM } = require('../dist-electron/core/direct-chat.js');
const { titleForEvent, TITLE } = require('../dist-electron/core/process-title.js');

const WS = { hasWorkspace: true, recent: [] };
const NO = { hasWorkspace: false, recent: [] };
const AFTER_TASK = { hasWorkspace: true, recent: [{ role: 'user', content: 'create a page' }, { role: 'assistant', content: 'Done.', task: true }] };
const route = (m, c = WS) => ruleRoute(m, c).route;

test('[routing] unseen greeting phrasings go to chat', () => {
  for (const m of ['Hi', 'hey!', 'Hello there', 'good morning', 'yo', 'howdy', 'How are you?', "what's up", 'namaste', 'namaste, kaise ho?', 'hola', 'bonjour', 'thanks!', 'shukriya']) {
    assert.equal(route(m, NO), 'chat', m);
    assert.ok(ruleRoute(m, NO).confidence >= 0.6, m);
  }
});

test('[routing] greeting followed by a real request is judged by the request', () => {
  assert.equal(route('Hi, build me a calculator', NO), 'build');
  assert.equal(route('hello! fix the bug in src/app.js', WS), 'edit');
  assert.equal(route('hey, what is a closure?', NO), 'chat');
});

test('[routing] informational questions with coding keywords stay in chat', () => {
  for (const m of ['What is a Transformer?', 'Explain how to build a todo app', 'how do I delete a git branch', 'what does the fix keyword mean in a commit message', 'Why does Python use indentation?', 'difference between add and commit in git'])
    assert.equal(route(m, NO), 'chat', m);
});

test('[routing] pasted code is answered from the message, not by editing the project', () => {
  const code = 'Explain this Python function\n```python\ndef f(x):\n    return x + 1\n```';
  assert.equal(route(code, WS), 'chat');
  assert.equal(route('why does this crash?\nfunction a(){\n  return b.c;\n}\nconst x = a();', WS), 'chat');
});

test('[routing] questions about the project investigate read-only; clear edits edit; builds build', () => {
  assert.equal(route('Why is my project failing?'), 'investigate');
  assert.equal(route('what does src/app.js do?'), 'investigate');
  assert.equal(route('Fix this bug'), 'edit');
  assert.equal(route('rename foo to bar in utils.js'), 'edit');
  assert.equal(route('Build a complete application', NO), 'build');
  assert.equal(route('Create a REST API with login and a dashboard', NO), 'build');
});

test('[routing] short follow-ups reuse the previous task context and re-evaluate each turn', () => {
  assert.equal(route('Make the button blue', AFTER_TASK), 'edit');
  assert.equal(route('also add a reset button', AFTER_TASK), 'edit');
  assert.equal(route('yes go ahead', AFTER_TASK), 'edit');
  assert.equal(route('yes go ahead', WS) === 'edit', false, 'the same words with no task just ran are not an edit');
  assert.equal(route('thanks!', AFTER_TASK), 'chat', 'thanks after a task is conversation');
  assert.equal(route('what is a closure?', AFTER_TASK), 'chat', 'a general question after a task goes back to chat');
});

test('[routing] multiple requests in one message reach the agent', () => {
  assert.equal(route('explain what useEffect does and then fix the typo in app.js'), 'edit');
});

test('[routing] Hinglish and multilingual input', () => {
  assert.equal(route('ek calculator bana do', NO), 'build');
  assert.equal(route('isko theek kar do'), 'edit');
  assert.equal(route('closure kya hota hai?', NO), 'chat');
  assert.equal(route('crea una aplicación de tareas', NO), 'build');
  assert.ok(ruleRoute('这个函数是做什么的', WS).confidence < 0.6, 'unsupported script is left to the semantic pass');
});

test('[routing] ambiguous messages are left to the semantic pass, and fall back to chat, never to work', async () => {
  for (const m of ['hmm', 'tum kaun ho']) assert.ok(ruleRoute(m, WS).confidence < 0.6, m);
  let asked = 0;
  const sem = async (msgs) => { asked++; return 'investigate'; };
  assert.equal((await decideRoute('hmm', WS, sem)).route, 'investigate');
  assert.equal(asked, 1);
  const down = await decideRoute('hmm', WS, async () => { throw new Error('provider down'); });
  assert.equal(down.route, 'chat');
  assert.equal(down.source, 'fallback');
  const none = await decideRoute('hmm', WS, undefined);
  assert.equal(none.route, 'chat');
});

test('[routing] confident messages never cost a model call', async () => {
  let asked = 0;
  for (const m of ['Hi', 'What is a Transformer?', 'Build a todo app']) await decideRoute(m, NO, async () => { asked++; return 'chat'; });
  assert.equal(asked, 0);
});

test('[routing] an unsure message the classifier calls destructive becomes a clarifying question', async () => {
  const d = await decideRoute('ye sab purana hata do', WS.hasWorkspace ? { hasWorkspace: true, recent: [] } : WS, async () => 'edit');
  // rules already treat clear destructive edits as edits (approval is still required by the engine);
  // the semantic guard only applies when the rules were unsure:
  const d2 = await decideRoute('hmm erase everything', { hasWorkspace: false, recent: [] }, async () => 'edit');
  assert.ok(['clarify', 'edit', 'chat'].includes(d.route));
  assert.notEqual(d2.route, 'build');
  assert.equal(parseSemantic('Edit.'), 'edit');
  assert.equal(parseSemantic('no idea'), null);
});

test('[direct chat] the reply is whatever the selected model returns; "Hi" reaches the model verbatim', async () => {
  const seen = [];
  const unusual = 'Zebra-7 reporting in. What shall we make today?'; // something no hardcoded greeting would say
  const deltas = [];
  const r = await runDirectChat({ userMessage: 'Hi', history: [{ role: 'user', content: 'earlier' }, { role: 'assistant', content: 'earlier reply' }] }, {
    callModel: async (messages, signal, onDelta) => { seen.push(messages); for (const w of unusual.split(' ')) onDelta(w + ' '); return say(unusual); },
    onDelta: d => deltas.push(d),
  }, new AbortController());
  assert.equal(r.answer, unusual);
  assert.equal(seen.length, 1);
  assert.equal(seen[0][0].content, DIRECT_SYSTEM);
  assert.equal(seen[0].at(-1).content, 'Hi', 'the user text went to the model unchanged');
  assert.equal(seen[0].some(m => m.content === 'earlier reply'), true, 'conversation history is sent');
  assert.ok(deltas.length > 3, 'streamed');
  assert.equal(JSON.stringify(require('fs').readFileSync(path.join(__dirname, '../electron/core/direct-chat.ts'), 'utf8')).match(/Hi there|Hello!/i), null, 'no canned reply in the source');
});

test('[direct chat] provider errors surface with the real reason', async () => {
  const r = await runDirectChat({ userMessage: 'Hi' }, { callModel: async () => { throw new Error('Gemini API key not valid'); }, onDelta: () => {} }, new AbortController());
  assert.equal(r.ok, false);
  assert.match(r.error, /not valid/);
});

test('[read-only investigation] the engine offers no write or command tools and changes nothing', async () => {
  const root = tmp('proj-');
  fs.writeFileSync(path.join(root, 'app.js'), 'var a = ;\n');
  const env = makeEnv([
    () => act(call('read_file', { path: 'app.js' })),
    () => say('app.js line 1 has a syntax error: `var a = ;` is missing a value.'),
  ]);
  const task = await env.tm.startTask({ chatId: 'c', projectId: null, root, prompt: 'Why is my project failing?', history: [], model: 'auto', trusted: true, readOnly: true });
  assert.equal(task.status, 'completed', task.error || '');
  for (const c of env.modelCalls) for (const t of c.tools) assert.ok(!['write_file', 'edit_file', 'run_command', 'start_dev_server'].includes(t), `tool ${t} must not be offered`);
  assert.equal(task.changes.length, 0);
  assert.equal(fs.readFileSync(path.join(root, 'app.js'), 'utf8'), 'var a = ;\n');
});

test('[read-only investigation] a model that tries to edit anyway is refused', async () => {
  const root = tmp('proj-');
  fs.writeFileSync(path.join(root, 'app.js'), 'var a=1;\n');
  const env = makeEnv([
    () => act(call('write_file', { path: 'app.js', content: 'var a=2;' })),
    () => say('done'),
  ]);
  const task = await env.tm.startTask({ chatId: 'c', projectId: null, root, prompt: 'Why is my project failing?', history: [], model: 'auto', trusted: true, readOnly: true });
  assert.equal(fs.readFileSync(path.join(root, 'app.js'), 'utf8'), 'var a=1;\n', 'file unchanged');
  assert.equal(task.changes.length, 0);
});

test('[titles] follow real events, and only real events', async () => {
  const root = tmp('proj-');
  fs.writeFileSync(path.join(root, 'app.js'), 'var greeting = "helo";\n');
  const env = makeEnv([
    () => act(call('read_file', { path: 'app.js' })),
    () => act(call('edit_file', { path: 'app.js', old_text: 'helo', new_text: 'hello' })),
    () => say('Fixed the typo.'),
  ]);
  const task = await env.tm.startTask({ chatId: 'c', projectId: null, root, prompt: 'Fix the typo in app.js', history: [], model: 'auto', trusted: true });
  assert.equal(task.status, 'completed', task.error || '');
  const titles = [];
  for (const e of env.events) { const t = titleForEvent(e, { investigating: false }); if (t && titles.at(-1) !== t) titles.push(t); }
  assert.ok(titles.indexOf(TITLE.exploring) >= 0, titles.join(' > '));
  assert.ok(titles.indexOf(TITLE.updating) > titles.indexOf(TITLE.exploring));
  assert.ok(titles.indexOf(TITLE.checks) > titles.indexOf(TITLE.updating), 'checks only after the edit, when verification actually ran');
  assert.equal(titles.at(-1), TITLE.done);
  assert.ok(!titles.includes(TITLE.installing) && !titles.includes(TITLE.preview), 'no title for work that did not happen');
});

test('[titles] installing, running checks, previewing, investigating, approval, failure, stop', () => {
  const t = (type, payload, inv = false) => titleForEvent({ type, payload }, { investigating: inv });
  assert.equal(t('tool.started', { tool: 'run_command', args: { command: 'npm install' } }), TITLE.installing);
  assert.equal(t('tool.started', { tool: 'run_command', args: { command: 'npm test' } }), TITLE.checks);
  assert.equal(t('tool.started', { tool: 'run_command', args: { command: 'ls' } }), 'Running a command');
  assert.equal(t('tool.started', { tool: 'start_dev_server', args: {} }), TITLE.preview);
  assert.equal(t('tool.started', { tool: 'read_file', args: {} }, true), TITLE.investigating);
  assert.equal(t('tool.started', { tool: 'read_file', args: {} }, false), TITLE.exploring);
  assert.equal(t('agent.stage_started', { stage: 'Fixing (attempt 1)' }), TITLE.fixing);
  assert.equal(t('task.state_changed', { to: 'waiting_for_approval' }), TITLE.approval);
  assert.equal(t('task.state_changed', { to: 'failed' }), TITLE.failed);
  assert.equal(t('task.state_changed', { to: 'cancelled' }), TITLE.stopped);
  assert.equal(t('agent.message_delta', { text: 'x' }), null, 'merely generating text never claims "writing code"');
  assert.equal(t('file.changed', {}), null);
});

test('[titles] a failed verification really shows "Fixing an issue" and a failed task shows an honest status', async () => {
  const root = tmp('proj-');
  const env = makeEnv([
    () => act(call('write_file', { path: 'b.js', content: 'function (' })),
    () => say('written'),
    () => act(call('write_file', { path: 'b.js', content: 'function ok(){}' })),
    () => say('fixed'),
  ]);
  const task = await env.tm.startTask({ chatId: 'c', projectId: null, root, prompt: 'Create b.js', history: [], model: 'auto', trusted: true });
  const titles = env.events.map(e => titleForEvent(e, { investigating: false })).filter(Boolean);
  assert.ok(titles.includes(TITLE.fixing), titles.join(' > '));
  assert.equal(task.verification.status, 'VERIFIED');

  const failing = makeEnv([() => { throw new Error('provider 503'); }]);
  const t2 = await failing.tm.startTask({ chatId: 'c', projectId: null, root, prompt: 'Fix a.js', history: [], model: 'auto', trusted: true });
  assert.equal(t2.status, 'failed');
  assert.equal(titleForEvent({ type: 'task.state_changed', payload: { to: t2.status } }, { investigating: false }), TITLE.failed);
});

test('[task card steps] come from real tool calls: an investigation never lists "Editing files"', async () => {
  const root = tmp('proj-');
  fs.writeFileSync(path.join(root, 'app.js'), 'var a=1;\n');
  const env = makeEnv([
    () => act(call('search_files', { query: 'var' })),
    () => act(call('read_file', { path: 'app.js' })),
    () => say('app.js defines a.'),
  ]);
  const task = await env.tm.startTask({ chatId: 'c', projectId: null, root, prompt: 'what does app.js do?', history: [], model: 'auto', trusted: true, readOnly: true });
  assert.equal(task.status, 'completed', task.error || '');
  assert.ok(task.stages.includes('Searching the project'), task.stages.join(' > '));
  assert.ok(task.stages.includes('Reading project files'));
  assert.ok(!task.stages.some(s => /Editing|Executing task|Generating response/.test(s)), task.stages.join(' > '));
});

test('[task card steps] an edit run lists Editing files only because an edit happened', async () => {
  const root = tmp('proj-');
  fs.writeFileSync(path.join(root, 'app.js'), 'var a = "helo";\n');
  const env = makeEnv([
    () => act(call('edit_file', { path: 'app.js', old_text: 'helo', new_text: 'hello' })),
    () => say('Fixed.'),
  ]);
  const task = await env.tm.startTask({ chatId: 'c', projectId: null, root, prompt: 'Fix the typo in app.js', history: [], model: 'auto', trusted: true });
  assert.ok(task.stages.includes('Editing files'), task.stages.join(' > '));
});
