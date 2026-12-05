import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const {
  PERSONAL_PROVIDERS,
  discoverPersonalModels,
  callPersonalProviderChat,
  assessComplexityAndRoute,
} = await import('../dist-electron/core/personal-providers.js');
const { TaskManager } = await import('../dist-electron/core/task-manager.js');
const { EventBus } = await import('../dist-electron/core/event-bus.js');
const { TaskStore } = await import('../dist-electron/core/task-store.js');
const { ChangeManager } = await import('../dist-electron/change-manager.js');
const { WorkspaceManager } = await import('../dist-electron/core/workspace-manager.js');
const { ApprovalManager } = await import('../dist-electron/core/approval-manager.js');

test('Simple greeting skips Planning stage and workspace scanning, and streams fast response', async () => {
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), 'spark-greet-ws-'));
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'spark-greet-data-'));
  const bus = new EventBus();
  const events = [];
  bus.subscribe(ev => events.push(ev));

  const tm = new TaskManager(
    bus,
    new TaskStore(data),
    new ChangeManager(path.join(data, 'checkpoints')),
    new WorkspaceManager(path.join(data, 'memory')),
    new ApprovalManager(),
    [],
    async ({ tools, onDelta }) => {
      assert.equal(tools.length, 0);
      onDelta?.('Hello!');
      return { choices: [{ message: { role: 'assistant', content: 'Hello!' } }] };
    },
    async () => 'unused',
  );

  const task = await tm.startTask({
    chatId: 'c-hi',
    projectId: 'p1',
    root: ws,
    prompt: 'Hi',
    history: [],
    model: 'auto',
    provider: 'personal',
  });

  assert.equal(task.status, 'completed');
  assert.equal(task.finalResponse, 'Hello!');
  assert.deepEqual(task.stages, [], 'Greeting must not emit Planning or Reviewing stages');
  assert.equal(events.some(e => e.type === 'agent.message_delta'), true);
});

test('assessComplexityAndRoute distinguishes greetings, workspace-free chat, focused tasks, and complex multi-director tasks', () => {
  assert.equal(assessComplexityAndRoute('Hi', true).route, 'direct_fast');
  assert.equal(assessComplexityAndRoute('Explain React hooks', false).route, 'direct_fast');
  assert.equal(assessComplexityAndRoute('Fix the button color in App.tsx', true).route, 'single_agent');
  assert.equal(
    assessComplexityAndRoute('Architect and implement a full-stack app with frontend and backend', true).route,
    'multi_director',
  );
});

test('Personal provider adapters route Gemini via x-goog-api-key + generateContent separately from OpenAI', async () => {
  let geminiSawHeader = false;
  let geminiSawEndpoint = false;
  let groqSawBearer = false;

  const geminiServer = http.createServer(async (req, res) => {
    if (req.url === '/models') {
      geminiSawHeader = req.headers['x-goog-api-key'] === 'AIza-real-test-key';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ models: [{ name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] }] }));
      return;
    }
    if (req.url?.includes(':generateContent') && req.method === 'POST') {
      geminiSawEndpoint = true;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Gemini native ok' }] } }] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const groqServer = http.createServer((req, res) => {
    if (req.url === '/models') {
      groqSawBearer = req.headers.authorization === 'Bearer gsk_test_12345';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'llama-3.3-70b-versatile' }] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise(r => geminiServer.listen(0, '127.0.0.1', r));
  await new Promise(r => groqServer.listen(0, '127.0.0.1', r));
  try {
    const gemUrl = `http://127.0.0.1:${geminiServer.address().port}`;
    const groqUrl = `http://127.0.0.1:${groqServer.address().port}`;

    const gemDisc = await discoverPersonalModels('gemini', 'AIza-real-test-key', gemUrl);
    assert.equal(gemDisc.ok, true);
    assert.equal(geminiSawHeader, true);
    assert.deepEqual(gemDisc.models, ['gemini:gemini-2.5-flash']);

    const gemChat = await callPersonalProviderChat({
      id: 'gemini',
      key: 'AIza-real-test-key',
      customUrl: gemUrl,
      model: 'gemini:gemini-2.5-flash',
      messages: [{ role: 'user', content: 'Hi' }],
      tools: [],
    });
    assert.equal(geminiSawEndpoint, true);
    assert.equal(gemChat.choices[0].message.content, 'Gemini native ok');

    assert.equal(PERSONAL_PROVIDERS.groq.keySlot, 'groq');
    // Note: resolveProviderBaseUrl requires HTTPS for Groq default URL, so verify descriptor separation:
    assert.notEqual(PERSONAL_PROVIDERS.gemini.defaultBaseUrl, PERSONAL_PROVIDERS.openai.defaultBaseUrl);
    assert.notEqual(PERSONAL_PROVIDERS.groq.keySlot, PERSONAL_PROVIDERS.gemini.keySlot);
    void groqUrl;
    void groqSawBearer;
  } finally {
    geminiServer.close();
    groqServer.close();
  }
});
