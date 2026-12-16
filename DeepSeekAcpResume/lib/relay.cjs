'use strict';

/**
 * In-process ACP v1 compatibility relay for DeepSeek Harness.
 *
 * This is the DSH-side counterpart of the standalone bridge. Instead of
 * spawning `dsh --profile acp` as a child, it sits between the ACP SDK already
 * running inside DSH and the real process stdio. The DSH plugin entrypoint
 * substitutes the SDK-facing streams before @deepseek-ai/dsh-acp mounts.
 *
 * Backend facts stay owned by DSH: session/resume, tools, MCP, permissions,
 * model calls, persistence and agent teardown all remain the real server.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { PassThrough } = require('node:stream');
const core = require('./bridge-core.cjs');

const { TranscriptStore, promptToUpdates, DISPLAY_UPDATE_TYPES } = core;

function isDisplayUpdate(update) {
  return Boolean(update && typeof update === 'object' && DISPLAY_UPDATE_TYPES.has(update.sessionUpdate));
}

function idKey(id) {
  return `${typeof id}:${String(id)}`;
}

function createDiagnostic(stateDir, logger, enabled) {
  const logFile = path.join(stateDir, 'relay.log');
  let directoryReady = false;
  return function diagnostic(message) {
    const line = `[${new Date().toISOString()}] ${message}`;
    try {
      if (enabled) {
        if (!directoryReady) {
          fs.mkdirSync(stateDir, { recursive: true });
          directoryReady = true;
        }
        fs.appendFileSync(logFile, `${line}\n`, 'utf8');
      }
    } catch {
      // Diagnostics never block ACP frames.
    }
    try {
      if (logger && typeof logger.info === 'function') logger.info(`deepseek-acp-resume: ${message}`);
    } catch {
      // Logging must not affect protocol delivery.
    }
  };
}

function attachLineReader(stream, onMessage, onMalformed, diagnostic) {
  const decoder = new (require('node:string_decoder').StringDecoder)('utf8');
  let buffer = '';
  const consume = line => {
    const text = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (!text.trim()) return;
    try {
      onMessage(JSON.parse(text));
    } catch (error) {
      if (error instanceof SyntaxError) onMalformed(text);
      else {
        diagnostic(`message handler failed: ${error && error.message ? error.message : String(error)}`);
      }
    }
  };
  const onData = chunk => {
    buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      consume(line);
    }
  };
  const onEnd = () => {
    buffer += decoder.end();
    if (buffer.length > 0) consume(buffer);
    buffer = '';
  };
  const onError = error => diagnostic(`stream error: ${error && error.message ? error.message : String(error)}`);
  stream.on('data', onData);
  stream.on('end', onEnd);
  stream.on('error', onError);
  return () => {
    stream.off('data', onData);
    stream.off('end', onEnd);
    stream.off('error', onError);
  };
}

/**
 * Install the protocol transformer around a real stdio pair.
 * Returns SDK-facing PassThrough streams plus an idempotent disposer.
 */
