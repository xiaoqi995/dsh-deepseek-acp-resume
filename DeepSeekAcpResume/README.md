# DeepSeek ACP Resume

**A visible DSH Plugins-page entry with an ordinary on/off switch for ACP v1 session restoration.**

Package `dsh-plugin-deepseek-acp-resume` · **v1.1.0** · Tested on DeepSeek Harness `0.3.0-rc.3`, Windows, Node `24.22.3` · MIT

## What you see

After installation, open **DSH → Plugins** and find **DeepSeek ACP Resume** (Chinese locale: **DeepSeek ACP 会话续接**). Its standard plugin switch controls the feature:

| Switch | Effect |
|---|---|
| **ON** | New and already-running ACP backends expose `loadSession = true`, translate `session/load` to the stock server's native `session/resume`, replay saved history, then continue the real session. Stays effective for later UE/ACP launches even when the DSH desktop app is closed. |
| **OFF** | The relay is transparent: stock initialization capabilities, no transcript interception/cache writes, and stock `Method not found: session/load`. Toggling OFF affects the next request of an already-running ACP backend as well as later launches. |

The switch state is persisted by DSH's plugin manager in the desktop profile. It does not depend on the desktop process staying alive.

> It is installed and enabled on this machine. If the page does not show the new row yet, close and reopen the DSH desktop app. Changing the switch does not require restarting the running ACP backend; restart Unreal Editor once after installing/updating the plugin code.

## Why one package is installed in two profiles

The Plugins page manages the desktop profile. Unreal launches a separate `dsh --profile acp` process. Version 1.1.0 gives one bundle two cooperating roles:

```text
DSH desktop Plugins page
  DeepSeek ACP Resume  [switch]  ← the control you use
        │ persisted in desktop profile (bundle selection + disabled override)
        ▼
UE launches dsh --profile acp
  ┌──────────────────── one DSH process ─────────────────────┐
  │  plugin reads the desktop switch on demand               │
  │  ON : rewrite initialize/load + replay transcript        │
  │  OFF: forward everything unchanged                       │
  │            │ SDK-facing stdio (in-process PassThrough)   │
  │            ▼                                             │
  │  stock @deepseek-ai/dsh-acp — unmodified installed files │
  │  real model, tools, UE MCP, approvals, persistence       │
  └──────────────────────────────────────────────────────────┘
```

- **Desktop role:** loads as an active, lightweight DSH plugin row. It optionally waits for `acpAppStartup`; it never touches desktop stdio or chat sessions. The ordinary row switch and bundle switch are the user interface.
- **ACP role:** when `acpAppStartup` is accepted in `--profile acp`, an optional `ctx.inject` callback installs the in-process relay and publishes `acpResumeBridgeReady`. The stock ACP row now waits for both that service and `acpAppStartup`, so it binds to the relay streams. No DSH package file is edited.

## Behavior while ON

For `session/load`, the relay validates the request, calls the stock server's own `session/resume` with an internal id, projects the durable transcript as standard `session/update` notifications, acknowledges the original load, then releases queued live backend notifications. `initialize` advertises `loadSession: true` only when the switch is ON.

Tools, MCP mounts, permission prompts, model routing, cancellation and persistence stay owned by the stock server. The restored conversation uses the real model context.

Replay includes user/assistant text and images, reasoning, tool calls, results and images exposed by ACP v1. Orphaned tool calls are closed as failed. Usage counters and transient UI state are not replayed; `configOptions` come from the real `session/resume` response. Existing sessions without a bridge cache are reconstructed from DeepSeek's durable `session.v4.jsonl.zstd` log.

## Install

