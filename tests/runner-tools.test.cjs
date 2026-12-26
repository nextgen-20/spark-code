// REAL unit tests (no model): command runner and file tools.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp } = require('./helpers/harness.cjs');
const cr = require('../dist-electron/core/command-runner.js');
const ft = require('../dist-electron/core/file-tools.js');
const isWin = process.platform === 'win32';

test('[runner] successful command returns output and exit code 0', async () => {
  const r = await cr.runCommand({ command: 'node -e "console.log(41+1)"', cwd: tmp() });
  assert.equal(r.exitCode, 0); assert.match(r.stdout, /42/);
});
test('[runner] failing command reports its real exit code and stderr', async () => {
  const r = await cr.runCommand({ command: 'node -e "console.error(\'nope\');process.exit(7)"', cwd: tmp() });
  assert.equal(r.exitCode, 7); assert.match(r.stderr, /nope/);
});
test('[runner] a hung command is stopped at the timeout', async () => {
  const t0 = Date.now();
  const r = await cr.runCommand({ command: 'node -e "setInterval(()=>{},1000)"', cwd: tmp(), timeoutMs: 700 });
  assert.equal(r.timedOut, true); assert.equal(r.exitCode, 124);
  assert.ok(Date.now() - t0 < 6000);
});
test('[runner] the whole process tree is killed, not just the shell', { skip: isWin && 'posix pid check' }, async () => {
  const dir = tmp();
  const r = await cr.runCommand({ command: `sh -c 'sleep 60 & echo $! > child.pid; wait'`, cwd: dir, timeoutMs: 700 });
  assert.equal(r.timedOut, true);
  const pid = Number(fs.readFileSync(path.join(dir, 'child.pid'), 'utf8'));
  await new Promise(r => setTimeout(r, 300));
  const alive = () => { try { process.kill(pid, 0); } catch { return false; } try { return !/^\d+ \(.*\) Z/.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return true; } };
  assert.equal(alive(), false, 'grandchild must be dead (a zombie awaiting reaping counts as dead)');
});
test('[runner] huge output is capped (head and tail kept)', async () => {
  const r = await cr.runCommand({ command: 'node -e "for(let i=0;i<60000;i++)console.log(\'line\'+i)"', cwd: tmp() });
  assert.equal(r.truncated, true);
  assert.ok(r.stdout.length < 100_000);
  assert.match(r.stdout, /line0\b/); assert.match(r.stdout, /line59999/); assert.match(r.stdout, /omitted/);
});
test('[runner] abort signal stops the command', async () => {
  const ac = new AbortController();
  const p = cr.runCommand({ command: 'node -e "setInterval(()=>{},1000)"', cwd: tmp(), signal: ac.signal });
  setTimeout(() => ac.abort(), 200);
  const r = await p; assert.equal(r.aborted, true);
});
test('[runner] secrets are redacted from output and not passed through the environment', async () => {
  process.env.SOME_PROVIDER_API_KEY = 'ENVSECRET123456789';
  process.env.SPARK_CODE_API_URL = 'http://example.invalid';
  try {
    const r = await cr.runCommand({ command: 'node -e "console.log(process.env.SOME_PROVIDER_API_KEY||\'unset\', process.env.SPARK_CODE_API_URL||\'unset\');console.log(\'key \'+\'AIza\'+\'SyA1234567890abcdefghijklmnopqrstuvw and \'+\'sk\'+\'-abcdefghijklmnopqrstuvwxyz123\')"', cwd: tmp() });
    assert.match(r.stdout, /unset unset/);
    assert.doesNotMatch(r.stdout, /AIzaSyA1234567890|sk-abcdefghijkl/);
    assert.match(r.stdout, /\[redacted\]/);
  } finally { delete process.env.SOME_PROVIDER_API_KEY; delete process.env.SPARK_CODE_API_URL; }
});
test('[runner] install commands are recognised (approval + longer timeout)', () => {
  for (const c of ['npm install', 'npm i left-pad', 'pnpm add x', 'yarn add x', 'pip install requests', 'npm ci']) assert.equal(cr.isInstallCommand(c), true, c);
  for (const c of ['npm test', 'npm run build', 'node app.js', 'git status']) assert.equal(cr.isInstallCommand(c), false, c);
});
test('[approval] assessCommandRisk requires approval for installs and blocks destructive commands', () => {
  const { assessCommandRisk } = require('../dist-electron/permissions.js');
  assert.equal(assessCommandRisk('npm install x', true).allowed, false);
  assert.equal(assessCommandRisk('rm -rf /', true).allowed, false);
  assert.equal(assessCommandRisk('npm test', true).allowed, true);
});

test('[edit] exact replacement; ambiguous, missing and no-op edits fail with actionable messages', async () => {
  const root = tmp(); fs.writeFileSync(path.join(root, 'a.txt'), 'one\ntwo\ntwo\n');
  await assert.rejects(ft.applyEdit(root, 'a.txt', 'two', 'X'), /appears 2 times/);
  await assert.rejects(ft.applyEdit(root, 'a.txt', 'three', 'X'), /not found/);
  await assert.rejects(ft.applyEdit(root, 'a.txt', 'one', 'one'), /identical/);
  await assert.rejects(ft.applyEdit(root, 'missing.txt', 'a', 'b'), /does not exist/);
  const r = await ft.applyEdit(root, 'a.txt', 'one', 'uno');
  assert.equal(r.replacements, 1); assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'uno\ntwo\ntwo\n');
  const all = await ft.applyEdit(root, 'a.txt', 'two', 'dos', true);
  assert.equal(all.replacements, 2);
});
test('[edit] CRLF files keep their line endings', async () => {
  const root = tmp(); fs.writeFileSync(path.join(root, 'w.txt'), 'a\r\nb\r\nc\r\n');
  await ft.applyEdit(root, 'w.txt', 'b\nc', 'B\nC');
  assert.equal(fs.readFileSync(path.join(root, 'w.txt'), 'utf8'), 'a\r\nB\r\nC\r\n');
});
test('[edit] cannot escape the project or touch credential files', async () => {
  const root = tmp(); fs.writeFileSync(path.join(root, '.env'), 'KEY=1');
  await assert.rejects(ft.applyEdit(root, '../outside.txt', 'a', 'b'));
  await assert.rejects(ft.applyEdit(root, '.env', 'KEY=1', 'KEY=2'), /credentials/);
  await assert.rejects(ft.readRange(root, '.env'), /credentials/);
});
test('[read] line ranges and recursive tree skip noise', async () => {
  const root = tmp(); fs.mkdirSync(path.join(root, 'src')); fs.mkdirSync(path.join(root, 'node_modules'));
  fs.writeFileSync(path.join(root, 'src', 'a.js'), Array.from({ length: 10 }, (_, i) => `l${i + 1}`).join('\n'));
  fs.writeFileSync(path.join(root, 'node_modules', 'x.js'), '');
  const out = await ft.readRange(root, 'src/a.js', 3, 5);
  assert.match(out, /3\tl3/); assert.match(out, /5\tl5/); assert.doesNotMatch(out, /\t l6/); assert.match(out, /start_line=6/);
  const tree = await ft.listTree(root, '.', { recursive: true });
  assert.deepEqual(tree.entries.map(e => e.path).sort(), ['src', 'src/a.js']);
});
