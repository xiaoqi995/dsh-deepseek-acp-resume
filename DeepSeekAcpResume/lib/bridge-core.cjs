'use strict';

/**
 * DeepSeek Resume Bridge
 *
 * A transparent ACP (Agent Client Protocol) stdio relay for DeepSeek Harness.
 * It adds the one request that Unreal Engine 5.9's Unreal Assistant needs when
 * reopening a saved conversation: session/load. DeepSeek Harness exposes
 * session/resume plus persistent logs, but intentionally does not implement
 * session/load and does not replay transcripts. The bridge translates the
 * request, resumes the real session, replays the transcript as standard
 * session/update notifications, and then acknowledges session/load.
 *
 * No model responses are simulated. All prompts, tools, MCP connections and
 * new output still come from the real DeepSeek Harness ACP process.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');

const BRIDGE_VERSION = '1.0.0';
const DISPLAY_UPDATE_TYPES = new Set([
  'user_message_chunk',
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update',
]);

function stateDirectory(env = process.env) {
  if (env.DSH_RESUME_BRIDGE_HOME) return path.resolve(env.DSH_RESUME_BRIDGE_HOME);
  if (process.platform === 'win32') {
    return path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'DeepSeekResumeBridge');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'DeepSeekResumeBridge');
  }
  return path.join(env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'deepseek-resume-bridge');
}

function dshHomeDirectory(env = process.env) {
  return path.resolve(env.DSH_HOME || path.join(os.homedir(), '.dsh'));
}

function safeSessionFileName(sessionId) {
  if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(sessionId)) return sessionId;
  return `sha256-${crypto.createHash('sha256').update(sessionId).digest('hex')}`;
}

function debugEnabled(env = process.env) {
  return env.DSH_RESUME_BRIDGE_DEBUG === '1';
}

function createDiagnostic(stateDir, writeError) {
  const logFile = path.join(stateDir, 'bridge.log');
  let directoryReady = false;
  return function diagnostic(message) {
    const line = `[${new Date().toISOString()}] ${message}`;
    if (debugEnabled()) {
      try {
        if (!directoryReady) {
          fs.mkdirSync(stateDir, { recursive: true });
          directoryReady = true;
        }
        fs.appendFileSync(logFile, `${line}\n`, 'utf8');
      } catch {
        // Diagnostics must never break the protocol stream.
      }
      try {
        writeError.write(`[deepseek-resume-bridge] ${message}\n`);
      } catch {
        // The parent may already have closed its pipes.
      }
    }
  };
}

function isDisplayUpdate(update) {
  return Boolean(update && typeof update === 'object' && DISPLAY_UPDATE_TYPES.has(update.sessionUpdate));
}

function parseMaybeJson(value) {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/**
 * Convert the ACP prompt blocks into replayable user_message_chunk updates.
 * DSH does not emit user chunks during live runs, so the bridge records them
 * alongside the live output it observes. The text/resource-link merging rules
 * intentionally mirror dsh-acp's admitAcpPrompt projection.
 */
function promptToUpdates(prompt, messageId) {
  if (!Array.isArray(prompt)) return [];
  const updates = [];
  let pendingText = '';
  const flushText = () => {
    if (pendingText.length === 0) return;
    updates.push({
      sessionUpdate: 'user_message_chunk',
      messageId,
      content: { type: 'text', text: pendingText },
    });
    pendingText = '';
  };
  for (const block of prompt) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string') {
      pendingText += block.text;
    } else if (block.type === 'resource_link' && typeof block.uri === 'string') {
      pendingText += `\n[resource_link name=${JSON.stringify(block.name || '')} uri=${JSON.stringify(block.uri)}]\n`;
    } else if (block.type === 'image' && typeof block.data === 'string' && typeof block.mimeType === 'string') {
      flushText();
      updates.push({
        sessionUpdate: 'user_message_chunk',
        messageId,
        content: { type: 'image', mimeType: block.mimeType, data: block.data },
      });
    }
    // Audio/resource blocks are rejected by the real DSH process; leaving
    // their recording to the error path avoids inventing a display projection.
  }
  flushText();
  return updates;
}