On this machine it is already installed. On another Windows DSH installation with existing `acp` and `desktop` profiles:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\DSHPlugin\Install-DeepSeekAcpResume.ps1
```

The installer backs up profile configuration under `%LOCALAPPDATA%\DeepSeekAcpResume\backups`, then calls the official CLI for both profiles:

```text
dsh plugin --profile acp add link:<path>
dsh plugin --profile desktop add link:<path>
```

Close the DSH desktop app before a CLI-based install if unsure; this machine's actual installation used DSH's online `plugin_manager install_bundle` API, which applied live.

Unreal Assistant keeps its original settings:

- Custom Agent Command: `D:\deepseek\resources\runtime\cli\bin\dsh.cmd`
- Custom Agent Arguments: `--profile acp`

Restart Unreal Editor after installation or a plugin code update to replace old in-memory ACP children.

## Verify

- Plugins page / plugin inventory shows `dsh-plugin-deepseek-acp-resume`, row id `include:deepseek-acp-resume`, active when ON.
- ON: `initialize.agentCapabilities.loadSession === true`; `session/load` replays then succeeds.
- OFF: stock `loadSession` is absent and `session/load` returns `-32601 Method not found: session/load`.
- Set `DSH_ACP_RESUME_DEBUG=1` before starting the client for `%USERPROFILE%\.dsh\acp-resume\relay.log` metadata: switch ON/OFF transitions, replay counts, IDs and errors. Conversation text is never written there.

Verified on this machine with real DSH and plugin_manager:

- Inventory returned our row with `enabled: true`, `fiberPhase: active`.
- Switching OFF through `plugin_manager` wrote `- id: deepseek-acp-resume / disabled: true`; a fresh real DSH process returned native missing capability and `-32601`.
- **The same already-running real ACP process:** ON → switch OFF via plugin_manager → next `session/load` returned native `-32601` → switch ON via plugin_manager → next `session/load` succeeded and replayed 347 updates. Log shows ON → OFF → ON.
- A real new DeepSeek session answered `DSH_PLUGIN_OK`; a brand-new process loaded it with replay and correctly answered a follow-up from resumed context.
- `DSHPlugin\tests\run-tests.cmd`: 3 dependency-free in-process groups pass, including live OFF→ON→OFF and persisted row/bundle flags.

## State and privacy

Default state directory: `%USERPROFILE%\.dsh\acp-resume` (override `DSH_ACP_RESUME_HOME` or plugin `config.stateDir`).

- Authoritative switch state lives in the DSH desktop profile (`package.json` bundles and `cordis.patch.yml` row override), managed by DSH. Use the Plugins page switch rather than editing it manually.
- `sessions\<id>.jsonl`: local plaintext replay cache written only while ON. It is never uploaded by this plugin.
- `relay.log`: debug metadata only, only when enabled with `DSH_ACP_RESUME_DEBUG=1`.

No telemetry or extra network code. ACP model calls remain owned by DSH. The DSH desktop profile only hosts the visible control row.

## Uninstall

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\DSHPlugin\Uninstall-DeepSeekAcpResume.ps1
```

This invokes `dsh plugin remove` in both `acp` and `desktop`, removing dependency and bundle selection. Restart DSH desktop and Unreal Editor afterward. To pause without uninstalling, just switch the Plugins-page row OFF. Local cache under `.dsh\acp-resume` may be deleted separately; DeepSeek's own session logs are never touched by uninstalling.

## Compatibility boundaries

- Tested only with DSH `0.3.0-rc.3`, Node `24.22.3`, Windows. `engines.dsh` is `^0.3.0-rc.3`.
- Relies on Cordis optional injection ordering, the ACP stdio profile's stream binding, and DSH's persisted bundle/row-switch format. Re-test after DSH upgrades.
- If upstream later implements native `session/load` plus replay, prefer it and retire this plugin.
- Independent compatibility project, not affiliated or endorsed by DeepSeek or Epic Games.

## Tests

```bat
DSHPlugin\tests\run-tests.cmd
```

No model/network calls. If auto-detection fails, set `DSH_BRIDGE_RUNTIME` to `DeepSeek Harness.exe` or Node 22.15+.
