/**
 * DeepSeek ACP Resume — native DSH-side compatibility plugin.
 *
 * This one bundle has two cooperating roles across DSH's profile boundary:
 *
 * 1. Desktop profile (the visible Plugins page row):
 *    It loads normally and makes the plugin visible in the ordinary list.
 *    The row's enable/disable switch is persisted by DSH itself in the desktop
 *    profile. No ACP startup service exists here, so this role installs no
 *    transport relay and stays lightweight.
 *
 * 2. ACP stdio profile (`dsh --profile acp`):
 *    Once acpAppStartup is accepted, this role wraps the process-facing stdio
 *    streams with an in-process relay and publishes acpResumeBridgeReady. The
 *    stock @deepseek-ai/dsh-acp server waits for that service, then mounts on
 *    the relay streams. On every relevant request the relay reads the desktop
 *    row's persisted switch: ON = session/load + replay; OFF = transparent
 *    passthrough to the untouched stock server.
 *
 * No installed DSH package files are modified.
 */

import os from 'node:os';
import path from 'node:path';
import relayModule from './lib/relay.cjs';
import enablement from './lib/enablement.cjs';

const { installInProcessRelay } = relayModule;
const { isDeepSeekAcpResumeEnabled } = enablement;

export const name = 'deepseek-acp-resume';

function installAcpRelay(ctx, config = {}) {
  const env = process.env;
  const dshHome = path.resolve(env.DSH_HOME || path.join(os.homedir(), '.dsh'));
  const configuredState = config && typeof config.stateDir === 'string' ? config.stateDir : '';
  const stateDir = path.resolve(configuredState || env.DSH_ACP_RESUME_HOME || path.join(dshHome, 'acp-resume'));

  const stdinDescriptor = Object.getOwnPropertyDescriptor(process, 'stdin');
  const stdoutDescriptor = Object.getOwnPropertyDescriptor(process, 'stdout');
  if (!stdinDescriptor || !stdoutDescriptor) {
    throw new Error('deepseek-acp-resume: process stdin/stdout descriptors are unavailable');
  }

  // Capture the real stdio before substituting the SDK-facing streams.
  const realInput = process.stdin;
  const realOutput = process.stdout;
  if (!realInput || typeof realInput.on !== 'function' || !realOutput || typeof realOutput.write !== 'function') {
    throw new Error('deepseek-acp-resume: this profile does not expose stdio streams');
  }

  const relay = installInProcessRelay({
    input: realInput,
    output: realOutput,
    stateDir,
    dshHome,
    env,
    logger: ctx.logger,
    isEnabled: () => isDeepSeekAcpResumeEnabled({ env, dshHome }),
  });

  // @deepseek-ai/dsh-acp captures process.stdin/process.stdout when its apply
  // runs. It is held on the service published below until this substitution
  // is complete, so every client/backend frame passes through the relay.
  Object.defineProperty(process, 'stdin', {
    value: relay.sdkInput,
    configurable: true,
    enumerable: stdinDescriptor.enumerable ?? true,
  });
  Object.defineProperty(process, 'stdout', {
    value: relay.sdkOutput,
    configurable: true,
    enumerable: stdoutDescriptor.enumerable ?? true,
  });

  let restored = false;
  function restore() {
    if (restored) return;
    restored = true;
    try {
      if (process.stdin === relay.sdkInput) Object.defineProperty(process, 'stdin', stdinDescriptor);
      if (process.stdout === relay.sdkOutput) Object.defineProperty(process, 'stdout', stdoutDescriptor);
    } catch {
      // Process teardown may already have torn down property definitions.
    }
    relay.dispose();
  }

  ctx.effect(() => restore, 'deepseek-acp-resume.stdio');
  ctx.provide('acpResumeBridgeReady', { ready: true, stateDir });
}

export function apply(ctx, config = {}) {
  // Optional service subscription: in the ACP profile this becomes active only
  // after startup accepts the invocation. In the desktop profile it simply
  // stays dormant while the visible plugin row remains enabled.
  ctx.inject(['acpAppStartup'], scope => installAcpRelay(scope, config));

  if (!ctx.get('acpAppStartup')) {
    try {
      ctx.logger.info('deepseek-acp-resume: plugin visible and switch is ON; ACP backends read this persisted switch.');
    } catch {
      // Logging is optional.
    }
  }
}