function attachmentToAcp(dshHome, ref, diagnostic) {
  if (!ref || typeof ref !== 'object') return undefined;
  const attachmentId = typeof ref.attachmentId === 'string' ? ref.attachmentId : '';
  const match = /^sha256:([a-f0-9]{64})$/i.exec(attachmentId);
  const mediaType = typeof ref.mediaType === 'string' ? ref.mediaType : '';
  if (!match || !mediaType) return undefined;
  const digest = match[1].toLowerCase();
  const objectPath = path.join(dshHome, 'attachments', 'v1', 'objects', digest.slice(0, 2), digest);
  try {
    return { type: 'image', mimeType: mediaType, data: fs.readFileSync(objectPath).toString('base64') };
  } catch {
    diagnostic(`attachment unavailable during replay: ${path.basename(objectPath)}`);
    return undefined;
  }
}

/**
 * Rebuild the ACP display projection from DSH's durable session events.
 * This is used for conversations that predate installation of the bridge.
 * It mirrors dsh-acp's updates.ts projection for assistant text/thoughts and
 * tool lifecycles, and adds user messages for session/load replay.
 */
function buildDisplayUpdatesFromEvents(events, options = {}) {
  const dshHome = options.dshHome || dshHomeDirectory();
  const diagnostic = options.diagnostic || (() => {});
  const updates = [];
  const unfinishedTools = new Map();

  for (const event of events) {
    if (!event || typeof event !== 'object') continue;
    const data = event.data || {};
    if (event.type === 'user/message') {
      if (!data.source || data.source.kind !== 'user' || !Array.isArray(data.content)) continue;
      const messageId = typeof data.id === 'string' ? data.id : undefined;
      for (const block of data.content) {
        if (!block || typeof block !== 'object') continue;
        if (block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
          updates.push({
            sessionUpdate: 'user_message_chunk',
            ...(messageId ? { messageId } : {}),
            content: { type: 'text', text: block.text },
          });
        } else if (block.type === 'image') {
          const content = attachmentToAcp(dshHome, block.attachment, diagnostic);
          if (content) {
            updates.push({ sessionUpdate: 'user_message_chunk', ...(messageId ? { messageId } : {}), content });
          }
        }
      }
      continue;
    }

    if (event.type === 'assistant/message') {
      const message = data.message || {};
      if (!Array.isArray(message.content)) continue;
      const messageId = typeof message.id === 'string' ? message.id : undefined;
      for (const block of message.content) {
        if (!block || typeof block !== 'object') continue;
        if (block.type === 'reasoning' && typeof block.text === 'string' && block.text.length > 0) {
          updates.push({
            sessionUpdate: 'agent_thought_chunk',
            ...(messageId ? { messageId } : {}),
            content: { type: 'text', text: block.text },
          });
        } else if (block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
          updates.push({
            sessionUpdate: 'agent_message_chunk',
            ...(messageId ? { messageId } : {}),
            content: { type: 'text', text: block.text },
          });
        } else if (block.type === 'image') {
          const content = attachmentToAcp(dshHome, block.attachment, diagnostic);
          if (content) {
            updates.push({ sessionUpdate: 'agent_message_chunk', ...(messageId ? { messageId } : {}), content });
          }
        }
      }
      continue;
    }

    if (event.type === 'tool/call' && typeof data.callId === 'string' && typeof data.name === 'string') {
      unfinishedTools.set(data.callId, true);
      updates.push({
        sessionUpdate: 'tool_call',
        toolCallId: data.callId,
        title: data.name,
        kind: 'other',
        status: 'in_progress',
        rawInput: parseMaybeJson(data.arguments),
      });
      continue;
    }

    if (event.type === 'tool/result') {
      const message = data.message || {};
      if (typeof message.toolCallId !== 'string') continue;
      unfinishedTools.delete(message.toolCallId);
      const content = [];
      if (Array.isArray(message.content)) {
        for (const block of message.content) {
          if (!block || typeof block !== 'object') continue;
          if (block.type === 'text' && typeof block.text === 'string') {
            content.push({ type: 'content', content: { type: 'text', text: block.text } });
          } else if (block.type === 'image') {
            const converted = attachmentToAcp(dshHome, block.attachment, diagnostic);
            if (converted) content.push({ type: 'content', content: converted });
          }
        }
      }
      updates.push({
        sessionUpdate: 'tool_call_update',
        toolCallId: message.toolCallId,
        status: message.isError === true ? 'failed' : 'completed',
        content,
      });
    }
  }

  // A crash or editor shutdown can leave a durable tool/call with no result.
  // Close those rows as failed instead of restoring permanently spinning tools.
  for (const toolCallId of unfinishedTools.keys()) {
    updates.push({
      sessionUpdate: 'tool_call_update',
      toolCallId,
      status: 'failed',
      content: [{ type: 'content', content: { type: 'text', text: 'Tool call was interrupted before a result was recorded.' } }],
    });
  }
  return updates;
}

