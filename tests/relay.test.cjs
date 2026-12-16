'use strict';

/**
 * In-process DSH relay tests. No real DSH process or model is called here; a
 * deterministic backend is wired to the relay's SDK-facing streams, matching
 * how @deepseek-ai/dsh-acp mounts after the DSH plugin publishes readiness.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const crypto = require('node:crypto');

const pluginRoot = path.resolve(__dirname, '..', 'DeepSeekAcpResume');
const { installInProcessRelay } = require(path.join(pluginRoot, 'lib', 'relay.cjs'));
const { isDeepSeekAcpResumeEnabled, readRowDisabledOverride, PACKAGE_NAME } = require(path.join(pluginRoot, 'lib', 'enablement.cjs'));
const workRoot = path.join(path.resolve(pluginRoot, '..'), '.dsh-work');
fs.mkdirSync(workRoot, { recursive: true });
const tempRoot = fs.mkdtempSync(path.join(workRoot, 'dsh-relay-test-'));
let passed = 0;

async function test(name, body) {
  await body();
  passed += 1;
  process.stdout.write(`PASS ${name}\n`);
}

function makePassThroughInbox(stream) {
  let buffer = '';
  const queue = [];
  const waiters = [];
  const flush = () => {
    while (waiters.length > 0) {
      const waiter = waiters[0];
      const index = queue.findIndex(message => waiter.predicate(message));
      if (index === -1) break;
      const [message] = queue.splice(index, 1);
      waiters.shift();
      clearTimeout(waiter.timer);
      waiter.resolve(message);
    }
  };
  stream.on('data', chunk => {
    buffer += chunk.toString('utf8');
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (!line.trim()) continue;
      queue.push(JSON.parse(line));
    }
    flush();
  });
  return {
    send: message => stream.write(`${JSON.stringify(message)}\n`),
    queue,
    next(predicate = () => true, timeoutMs = 3000) {
      return new Promise((resolve, reject) => {
        const waiter = { predicate, resolve, timer: setTimeout(() => {
          const index = waiters.indexOf(waiter);
          if (index !== -1) waiters.splice(index, 1);
          reject(new Error(`Timed out waiting for message. queue=${JSON.stringify(queue).slice(0, 600)}`));
        }, timeoutMs) };
        waiters.push(waiter);
        flush();
      });
    },
  };
}

function createRelayHarness(env, backendLog, options = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  const relay = installInProcessRelay({
    input,
    output,
    stateDir: env.DSH_ACP_RESUME_HOME,
    dshHome: env.DSH_HOME,
    env,
    ...(options.isEnabled ? { isEnabled: options.isEnabled } : {}),
  });
  const client = makePassThroughInbox(output);
  const backend = makePassThroughInbox(relay.sdkInput);
  // Inbound client bytes travel on the real input stream; the inbox above
  // observes only the relay's writes back to the client.
  client.send = message => input.write(`${JSON.stringify(message)}\n`);
  let promptCount = 0;
  let closed = false;

  const backendSend = message => relay.sdkOutput.write(`${JSON.stringify(message)}\n`);
  const update = (sessionId, payload) => backendSend({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: payload } });

  (async () => {
    while (!closed) {
      let message;
      try { message = await backend.next(); } catch { break; }
      if (closed) break;
      backendLog.push(message);
      const { id, method, params = {} } = message;
      if (!method) continue;
      if (method === 'initialize') {
        backendSend({ jsonrpc: '2.0', id, result: {
          protocolVersion: 1,
          agentInfo: { name: 'mock-in-process-dsh-acp', version: '1.0.0' },
          agentCapabilities: { mcpCapabilities: { http: true }, sessionCapabilities: { resume: {}, list: {}, close: {} } },
          authMethods: [],
        } });
      } else if (method === 'session/new') {
        backendSend({ jsonrpc: '2.0', id, result: { sessionId: `inproc-${crypto.randomUUID()}`, configOptions: [{ id: 'model', currentValue: 'mock-model' }] } });
      } else if (method === 'session/resume') {
        assert.ok(!('replayFrom' in params));
        update(params.sessionId, { sessionUpdate: 'session_info_update', title: 'AFTER_LOAD_RESPONSE' });
        backendSend({ jsonrpc: '2.0', id, result: { configOptions: [{ id: 'model', currentValue: 'mock-model' }] } });
      } else if (method === 'session/prompt') {
        const text = (params.prompt || []).filter(block => block.type === 'text').map(block => block.text).join('');
        if (text.includes('REJECTED_PROMPT')) {
          backendSend({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Simulated prompt admission failure' } });
          continue;
        }
        promptCount += 1;
        const messageId = `answer-${promptCount}`;
        if (promptCount === 1) {
          update(params.sessionId, { sessionUpdate: 'agent_thought_chunk', messageId, content: { type: 'text', text: 'thinking' } });
          update(params.sessionId, { sessionUpdate: 'tool_call', toolCallId: 'tool-1', title: 'mock_tool', kind: 'other', status: 'in_progress', rawInput: { x: 1 } });
          update(params.sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'tool-1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'tool result' } }] });
          update(params.sessionId, { sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text: 'FIRST_REPLY' } });
        } else {
          update(params.sessionId, { sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text: 'SECOND_REPLY' } });
        }
        update(params.sessionId, { sessionUpdate: 'usage_update', used: 5, size: 100 });
        backendSend({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
      } else if (method === 'session/close') {
        backendSend({ jsonrpc: '2.0', id, result: {} });
      } else {
        backendSend({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
      }
    }
  })().catch(error => { throw error; });

  return {
    input, output, relay, client, backend,
    dispose() {
      closed = true;
      if (!relay.sdkInput.destroyed) relay.sdkInput.end();
      relay.dispose();
    },
  };
}

async function testEnablementState() {
  assert.equal(readRowDisabledOverride('[]\n'), undefined);
  assert.equal(readRowDisabledOverride('- id: deepseek-acp-resume\n  disabled: true\n'), true);
  assert.equal(readRowDisabledOverride('- id: deepseek-acp-resume\n  disabled: false\n'), false);
  assert.equal(readRowDisabledOverride([
    '- id: other-plugin',
    '  disabled: true',
    '- id: deepseek-acp-resume',
    '  disabled: true',
    '- id: deepseek-acp-resume',
    '  disabled: false',
    '',
  ].join('\n')), false);
  assert.equal(readRowDisabledOverride('- insert:\n    - id: deepseek-acp-resume\n      disabled: true\n'), undefined);

  const dshHome = path.join(tempRoot, 'switch-dsh-home');
  const desktop = path.join(dshHome, 'profiles', 'desktop');
  const options = { desktopProfile: desktop };
  assert.equal(isDeepSeekAcpResumeEnabled(options), true, 'no desktop profile = headless fallback on');
  fs.mkdirSync(desktop, { recursive: true });
  const writeManifest = bundles => fs.writeFileSync(path.join(desktop, 'package.json'), JSON.stringify({ dsh: { profile: { bundles } } }));
  writeManifest(['@deepseek-ai/dsh-base']);
  assert.equal(isDeepSeekAcpResumeEnabled(options), false, 'bundle not selected in desktop profile');
  writeManifest(['@deepseek-ai/dsh-base', PACKAGE_NAME]);
  assert.equal(isDeepSeekAcpResumeEnabled(options), true, 'selected bundle defaults on');
  fs.writeFileSync(path.join(desktop, 'cordis.patch.yml'), '- id: deepseek-acp-resume\n  disabled: true\n');
  assert.equal(isDeepSeekAcpResumeEnabled(options), false, 'row switch off');
  fs.writeFileSync(path.join(desktop, 'cordis.patch.yml'), '- id: deepseek-acp-resume\n  disabled: false\n');
  assert.equal(isDeepSeekAcpResumeEnabled(options), true, 'row switch on');
  writeManifest(['@deepseek-ai/dsh-base']);
  assert.equal(isDeepSeekAcpResumeEnabled(options), false, 'bundle-level switch off wins');
}

async function testLiveSwitchControl() {
  const stateDir = path.join(tempRoot, 'switch-state');
  const dshHome = path.join(tempRoot, 'switch-home');
  const desktop = path.join(dshHome, 'profiles', 'desktop');
  fs.mkdirSync(desktop, { recursive: true });
  const patchFile = path.join(desktop, 'cordis.patch.yml');
  fs.writeFileSync(path.join(desktop, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', PACKAGE_NAME] } } }));
  fs.writeFileSync(patchFile, '- id: deepseek-acp-resume\n  disabled: true\n');
  const env = { DSH_ACP_RESUME_HOME: stateDir, DSH_HOME: dshHome, DSH_ACP_RESUME_DEBUG: '1' };
  const backendLog = [];
  const harness = createRelayHarness(env, backendLog, { isEnabled: () => isDeepSeekAcpResumeEnabled({ desktopProfile: desktop }) });
  const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } } };
  harness.client.send(init);
  const initOff = await harness.client.next(m => m.id === 1);
  assert.equal(initOff.result.agentCapabilities.loadSession, undefined, 'OFF: initialize remains the stock response');
  const cwd = path.join(tempRoot, 'switch-workspace');
  fs.mkdirSync(cwd, { recursive: true });
  const sid = 'switch-session';
  harness.client.send({ jsonrpc: '2.0', id: 2, method: 'session/load', params: { sessionId: sid, cwd, mcpServers: [] } });
  const offLoad = await harness.client.next(m => m.id === 2);
  assert.match(offLoad.error.message, /Method not found: session\/load/);
  assert.equal(backendLog.filter(m => m.method === 'session/load').length, 1, 'OFF forwards the original method to stock server');

  // Flip the persisted switch ON while this same ACP processs is running.
  fs.writeFileSync(patchFile, '- id: deepseek-acp-resume\n  disabled: false\n');
  harness.client.send({ jsonrpc: '2.0', id: 3, method: 'session/load', params: { sessionId: sid, cwd, mcpServers: [] } });
  let onLoad;
  while (!onLoad) {
    const m = await harness.client.next();
    if (m.id === 3) onLoad = m;
  }
  assert.ok(onLoad.result, `ON load should succeed: ${JSON.stringify(onLoad)}`);
  assert.ok(Array.isArray(onLoad.result.configOptions));
  assert.equal(backendLog.filter(m => m.method === 'session/load').length, 1, 'ON intercepts load instead of forwarding it');
  assert.ok(backendLog.some(m => m.method === 'session/resume' && m.params.sessionId === sid));
  const late = await harness.client.next(m => m.method === 'session/update' && m.params.update.sessionUpdate === 'session_info_update');
  assert.equal(late.params.update.title, 'AFTER_LOAD_RESPONSE');

  // Flip OFF again on the same running process: next load is stock again.
  fs.writeFileSync(patchFile, '- id: deepseek-acp-resume\n  disabled: true\n');
  harness.client.send({ jsonrpc: '2.0', id: 4, method: 'session/load', params: { sessionId: sid, cwd, mcpServers: [] } });
  const offAgain = await harness.client.next(m => m.id === 4);
  assert.match(offAgain.error.message, /Method not found: session\/load/);
  assert.equal(backendLog.filter(m => m.method === 'session/load').length, 2, 'OFF again returns to raw stock behavior');
  harness.dispose();
  const diagnostic = fs.readFileSync(path.join(stateDir, 'relay.log'), 'utf8');
  assert.match(diagnostic, /compatibility switch is OFF/);
  assert.match(diagnostic, /compatibility switch is ON/);
}

async function runRoundTrip() {
  const stateDir = path.join(tempRoot, 'state');
  const dshHome = path.join(tempRoot, 'home');
  fs.mkdirSync(dshHome, { recursive: true });
  const env = { DSH_ACP_RESUME_HOME: stateDir, DSH_HOME: dshHome, DSH_ACP_RESUME_DEBUG: '1' };
  const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } } };
  const cwd = path.join(tempRoot, 'workspace');
  fs.mkdirSync(cwd, { recursive: true });

  const run1Log = [];
  const first = createRelayHarness(env, run1Log);
  first.client.send(init);
  const initialized = await first.client.next(m => m.id === 1);
  assert.ok(initialized.result, `initialize did not return a result: ${JSON.stringify(initialized)}`);
  assert.equal(initialized.result.agentCapabilities.loadSession, true);
  assert.equal(initialized.result.protocolVersion, 1);
  assert.equal(initialized.result.agentInfo.name, 'mock-in-process-dsh-acp');

  first.client.send({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd, mcpServers: [] } });
  const created = await first.client.next(m => m.id === 2);
  const sessionId = created.result.sessionId;

  first.client.send({ jsonrpc: '2.0', id: 3, method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text: 'first prompt' }] } });
  const live = [];
  let liveResponse;
  while (!liveResponse) {
    const m = await first.client.next();
    if (m.id === 3) liveResponse = m;
    else if (m.method === 'session/update') live.push(m.params.update);
  }
  assert.equal(liveResponse.result.stopReason, 'end_turn');
  assert.deepEqual(live.map(u => u.sessionUpdate), ['agent_thought_chunk', 'tool_call', 'tool_call_update', 'agent_message_chunk', 'usage_update']);

  first.client.send({ jsonrpc: '2.0', id: 4, method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text: 'REJECTED_PROMPT' }] } });
  const rejected = await first.client.next(m => m.id === 4);
  assert.equal(rejected.error.code, -32602);

  first.client.send({ jsonrpc: '2.0', id: 5, method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text: 'second prompt' }] } });
  const live2 = [];
  let response2;
  while (!response2) {
    const m = await first.client.next();
    if (m.id === 5) response2 = m;
    else if (m.method === 'session/update') live2.push(m.params.update);
  }
  assert.equal(live2.find(u => u.sessionUpdate === 'agent_message_chunk').content.text, 'SECOND_REPLY');
  first.client.send({ jsonrpc: '2.0', id: 6, method: 'session/close', params: { sessionId } });
  await first.client.next(m => m.id === 6);
  first.dispose();
  assert.ok(!run1Log.some(m => m.method === 'session/load'), 'stock ACP backend never sees unsupported session/load');

  // A second DSH process: the backend has no memory of the earlier prompts.
  const run2Log = [];
  const second = createRelayHarness(env, run2Log);
  second.client.send(init);
  await second.client.next(m => m.id === 1);
  second.client.send({ jsonrpc: '2.0', id: 20, method: 'session/load', params: { sessionId, cwd, mcpServers: [] } });
  const beforeResponse = [];
  let loadResponse;
  while (!loadResponse) {
    const m = await second.client.next();
    if (m.id === 20) loadResponse = m;
    else beforeResponse.push(m);
  }
  assert.ok(!loadResponse.error, JSON.stringify(loadResponse.error));
  assert.ok(Array.isArray(loadResponse.result.configOptions));
  assert.equal(beforeResponse.length, 7);
  assert.ok(beforeResponse.every(m => m.method === 'session/update' && m.params.sessionId === sessionId));
  const replay = beforeResponse.map(m => m.params.update);
  assert.deepEqual(replay.map(u => u.sessionUpdate), [
    'user_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update',
    'agent_message_chunk', 'user_message_chunk', 'agent_message_chunk',
  ]);
  assert.deepEqual(replay.filter(u => u.sessionUpdate === 'user_message_chunk').map(u => u.content.text), ['first prompt', 'second prompt']);
  assert.deepEqual(replay.filter(u => u.sessionUpdate === 'agent_message_chunk').map(u => u.content.text), ['FIRST_REPLY', 'SECOND_REPLY']);
  assert.ok(!JSON.stringify(replay).includes('REJECTED_PROMPT'));
  assert.equal(replay.find(u => u.sessionUpdate === 'tool_call_update').status, 'completed');

  const late = await second.client.next(m => m.method === 'session/update' && m.params.update.sessionUpdate === 'session_info_update');
  assert.equal(late.params.update.title, 'AFTER_LOAD_RESPONSE');

  second.client.send({ jsonrpc: '2.0', id: 21, method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text: 'after resume' }] } });
  const post = [];
  let afterResume;
  while (!afterResume) {
    const m = await second.client.next();
    if (m.id === 21) afterResume = m;
    else if (m.method === 'session/update') post.push(m.params.update);
  }
  assert.equal(afterResume.result.stopReason, 'end_turn');
  assert.ok(post.some(u => u.sessionUpdate === 'agent_message_chunk'));
  second.client.send({ jsonrpc: '2.0', id: 22, method: 'session/close', params: { sessionId } });
  await second.client.next(m => m.id === 22);
  second.dispose();

  assert.ok(run2Log.some(m => m.method === 'session/resume' && m.params.sessionId === sessionId && m.params.cwd === cwd && Array.isArray(m.params.mcpServers)));
  assert.ok(!run2Log.some(m => m.method === 'session/load'));
  const diagnostic = fs.readFileSync(path.join(stateDir, 'relay.log'), 'utf8');
  assert.match(diagnostic, /replayed \d+ updates from cache/);
  assert.ok(!diagnostic.includes('first prompt'), 'diagnostic log never stores conversation text');
}

(async () => {
  try {
    await test('in-process DSH relay: session/load translation, replay ordering, and resumed prompt', runRoundTrip);
    await test('desktop switch state reader: row and bundle persisted flags', testEnablementState);
    await test('live switch control: OFF -> ON -> OFF affects the same running relay', testLiveSwitchControl);
    process.stdout.write(`\n${passed} in-process test groups passed.\n`);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
})().catch(error => {
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