function installInProcessRelay(options) {
  const env = options.env || process.env;
  const realInput = options.input;
  const realOutput = options.output;
  const stateDir = options.stateDir || path.join(core.dshHomeDirectory(env), 'acp-resume');
  const dshHome = options.dshHome || core.dshHomeDirectory(env);
  const logger = options.logger;
  const diagnostic = createDiagnostic(stateDir, logger, env.DSH_ACP_RESUME_DEBUG === '1');
  const store = new TranscriptStore({ stateDir, dshHome, diagnostic });
  // The DSH desktop plugin row is the user-facing switch. Reading its
  // persisted state on demand means a toggle also affects an already-running
  // ACP process (for example the backend of an open Unreal Editor), while a
  // fresh UE launch honours the same setting without the desktop app running.
  const readSwitch = typeof options.isEnabled === 'function' ? options.isEnabled : () => true;
  let lastReportedEnabled;
  function isFeatureEnabled() {
    let enabled = false;
    try {
      enabled = Boolean(readSwitch());
    } catch (error) {
      diagnostic(`switch read failed: ${error && error.message ? error.message : String(error)}`);
      enabled = false;
    }
    if (enabled !== lastReportedEnabled) {
      lastReportedEnabled = enabled;
      diagnostic(`compatibility switch is ${enabled ? 'ON' : 'OFF'}`);
    }
    return enabled;
  }

  // dsh-acp will bind Writable.toWeb(process.stdout) and
  // Readable.toWeb(process.stdin) to these after this plugin publishes ready.
  const sdkInput = new PassThrough({ name: 'dsh-acp-resume-sdk-input' });
  const sdkOutput = new PassThrough({ name: 'dsh-acp-resume-sdk-output' });

  const internalRequests = new Map();
  const outerRequests = new Map();
  const promptRecords = new Map();
  const activeSessions = new Map();
  const gates = new Map();
  let clientEnded = false;
  let backendEnded = false;
  let disposed = false;

  function writeClient(message) {
    if (disposed || clientEnded) return false;
    try {
      realOutput.write(`${JSON.stringify(message)}\n`);
      return true;
    } catch (error) {
      diagnostic(`client write failed: ${error && error.message ? error.message : String(error)}`);
      return false;
    }
  }

  function writeBackend(message) {
    if (disposed || backendEnded) return false;
    try {
      sdkInput.write(`${JSON.stringify(message)}\n`);
      return true;
    } catch (error) {
      diagnostic(`backend write failed: ${error && error.message ? error.message : String(error)}`);
      return false;
    }
  }

  function sendReplay(sessionId, updates) {
    for (const update of updates) {
      writeClient({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId, update },
      });
    }
  }

  function failInternalRequests(message) {
    for (const pending of internalRequests.values()) {
      writeClient({ jsonrpc: '2.0', id: pending.outerId, error: { code: -32000, message } });
    }
    internalRequests.clear();
    for (const gate of gates.values()) {
      gate.loading = false;
      gate.queue = [];
    }
    gates.clear();
  }

  function forwardLiveBackendMessage(message) {
    if (message && message.method === 'session/update') {
      const params = message.params || {};
      if (isFeatureEnabled() && isDisplayUpdate(params.update)) store.appendUpdate(params.sessionId, params.update);
    }
    writeClient(message);
  }

  function handleInternalResponse(message) {
    const pending = internalRequests.get(message.id);
    if (!pending) return false;
    internalRequests.delete(message.id);
    const gate = gates.get(pending.sessionId);
    if (message.error) {
      if (gate) {
        gate.loading = false;
        gate.queue = [];
        gates.delete(pending.sessionId);
      }
      writeClient({ jsonrpc: '2.0', id: pending.outerId, error: message.error });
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
    writeClient({ jsonrpc: '2.0', id: pending.outerId, result });
    if (gate) {
      const queued = gate.queue;
      gate.loading = false;
      gate.queue = [];
      gates.delete(pending.sessionId);
      for (const queuedMessage of queued) forwardLiveBackendMessage(queuedMessage);
    }
    return true;
  }

  function handleBackendMessage(message) {
    if (disposed || !message || typeof message !== 'object') return;
    if (message.id !== undefined && message.id !== null && message.method === undefined) {
      if (handleInternalResponse(message)) return;
      const key = idKey(message.id);
      const outer = outerRequests.get(key);
      outerRequests.delete(key);
      if (outer) {
        if (outer.method === 'initialize' && message.result && typeof message.result === 'object') {
          if (outer.featureEnabled) {
            const capabilities = message.result.agentCapabilities && typeof message.result.agentCapabilities === 'object'
              ? message.result.agentCapabilities
              : {};
            message.result = {
              ...message.result,
              agentCapabilities: { ...capabilities, loadSession: true },
            };
          }
        } else if (!message.error && outer.method === 'session/new' && message.result && message.result.sessionId) {
          activeSessions.set(message.result.sessionId, message.result);
        } else if (!message.error && outer.method === 'session/resume' && outer.sessionId) {
          activeSessions.set(outer.sessionId, message.result || {});
        } else if (!message.error && outer.method === 'session/close' && outer.sessionId) {
          activeSessions.delete(outer.sessionId);
        }
      }
      if (outer && outer.method === 'session/prompt') {
        const record = promptRecords.get(key);
        promptRecords.delete(key);
        if (message.error && record) store.rollbackPrompt(record.sessionId, record.requestKey);
      }
      writeClient(message);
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
      forwardLiveBackendMessage(message);
      return;
    }
    // Agent-initiated requests (for example session/request_permission) pass through.
    writeClient(message);
  }

  function handleLoadRequest(message) {
    const params = message.params || {};
    const sessionId = params.sessionId;
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      writeClient({
        jsonrpc: '2.0',
        id: message.id ?? null,
        error: { code: -32602, message: 'session/load requires a non-empty sessionId' },
      });
      return;
    }
    if (message.id === undefined || message.id === null) return;
    if (!isFeatureEnabled()) {
      // Transparent mode: the stock ACP server receives the original request
      // and answers exactly as it did before this plugin was installed.
      writeBackend(message);
      return;
    }

    if (activeSessions.has(sessionId)) {
      const result = activeSessions.get(sessionId) || {};
      let replay = [];
      try {
        replay = store.replay(sessionId);
      } catch (error) {
        diagnostic(`replay failed: ${error && error.message ? error.message : String(error)}`);
      }
      sendReplay(sessionId, replay);
      writeClient({
        jsonrpc: '2.0',
        id: message.id,
        result: result.configOptions ? { configOptions: result.configOptions } : {},
      });
      return;
    }

    const resumeParams = { sessionId };
    if (typeof params.cwd === 'string') resumeParams.cwd = params.cwd;
    if (Array.isArray(params.mcpServers)) resumeParams.mcpServers = params.mcpServers;
    const internalId = `__dsh_acp_resume_internal__${process.pid}_${crypto.randomUUID()}`;
    gates.set(sessionId, { loading: true, queue: [] });
    internalRequests.set(internalId, { outerId: message.id, sessionId });
    const accepted = writeBackend({
      jsonrpc: '2.0',
      id: internalId,
      method: 'session/resume',
      params: resumeParams,
    });
    if (!accepted && internalRequests.delete(internalId)) {
      gates.delete(sessionId);
      writeClient({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'DeepSeek Harness ACP backend is unavailable' } });
    }
  }

  function handleClientMessage(message) {
    if (disposed || !message || typeof message !== 'object') return;
    if (typeof message.method === 'string') {
      const featureEnabled = isFeatureEnabled();
      if (message.method === 'session/load') {
        handleLoadRequest(message);
        return;
      }
      if (featureEnabled && message.method === 'session/prompt' && message.id !== undefined && message.id !== null) {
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
          featureEnabled,
        });
      }
    }
    writeBackend(message);
  }

  const detachClientInput = attachLineReader(realInput, handleClientMessage, text => {
    diagnostic(`client sent malformed JSON (${text.length} chars)`);
    writeClient({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
  }, diagnostic);

  const detachBackendOutput = attachLineReader(sdkOutput, handleBackendMessage, text => {
    // ACP stdout is reserved for JSON. If a co-installed plugin writes a log
    // line there, forward it unchanged rather than corrupting its diagnostics.
    diagnostic(`backend wrote non-protocol stdout (${text.length} chars); forwarded verbatim`);
    if (!clientEnded) realOutput.write(`${text}\n`);
  }, diagnostic);

  function onClientEnd() {
    if (clientEnded) return;
    clientEnded = true;
    diagnostic('client stdin ended; closing SDK input');
    try {
      sdkInput.end();
    } catch {
      // Already ended.
    }
  }
  function onClientError(error) {
    diagnostic(`client input error: ${error && error.message ? error.message : String(error)}`);
  }
  function onRealOutputError() {
    // The launcher owns process shutdown. Avoid unhandled EPIPE; propagate EOF
    // to the SDK so it can quiesce its agents in order.
    onClientEnd();
  }
  function onBackendEnd() {
    if (backendEnded) return;
    backendEnded = true;
    diagnostic('ACP SDK output closed');
    failInternalRequests('DeepSeek Harness ACP backend closed while reopening the session');
    for (const key of outerRequests.keys()) outerRequests.delete(key);
    for (const key of promptRecords.keys()) promptRecords.delete(key);
  }
  function onSdkInputError() {}
  function onSdkOutputError(error) {
    diagnostic(`SDK output error: ${error && error.message ? error.message : String(error)}`);
  }

  realInput.on('end', onClientEnd);
  realInput.on('error', onClientError);
  realOutput.on('error', onRealOutputError);
  sdkInput.on('error', onSdkInputError);
  sdkOutput.on('end', onBackendEnd);
  sdkOutput.on('close', onBackendEnd);
  sdkOutput.on('error', onSdkOutputError);

  isFeatureEnabled();
  diagnostic(`in-process relay installed; pid=${process.pid}; state=${stateDir}`);

  let done = false;
  function dispose() {
    if (done) return;
    done = true;
    disposed = true;
    detachClientInput();
    detachBackendOutput();
    realInput.off('end', onClientEnd);
    realInput.off('error', onClientError);
    realOutput.off('error', onRealOutputError);
    sdkInput.off('error', onSdkInputError);
    sdkOutput.off('end', onBackendEnd);
    sdkOutput.off('close', onBackendEnd);
    sdkOutput.off('error', onSdkOutputError);
    try { sdkInput.end(); } catch {}
    try { sdkOutput.destroy(); } catch {}
    diagnostic('in-process relay disposed');
  }

  return { sdkInput, sdkOutput, dispose, store, diagnostic, stateDir, dshHome };
}

module.exports = { installInProcessRelay, isDisplayUpdate };