class TranscriptStore {
  constructor(options = {}) {
    this.stateDir = options.stateDir || stateDirectory();
    this.dshHome = options.dshHome || dshHomeDirectory();
    this.diagnostic = options.diagnostic || (() => {});
    this.sessionsDir = path.join(this.stateDir, 'sessions');
  }

  sessionFile(sessionId) {
    return path.join(this.sessionsDir, `${safeSessionFileName(sessionId)}.jsonl`);
  }

  ensureDirectory() {
    fs.mkdirSync(this.sessionsDir, { recursive: true });
  }

  appendRaw(sessionId, record) {
    try {
      this.ensureDirectory();
      fs.appendFileSync(this.sessionFile(sessionId), `${JSON.stringify(record)}\n`, 'utf8');
    } catch (error) {
      this.diagnostic(`transcript write failed: ${error && error.message ? error.message : String(error)}`);
    }
  }

  appendPrompt(sessionId, requestKey, updates) {
    if (!sessionId || !Array.isArray(updates) || updates.length === 0) return;
    this.appendRaw(sessionId, { __bridge: 'prompt', requestId: requestKey, updates });
  }

  rollbackPrompt(sessionId, requestKey) {
    if (!sessionId) return;
    this.appendRaw(sessionId, { __bridge: 'rollback', requestId: requestKey });
  }

  appendUpdate(sessionId, update) {
    if (!sessionId || !isDisplayUpdate(update)) return;
    this.appendRaw(sessionId, update);
  }

  readCache(sessionId) {
    let text;
    try {
      text = fs.readFileSync(this.sessionFile(sessionId), 'utf8');
    } catch {
      return undefined;
    }
    const groups = [];
    for (const rawLine of text.split(/\r?\n/)) {
      if (!rawLine.trim()) continue;
      let record;
      try {
        record = JSON.parse(rawLine);
      } catch {
        // A hard shutdown can leave only the final partial line. Earlier
        // committed lines remain usable, and a newer DSH log is preferred.
        continue;
      }
      if (!record || typeof record !== 'object') continue;
      if (record.__bridge === 'prompt') {
        const group = {
          active: true,
          requestId: record.requestId,
          updates: Array.isArray(record.updates) ? record.updates.filter(isDisplayUpdate) : [],
        };
        groups.push(group);
      } else if (record.__bridge === 'rollback') {
        for (let index = groups.length - 1; index >= 0; index -= 1) {
          if (groups[index].requestId === record.requestId) {
            groups[index].active = false;
            break;
          }
        }
      } else if (isDisplayUpdate(record)) {
        groups.push({ active: true, update: record });
      }
    }
    return groups.filter(group => group.active).flatMap(group => group.update ? [group.update] : group.updates);
  }

  writeCache(sessionId, updates) {
    try {
      this.ensureDirectory();
      const file = this.sessionFile(sessionId);
      const temporary = `${file}.${process.pid}.tmp`;
      const body = updates.filter(isDisplayUpdate).map(update => JSON.stringify(update)).join('\n');
      fs.writeFileSync(temporary, body ? `${body}\n` : '', 'utf8');
      fs.renameSync(temporary, file);
    } catch (error) {
      this.diagnostic(`transcript cache write failed: ${error && error.message ? error.message : String(error)}`);
    }
  }

