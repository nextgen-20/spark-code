// ACCEPTANCE tests for the agent behaviours. MOCK model, REAL machinery
// (task engine, tools, file edits, command runner, verification, preview server).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp, call, say, act, makeEnv, lastToolResult } = require('./helpers/harness.cjs');
const { wantsToBuild } = require('../dist-electron/agent-brain.js');
const { prepareWorkspace, projectNameFromPrompt } = require('../dist-electron/core/managed-workspace.js');
const { PreviewManager, detectPreviewPlan } = require('../dist-electron/core/preview-manager.js');
const { looksLikeHandoff } = require('../dist-electron/core/task-manager.js');

const CALC_HTML = `<!doctype html><html><body><input id="d" readonly><button id="plus">+</button><button id="eq">=</button><script src="calc.js"></script></body></html>`;
const CALC_JS = `var d=document.getElementById('d');var a=0;document.getElementById('plus').onclick=function(){a=a+1;d.value=a};`;
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');

test('[acceptance 1] "Create a simple calculator": project created, files written, checked, previewed - no commands handed to the user', async () => {
  const base = tmp('projects-');
  const prompt = 'Create a simple calculator';
  assert.equal(wantsToBuild(prompt), true);
  const { root, project } = await prepareWorkspace({ root: '', prompt, baseDir: base }, wantsToBuild);
  assert.equal(project.name, 'Calculator');
  assert.ok(root.startsWith(base) && fs.statSync(root).isDirectory(), 'a managed workspace was created without the user picking a folder');

  const env = makeEnv([
    () => act(call('list_files', { recursive: true })),
    () => act(call('write_file', { path: 'index.html', content: CALC_HTML }), call('write_file', { path: 'calc.js', content: CALC_JS })),
    () => say('I built a calculator page with a display and buttons. The script passed its syntax check and the preview is running.'),
  ]);
  const task = await env.tm.startTask({ chatId: 'c1', projectId: project.id, root, prompt, history: [], model: 'auto', trusted: true });
  assert.equal(task.status, 'completed', task.error || '');
  assert.deepEqual(task.changes.sort(), ['calc.js', 'index.html']);
  assert.equal(task.verification.status, 'VERIFIED', JSON.stringify(task.verification));
  assert.ok(!/```/.test(task.finalResponse), 'no code or commands handed to the user');

  const plan = await detectPreviewPlan(root);
  assert.equal(plan.kind, 'static');
  const pm = new PreviewManager();
  try {
    const { url } = await pm.startStatic(root);
    const res = await fetch(url);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /<button id="plus">/);
    assert.match(html, /__spark\/version/, 'live-reload hook present');
    assert.equal((await fetch(url + '.env')).status, 403);
    assert.equal((await fetch(url + '../../etc/passwd')).status === 200, false);
  } finally { await pm.stopAll(); }
});

test('[acceptance 2] "Fix this error": inspects, edits only what is needed, verification runs and passes', async () => {
  const root = tmp('proj-');
  fs.writeFileSync(path.join(root, 'index.html'), CALC_HTML);
  fs.writeFileSync(path.join(root, 'calc.js'), `var a=0;\ndocument.getElementById('plus').onclick=function(){ a=a+1;\n`); // syntax error
  const env = makeEnv([
    () => act(call('read_file', { path: 'calc.js' })),
    ({ messages }) => {
      assert.match(lastToolResult(messages, 'read_file'), /1\tvar a=0;/, 'file was read with line numbers');
      return act(call('edit_file', { path: 'calc.js', old_text: "onclick=function(){ a=a+1;\n", new_text: "onclick=function(){ a=a+1; };\n" }));
    },
    () => say('The click handler was missing its closing brace. I added it and the script now passes its syntax check.'),
  ]);
  const task = await env.tm.startTask({ chatId: 'c', projectId: null, root, prompt: 'Fix this error: the page is broken', history: [], model: 'auto', trusted: true });
  assert.equal(task.status, 'completed', task.error || '');
  assert.deepEqual(task.changes, ['calc.js']);
  assert.equal(read(root, 'index.html'), CALC_HTML, 'unrelated file untouched');
  assert.equal(task.verification.status, 'VERIFIED');
  assert.ok(task.diffs[0].path === 'calc.js');
});

test('[acceptance 2b] a wrong first fix fails verification; the real error goes back to the model, which fixes it', async () => {
  const root = tmp('proj-');
  fs.writeFileSync(path.join(root, 'calc.js'), `var a = (1 + ;\n`);
  const env = makeEnv([
    () => act(call('edit_file', { path: 'calc.js', old_text: 'var a = (1 + ;', new_text: 'var a = (1 + 2;' })), // still broken
    () => say('Fixed.'),
    ({ messages }) => {
      const failure = messages.filter(m => m.role === 'user').at(-1).content;
      assert.match(failure, /automated check failed/);
      assert.match(failure, /calc\.js has a syntax error/, 'the REAL error text is passed back');
      return act(call('edit_file', { path: 'calc.js', old_text: 'var a = (1 + 2;', new_text: 'var a = (1 + 2);' }));
    },
    () => say('Now it parses.'),
  ]);
  const task = await env.tm.startTask({ chatId: 'c', projectId: null, root, prompt: 'fix the error in calc.js', history: [], model: 'auto', trusted: true });
  assert.equal(task.status, 'completed', task.error || '');
  assert.equal(task.verification.status, 'VERIFIED');
  assert.equal(read(root, 'calc.js').trim(), 'var a = (1 + 2);');
});

test('[acceptance 3] "Add a button to this page": targeted edit on the existing project; running preview reflects it', async () => {
  const root = tmp('proj-');
  fs.writeFileSync(path.join(root, 'index.html'), CALC_HTML);
  fs.writeFileSync(path.join(root, 'calc.js'), CALC_JS);
  const pm = new PreviewManager();
  try {
    const { url } = await pm.startStatic(root);
    const v1 = await (await fetch(url + '__spark/version')).text();
    assert.doesNotMatch(await (await fetch(url)).text(), /id="clear"/);
    await new Promise(r => setTimeout(r, 30));
    const env = makeEnv([
      () => act(call('read_file', { path: 'index.html' })),
      () => act(call('edit_file', { path: 'index.html', old_text: '<button id="eq">=</button>', new_text: '<button id="eq">=</button><button id="clear">C</button>' })),
      () => say('I added a Clear button next to the equals button.'),
    ]);
    const task = await env.tm.startTask({ chatId: 'c', projectId: null, root, prompt: 'Add a button to this page', history: [], model: 'auto', trusted: true });
    assert.equal(task.status, 'completed', task.error || '');
    assert.deepEqual(task.changes, ['index.html']);
    assert.equal(task.diffs[0].addedLines >= 1, true);
    assert.equal(read(root, 'calc.js'), CALC_JS, 'only the needed file changed');
    const second = await pm.startStatic(root);
    assert.equal(second.reused, true, 'same preview server is reused (same project and port)');
    assert.match(await (await fetch(url)).text(), /id="clear"/);
    const v2 = await (await fetch(url + '__spark/version')).text();
    assert.notEqual(v1, v2, 'version changes so the open preview reloads itself');
  } finally { await pm.stopAll(); }
});

test('[acceptance 4a] a failing command is reported with its real result and exit code', async () => {
  const root = tmp('proj-');
  const env = makeEnv([
    () => act(call('run_command', { command: 'node -e "console.error(\'boom: cannot find module x\'); process.exit(3)"' })),
    ({ messages }) => {
      const r = JSON.parse(lastToolResult(messages, 'run_command'));
      assert.equal(r.success, false); assert.equal(r.exitCode, 3);
      assert.match(r.stderr, /boom: cannot find module x/);
      assert.match(r.note, /FAILED with exit code 3/);
      return say(`The command failed: ${r.stderr.trim()}`);
    },
  ]);
  const task = await env.tm.startTask({ chatId: 'c', projectId: null, root, prompt: 'run the checks for this project', history: [], model: 'auto', trusted: true });
  assert.match(task.finalResponse, /boom: cannot find module x/);
});

test('[acceptance 4b] a model that claims success while the check still fails cannot hide it', async () => {
  const root = tmp('proj-');
  fs.writeFileSync(path.join(root, 'app.js'), 'var x = ;\n');
  const env = makeEnv([() => say('All done, everything works perfectly!')]);
  const task = await env.tm.startTask({ chatId: 'c', projectId: null, root, prompt: 'build a script app.js that works', history: [], model: 'auto', trusted: true });
  // nothing changed through tools -> nothing to verify; now force a change that is broken:
  const env2 = makeEnv([
    () => act(call('write_file', { path: 'broken.js', content: 'function ( {' })),
    () => say('All done, everything works perfectly!'),
  ]);
  const t2 = await env2.tm.startTask({ chatId: 'c', projectId: null, root: tmp('proj-'), prompt: 'create a script', history: [], model: 'auto', trusted: true });
  assert.equal(t2.verification.status, 'FAILED');
  assert.match(t2.finalResponse, /final check still fails/i);
  assert.match(t2.finalResponse, /broken\.js has a syntax error/);
  assert.equal(task.changes.length, 0);
});

test('[acceptance 4c] code handed to the user instead of acting: Spark pushes the model to use its tools', async () => {
  assert.equal(looksLikeHandoff('Create a file index.html and paste this:\n```html\n<p>hi</p>\n```\nThen run npm start in your terminal.'), true);
  assert.equal(looksLikeHandoff('Here is how a closure works:\n```js\nfunction a(){}\n```'), false);
  const root = tmp('proj-');
  const env = makeEnv([
    () => say('Create index.html and paste this into it:\n```html\n<h1>Hello</h1>\n```\nThen open it in your browser.'),
    ({ messages }) => {
      assert.match(messages.at(-1).content, /Do not give me code or commands/);
      return act(call('write_file', { path: 'index.html', content: '<h1>Hello</h1>' }));
    },
    () => say('I created index.html with a heading.'),
  ]);
  const task = await env.tm.startTask({ chatId: 'c', projectId: null, root, prompt: 'make a hello page', history: [], model: 'auto', trusted: true });
  assert.deepEqual(task.changes, ['index.html']);
  assert.equal(read(root, 'index.html'), '<h1>Hello</h1>');
  assert.ok(!/```/.test(task.finalResponse));
});

test('[loop] running out of steps produces an honest summary, not a stale half-sentence', async () => {
  const root = tmp('proj-');
  fs.writeFileSync(path.join(root, 'a.txt'), 'x');
  const env = makeEnv([
    ({ tools, messages }) => tools.length === 0 ? say('The files were listed but the task was not completed. Next, edit them.') : act(call('list_files', {})),
  ]);
  const task = await env.tm.startTask({ chatId: 'c', projectId: null, root, prompt: 'build a big app step by step', history: [], model: 'auto', trusted: true });
  assert.match(task.finalResponse, /ran out of steps/i);
  assert.match(task.finalResponse, /not completed/);
  assert.equal(env.modelCalls.at(-1).tools.length, 0, 'the wrap-up call has no tools');
});

test('[permissions] package installs need approval; denying runs nothing', async () => {
  const root = tmp('proj-');
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"t"}');
  const env = makeEnv([
    () => act(call('run_command', { command: 'npm install left-pad' })),
    ({ messages }) => say(lastToolResult(messages, 'run_command')),
  ]);
  const p = env.tm.startTask({ chatId: 'c', projectId: null, root, prompt: 'install left-pad and use it', history: [], model: 'auto', trusted: true });
  let pending = [];
  for (let i = 0; i < 100 && !pending.length; i++) { await new Promise(r => setTimeout(r, 30)); pending = env.approvals.listPending(); }
  assert.equal(pending.length, 1, 'approval was requested');
  assert.match(pending[0].summary, /npm install left-pad/);
  env.approvals.respond({ approvalId: pending[0].approvalId, decision: 'deny', scope: 'once' });
  const task = await p;
  assert.match(task.finalResponse, /denied/i);
  assert.equal(fs.existsSync(path.join(root, 'node_modules')), false);
});

test('[naming] project names come from the request, not from filler words', () => {
  assert.equal(projectNameFromPrompt('Create a simple calculator'), 'Calculator');
  assert.equal(projectNameFromPrompt('make me a tic tac toe game'), 'Tic Tac Toe');
  assert.equal(projectNameFromPrompt('!!!'), 'Project');
  assert.equal(wantsToBuild('what does this function do?'), false);
  assert.equal(wantsToBuild('build a todo app with react'), true);
});
