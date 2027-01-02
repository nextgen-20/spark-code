// Test harness: the REAL task engine, tool executor, command runner, verification
// and preview server, driven by a SCRIPTED model. The scripted model is a MOCK:
// it proves Spark's machinery behaves correctly, not that any real model can code.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventBus } = require('../../dist-electron/core/event-bus.js');
const { TaskStore } = require('../../dist-electron/core/task-store.js');
const { WorkspaceManager } = require('../../dist-electron/core/workspace-manager.js');
const { ApprovalManager } = require('../../dist-electron/core/approval-manager.js');
const { TaskManager } = require('../../dist-electron/core/task-manager.js');
const { ChangeManager } = require('../../dist-electron/change-manager.js');
const { createToolExecutor, TOOL_DEFINITIONS } = require('../../dist-electron/core/agent-tools.js');

const tmp = (p = 'spark-test-') => fs.mkdtempSync(path.join(os.tmpdir(), p));
const call = (name, args, id = `c${Math.random().toString(36).slice(2, 8)}`) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const say = (content) => ({ choices: [{ message: { role: 'assistant', content } }] });
const act = (...calls) => ({ choices: [{ message: { role: 'assistant', content: '', tool_calls: calls } }] });

/** steps: array of (ctx)=>response. ctx.messages is the live conversation. Last step repeats. */
function makeEnv(steps, opts = {}) {
  const bus = new EventBus();
  const events = [];
  bus.subscribe(e => events.push(e));
  const changes = new ChangeManager();
  const approvals = new ApprovalManager();
  const modelCalls = [];
  let i = 0;
  const runModel = async (params) => {
    modelCalls.push({ messages: JSON.parse(JSON.stringify(params.messages)), tools: params.tools.map(t => t.function.name) });
    const step = steps[Math.min(i++, steps.length - 1)];
    return step({ messages: params.messages, tools: params.tools, n: i });
  };
  const exec = createToolExecutor({
    recordChange: (id, c) => changes.record(id, c),
    search: async () => [],
    git: async () => ({ stdout: '' }),
    startBackground: () => ({ status: 'not-used-in-tests' }),
    getBackground: () => undefined,
    readPage: opts.readPage,
  });
  const tm = new TaskManager(bus, new TaskStore(tmp('store-')), changes, new WorkspaceManager(tmp('mem-')), approvals, TOOL_DEFINITIONS, runModel, exec);
  return { tm, events, approvals, modelCalls, changes };
}
const lastToolResult = (messages, name) => [...messages].reverse().find(m => m.role === 'tool' && m.name === name)?.content;
module.exports = { tmp, call, say, act, makeEnv, lastToolResult };