  findDshLog(sessionId) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(sessionId)) return undefined;
    const root = path.join(this.dshHome, 'sessions');
    let projectDirectories;
    try {
      projectDirectories = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      return undefined;
    }
    let newest;
    for (const entry of projectDirectories) {
      if (!entry.isDirectory()) continue;
      const candidate = path.join(root, entry.name, sessionId, 'session.v4.jsonl.zstd');
      try {
        const stat = fs.statSync(candidate);
        if (stat.isFile() && (!newest || stat.mtimeMs > newest.mtimeMs)) {
          newest = { file: candidate, mtimeMs: stat.mtimeMs };
        }
      } catch {
        // Not every project folder contains this session.
      }
    }
    return newest;
  }

  reconstructFromDshLog(logFile) {
    const compressed = fs.readFileSync(logFile);
    const decoded = zlib.zstdDecompressSync(compressed).toString('utf8');
    const events = [];
    for (const line of decoded.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        events.push(JSON.parse(line));
      } catch {
        // Ignore only the malformed record; DSH flushes append-only records.
      }
    }
    return buildDisplayUpdatesFromEvents(events, { dshHome: this.dshHome, diagnostic: this.diagnostic });
  }

  /**
   * Return the display history for session/load. A current bridge cache is
   * preferred during normal operation. When DSH's durable log is newer (or no
   * cache exists yet), the log is projected and becomes the new cache. This
   * also restores conversations created before the bridge was installed.
   */
  replay(sessionId) {
    const log = this.findDshLog(sessionId);
    let cacheStat;
    try {
      cacheStat = fs.statSync(this.sessionFile(sessionId));
    } catch {
      cacheStat = undefined;
    }

    if (log && (!cacheStat || log.mtimeMs > cacheStat.mtimeMs)) {
      try {
        const rebuilt = this.reconstructFromDshLog(log.file);
        this.writeCache(sessionId, rebuilt);
        this.diagnostic(`replayed ${rebuilt.length} updates from DSH log for ${sessionId}`);
        return rebuilt;
      } catch (error) {
        this.diagnostic(`DSH log projection failed: ${error && error.message ? error.message : String(error)}`);
      }
    }

    const cached = this.readCache(sessionId);
    if (cached !== undefined) {
      this.diagnostic(`replayed ${cached.length} updates from cache for ${sessionId}`);
      return cached;
    }

    if (log) {
      try {
        const rebuilt = this.reconstructFromDshLog(log.file);
        this.writeCache(sessionId, rebuilt);
        this.diagnostic(`replayed ${rebuilt.length} updates from DSH log for ${sessionId}`);
        return rebuilt;
      } catch (error) {
        this.diagnostic(`DSH log projection failed: ${error && error.message ? error.message : String(error)}`);
      }
    }

    this.diagnostic(`no replay source found for ${sessionId}`);
    return [];
  }
}

function attachLineReader(stream, onMessage, onMalformed, diagnostic) {
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  const consumeLine = line => {
    const text = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (!text.trim()) return;
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      onMalformed(text);
      return;
    }
    onMessage(value);
  };
  stream.on('data', chunk => {
    buffer += decoder.write(chunk);
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      consumeLine(line);
    }
  });
  stream.on('end', () => {
    buffer += decoder.end();
    if (buffer.length > 0) consumeLine(buffer);
    buffer = '';
  });
  stream.on('error', error => diagnostic(`stream error: ${error.message}`));
}

function quoteCmdArgument(argument) {
  const value = String(argument);
  if (value.length > 0 && !/[\s"&|<>^%]/.test(value)) return value;
  return `"${value.replace(/"/g, '""')}"`;
}

function spawnAgentProcess(agentCommand, agentArgs, env) {
  const options = {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  };
  if (process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(agentCommand)) {
    const comspec = env.ComSpec || process.env.ComSpec || 'cmd.exe';
    const commandLine = `""${agentCommand}" ${agentArgs.map(quoteCmdArgument).join(' ')}"`;
    return spawn(comspec, ['/d', '/s', '/c', commandLine], { ...options, windowsVerbatimArguments: true });
  }
  return spawn(agentCommand, agentArgs, options);
}

/**
 * Start a bridge. Returns a small handle primarily for tests and embedding.
 */
function startBridge(options = {}) {
  const env = options.env || process.env;
  const input = options.input || process.stdin;
  const output = options.output || process.stdout;
  const errorOutput = options.errorOutput || process.stderr;
  const stateDir = options.stateDir || stateDirectory(env);
  const dshHome = options.dshHome || dshHomeDirectory(env);
  const diagnostic = createDiagnostic(stateDir, errorOutput);
  const store = new TranscriptStore({ stateDir, dshHome, diagnostic });
  const agentArgs = options.agentArgs || ['--profile', 'acp'];
  const agentCommand = options.agentCommand || env.DSH_BRIDGE_DSH_CMD || env.DSH_RESUME_BRIDGE_DSH_CMD;

  if (!agentCommand) {
    errorOutput.write('[deepseek-resume-bridge] DSH_BRIDGE_DSH_CMD is not set. Run LaunchDeepSeekBridge.cmd or configure agent-path.txt.\n');
    return { failed: true, exitCode: 1 };
  }

  const child = spawnAgentProcess(agentCommand, agentArgs, env);
  diagnostic(`bridge ${BRIDGE_VERSION} starting; pid=${process.pid}; agent=${agentCommand}`);

  const internalRequests = new Map();
  const outerRequests = new Map();
  const promptRecords = new Map();
  const activeSessions = new Map();
  const gates = new Map();
  let parentEnded = false;
  let childExited = false;
  let childExitCode = 0;

  const idKey = id => `${typeof id}:${String(id)}`;

  function writeParent(message) {
    if (parentEnded || !output.writable) return;
    try {
      output.write(`${JSON.stringify(message)}\n`);
    } catch (error) {
      diagnostic(`parent write failed: ${error.message}`);
    }
  }

  function writeChild(message) {
    if (childExited || !child.stdin.writable) return false;
    try {
      child.stdin.write(`${JSON.stringify(message)}\n`);
      return true;
    } catch (error) {
      diagnostic(`agent write failed: ${error.message}`);
      return false;
    }
  }

  function sendReplay(sessionId, updates) {
    for (const update of updates) {
      writeParent({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId, update },
      });
    }
  }

  function forwardLiveChildMessage(message) {
    if (message && message.method === 'session/update') {
      const params = message.params || {};
      const sessionId = params.sessionId;
      const update = params.update;
      if (isDisplayUpdate(update)) store.appendUpdate(sessionId, update);
    }
    writeParent(message);
  }

  function handleInternalResponse(message) {
    const pending = internalRequests.get(message.id);
    if (!pending) return false;
    internalRequests.delete(message.id);
    const gate = gates.get(pending.sessionId);
    if (message.error) {
      if (gate) {
        gate.loading = false;
        gates.delete(pending.sessionId);
      }
      writeParent({ jsonrpc: '2.0', id: pending.outerId, error: message.error });
      return true;
    }

    let replay = [];
    try {
      replay = store.replay(pending.sessionId);
    } catch (error) {
      diagnostic(`replay failed: ${error && error.message ? error.message : String(error)}`);
    }
    const result = message.result && typeof message.result === 'object' ? message.result : {};
    activeSessions.set(pending.sessionId, result);
    sendReplay(pending.sessionId, replay);
    writeParent({ jsonrpc: '2.0', id: pending.outerId, result });
    if (gate) {
      const queued = gate.queue;
      gate.loading = false;
      gate.queue = [];
      gates.delete(pending.sessionId);
      for (const queuedMessage of queued) forwardLiveChildMessage(queuedMessage);
    }
    return true;
  }

  function handleChildMessage(message) {
    if (!message || typeof message !== 'object') return;
    if (message.id !== undefined && message.id !== null && message.method === undefined) {
      if (handleInternalResponse(message)) return;
      const key = idKey(message.id);
      const outer = outerRequests.get(key);
      outerRequests.delete(key);
      if (outer) {
        if (outer.method === 'initialize' && message.result && typeof message.result === 'object') {
          const result = message.result;
          const capabilities = result.agentCapabilities && typeof result.agentCapabilities === 'object'
            ? result.agentCapabilities
            : {};
          message.result = {
            ...result,
            agentCapabilities: { ...capabilities, loadSession: true },
          };
        } else if (!message.error && outer.method === 'session/new' && message.result && message.result.sessionId) {
          activeSessions.set(message.result.sessionId, message.result);
        } else if (!message.error && outer.method === 'session/resume' && outer.sessionId) {
          activeSessions.set(outer.sessionId, message.result || {});
        } else if (!message.error && outer.method === 'session/close' && outer.sessionId) {
          activeSessions.delete(outer.sessionId);
        }
      }
      if (outer && outer.method === 'session/prompt') {
        const promptRecord = promptRecords.get(key);
        promptRecords.delete(key);
        if (message.error && promptRecord) {
          store.rollbackPrompt(promptRecord.sessionId, promptRecord.requestKey);
        }
      }
      writeParent(message);
      return;
    }

    if (message.method === 'session/update') {
      const params = message.params || {};
      const sessionId = params.sessionId;
      const gate = sessionId ? gates.get(sessionId) : undefined;
      if (gate && gate.loading) {
        gate.queue.push(message);
        return;
      }
      forwardLiveChildMessage(message);
      return;
    }
    // Agent-initiated requests (for example session/request_permission) and
    // other notifications pass through unchanged.
    writeParent(message);
  }

  function handleLoadRequest(message) {
    const params = message.params || {};
    const sessionId = params.sessionId;
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      writeParent({
        jsonrpc: '2.0',
        id: message.id ?? null,
        error: { code: -32602, message: 'session/load requires a non-empty sessionId' },
      });
      return;
    }
    if (message.id === undefined || message.id === null) return; // Requests need an id; ignore malformed notification.

    // A second load of an already active session in this connection can reuse
    // the resumed configuration. DSH itself rejects double activation.
    if (activeSessions.has(sessionId)) {
      const result = activeSessions.get(sessionId) || {};
      let replay = [];
      try {
        replay = store.replay(sessionId);
      } catch (error) {
        diagnostic(`replay failed: ${error && error.message ? error.message : String(error)}`);
      }
      sendReplay(sessionId, replay);
      writeParent({ jsonrpc: '2.0', id: message.id, result: result.configOptions ? { configOptions: result.configOptions } : {} });
      return;
    }

    const resumeParams = { sessionId };
    if (typeof params.cwd === 'string') resumeParams.cwd = params.cwd;
    if (Array.isArray(params.mcpServers)) resumeParams.mcpServers = params.mcpServers;
    const internalId = `dsh-resume-bridge/${process.pid}/${crypto.randomUUID()}`;
    gates.set(sessionId, { loading: true, queue: [] });
    internalRequests.set(internalId, { outerId: message.id, sessionId });
    const accepted = writeChild({
      jsonrpc: '2.0',
      id: internalId,
      method: 'session/resume',
      params: resumeParams,
    });
    if (!accepted && internalRequests.delete(internalId)) {
      gates.delete(sessionId);
      writeParent({
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32000, message: 'DeepSeek Harness ACP process is not running' },
      });
    }
  }

  function handleParentMessage(message) {
    if (!message || typeof message !== 'object') return;

    if (typeof message.method === 'string') {
      if (message.method === 'session/load') {
        handleLoadRequest(message);
        return;
      }
      if (message.method === 'session/prompt' && message.id !== undefined && message.id !== null) {
        const params = message.params || {};
        const key = idKey(message.id);
        const updates = promptToUpdates(params.prompt, crypto.randomUUID());
        if (typeof params.sessionId === 'string' && updates.length > 0) {
          store.appendPrompt(params.sessionId, key, updates);
          promptRecords.set(key, { sessionId: params.sessionId, requestKey: key });
        }
      }
      if (message.id !== undefined && message.id !== null) {
        outerRequests.set(idKey(message.id), {
          method: message.method,
          sessionId: message.params && typeof message.params.sessionId === 'string' ? message.params.sessionId : undefined,
        });
      }
    }
    writeChild(message);
  }

  attachLineReader(input, handleParentMessage, () => {
    diagnostic('parent sent malformed JSON');
    writeParent({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error in ACP bridge input' } });
  }, diagnostic);

  attachLineReader(child.stdout, handleChildMessage, line => {
    diagnostic(`agent wrote non-protocol stdout (${line.length} chars)`);
  }, diagnostic);

  child.stderr.on('data', chunk => {
    try {
      errorOutput.write(chunk);
    } catch {
      // Ignore a closed diagnostic pipe.
    }
  });
  child.stderr.on('error', () => {});
  child.stdin.on('error', () => {});

  child.on('error', error => {
    childExited = true;
    diagnostic(`failed to start agent: ${error.message}`);
    for (const pending of internalRequests.values()) {
      writeParent({
        jsonrpc: '2.0',
        id: pending.outerId,
        error: { code: -32000, message: `DeepSeek Harness ACP process could not start: ${error.message}` },
      });
    }
    internalRequests.clear();
    if (!parentEnded) childExitCode = 1;
  });

  child.on('exit', (code, signal) => {
    childExited = true;
    diagnostic(`agent exited; code=${code}; signal=${signal || 'none'}`);
    for (const pending of internalRequests.values()) {
      writeParent({
        jsonrpc: '2.0',
        id: pending.outerId,
        error: { code: -32000, message: 'DeepSeek Harness ACP process exited while reopening the session' },
      });
    }
    internalRequests.clear();
    if (!parentEnded) {
      childExitCode = typeof code === 'number' ? code : 1;
      if (output.writable) output.end();
    }
  });

  input.on('end', () => {
    parentEnded = true;
    try {
      child.stdin.end();
    } catch {
      // Already closed.
    }
  });
  output.on('error', () => {
    parentEnded = true;
    try {
      child.stdin.end();
    } catch {
      // Already closed.
    }
  });
  input.on('error', () => {
    parentEnded = true;
    try {
      child.stdin.end();
    } catch {
      // Already closed.
    }
  });

  const forwardSignal = signal => {
    if (!childExited) {
      try {
        child.kill(signal);
      } catch {
        // Process already gone.
      }
    }
  };
  process.once('SIGINT', () => forwardSignal('SIGINT'));
  process.once('SIGTERM', () => forwardSignal('SIGTERM'));

  return { child, store, diagnostic, get exitCode() { return childExitCode; } };
}

function parseArgs(argv) {
  const result = { dshCommand: undefined, printConfig: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--print-config') result.printConfig = true;
    else if (arg === '--dsh' && index + 1 < argv.length) {
      index += 1;
      result.dshCommand = argv[index];
    }
  }
  return result;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const env = { ...process.env };
  if (args.dshCommand) env.DSH_BRIDGE_DSH_CMD = args.dshCommand;
  if (args.printConfig) {
    process.stdout.write(`${JSON.stringify({
      version: BRIDGE_VERSION,
      node: process.version,
      platform: process.platform,
      agentCommand: env.DSH_BRIDGE_DSH_CMD || null,
      stateDir: stateDirectory(env),
      dshHome: dshHomeDirectory(env),
      zstd: typeof zlib.zstdDecompressSync === 'function',
    })}\n`);
    return;
  }
  const handle = startBridge({ env });
  if (handle.failed) process.exitCode = handle.exitCode;
  else {
    handle.child.on('exit', code => {
      // Preserve a failing exit code for the editor's stderr diagnostic. A
      // normal shutdown is code 0. If the parent closed first, it is exiting.
      const result = handle.exitCode || code || 0;
      if (result !== 0) process.exitCode = result;
    });
  }
}

if (require.main === module) main();

module.exports = {
  BRIDGE_VERSION,
  DISPLAY_UPDATE_TYPES,
  TranscriptStore,
  stateDirectory,
  dshHomeDirectory,
  promptToUpdates,
  buildDisplayUpdatesFromEvents,
  attachLineReader,
  startBridge,
};
