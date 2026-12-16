# DeepSeek ACP Resume — Unreal Assistant / Unreal Engine 5.9 `session/load` fix

**Reopen saved DeepSeek Harness (DSH) conversations used as an Unreal Assistant Custom Agent on UE5.9 — without `Method not found: session/load` or losing the previous context after restarting the editor. Adds ACP v1 `session/load` compatibility and transcript replay behind a visible DSH switch.**
[中文文档](README.zh-CN.md) · [Plugin detail](docs/DETAIL.md)

Package `dsh-plugin-deepseek-acp-resume` · **v1.1.0** · **Tested with DSH `0.3.0-rc.3` · Node `24.22.3` · Windows** · MIT

## Why this plugin exists

When Unreal Engine 5.9 restarts or reopens a saved Custom Agent conversation, Unreal Assistant uses ACP v1 `session/load`. DeepSeek Harness's native ACP profile supports `session/resume` but does not implement `session/load`, and native resume does **not** replay history as `session/update` notifications. The UI therefore reports:

```text
The agent could not reopen this conversation. If you send a message here, the agent answers without the earlier messages.
```

```text
Agent reported an error: "Method not found": session/load
```

```text
代理报告了错误："Method not found": session/load
```

JSON-RPC error code: `-32601`.

The saved DeepSeek session is usually still present in DSH's local persistence. The missing piece is ACP compatibility and transcript replay for the Unreal client. This plugin is a **DSH-native, in-process compatibility layer** that adds `session/load` and replay behind an ordinary switch in the DSH Plugins page.

## What you see after installation

Open **DSH → Plugins** and find **DeepSeek ACP Resume** (Chinese locale: **DeepSeek ACP 会话续接**). Its standard switch controls the feature; there is no separate settings page.

| Switch | Actual behavior |
|---|---|
| **ON** | ACP backends advertise `loadSession = true`. The relay intercepts `session/load`, invokes the native `session/resume`, replays saved history in order as `session/update`, then acknowledges the load so Unreal Assistant can restore the saved conversation. The follow-up prompt continues the real resumed DeepSeek context. |
| **OFF** | Transparent passthrough: stock initialization capabilities, no `session/load` interception or replay, and no new transcript cache writes. Native DSH returns `Method not found: session/load` again. Useful for rollback and comparison. |

The switch is persisted by DSH's plugin manager in the desktop profile. If it is ON, later UE launches remain enabled even when the DSH desktop app is not running. With 1.1.0, an already-running ACP backend reads the latest persisted switch on its next relevant request; restart Unreal Editor once after installing or updating plugin code so it loads the new backend code.

### Native DSH vs this plugin

| Mode | `loadSession` / `session/load` | Transcript replay | Reopen saved conversation |
|---|---|---|---|
| Stock DeepSeek Harness ACP | No `loadSession` advertisement; `session/load` unimplemented | Native `session/resume` restores context but does not replay to the client | UE gets `-32601`, reports it cannot reopen the conversation |
| **Plugin ON** | Advertises `loadSession: true`; `session/load` → native `session/resume` | Standard `session/update` replay before the load result | History and tool activity return; real context continues |
| **Plugin OFF** | Unchanged; request passed to stock server | Disabled | Identical to stock DSH; rollback without uninstalling |

## Quick install

Prerequisites: Windows, DeepSeek Harness desktop installed, and existing `acp` and `desktop` DSH profiles (created after using `dsh --profile acp` and the DSH desktop app). From the repository root:

```powershell
git clone https://github.com/xiaoqi995/dsh-deepseek-acp-resume.git
cd dsh-deepseek-acp-resume
powershell -NoProfile -ExecutionPolicy Bypass -File .\Install-DeepSeekAcpResume.ps1
```

- **Keep Unreal Assistant's Custom Agent command unchanged**: `<DeepSeek root>\resources\runtime\cli\bin\dsh.cmd --profile acp`.
- **No UE C++ plugin is required** and no installed DSH package file is edited.
- Restart Unreal Editor once. If the DSH Plugins page does not show the new entry yet, close and reopen the DSH desktop app.

The installer backs up profile configuration under `%LOCALAPPDATA%\DeepSeekAcpResume\backups`, then calls the official DSH CLI for both profiles:

```text
dsh plugin --profile acp add link:<package path>
dsh plugin --profile desktop add link:<package path>
```

Close the DSH desktop app before a CLI-based desktop registration. In a running DSH app, the same package directory can also be installed through `plugin_manager install_bundle`, which applies the row live.

Manual installation from the repository root, without the script:

```powershell
$dsh = "<DeepSeek root>\resources\runtime\cli\bin\dsh.cmd"
$package = (Resolve-Path ".\DeepSeekAcpResume").Path
& $dsh plugin --profile acp add "link:$package"
& $dsh plugin --profile desktop add "link:$package"
```

Unreal Assistant settings stay as they were:

| Field | Value |
|---|---|
| Custom Agent Command | `<DeepSeek root>\resources\runtime\cli\bin\dsh.cmd` |
| Custom Agent Arguments | `--profile acp` |

## How it works

One package serves two cooperating roles because DSH isolates profiles:

```text
DSH desktop Plugins page
  DeepSeek ACP Resume  [switch]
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

- **Desktop role:** the bundle loads as an active, lightweight row in the Plugins page. It waits optionally for `acpAppStartup`; it never touches desktop stdio or chat sessions. The ordinary row switch and bundle switch are the user interface.
- **ACP role:** when `acpAppStartup` is accepted in `--profile acp`, an optional `ctx.inject` callback installs the in-process relay and publishes `acpResumeBridgeReady`. The stock ACP row waits for that service and then binds to the relay streams. Installed DSH package files are untouched.

While ON, `initialize` advertises `loadSession: true`. For `session/load`, the relay calls the stock server's own `session/resume` with an internal id, projects the durable transcript as standard `session/update` notifications, acknowledges the original load, then releases queued live backend notifications. Tools, MCP mounts, permission prompts, model routing, cancellation and persistence remain owned by the stock server. The restored conversation uses the real model context — no synthetic answer is generated by the plugin.

Replay covers durable ACP v1 display updates: user/assistant text and images, reasoning, tool calls, results and images. Orphaned tool calls are closed as failed. Usage counters and transient UI state are not replayed; `configOptions` come from the real `session/resume` response. Conversations without a relay cache are reconstructed from DSH's `session.v4.jsonl.zstd` log and attachment objects.

## Verify

- In the Plugins page / plugin inventory, the package appears as `dsh-plugin-deepseek-acp-resume` (row `include:deepseek-acp-resume`) and is active when ON.
- ON: `initialize.agentCapabilities.loadSession === true`; `session/load` replays history and then succeeds.
- OFF: stock `loadSession` is absent and `session/load` returns `-32601 Method not found: session/load`.
- Set `DSH_ACP_RESUME_DEBUG=1` before starting the client to write metadata-only diagnostics to `%USERPROFILE%\.dsh\acp-resume\relay.log`: switch transitions, replay counts, IDs and errors. Conversation text is never written there.

Automated tests use no network or model calls. From the repository root:

```bat
tests\run-tests.cmd
```

Or with Node 24:

```powershell
node tests\relay.test.cjs
```

Three dependency-free in-process groups cover ACP translation and replay ordering, persisted row/bundle switch state, and live OFF → ON → OFF behavior on the same running relay.

In real-environment verification (DSH `0.3.0-rc.3`, Node `24.22.3`, Windows):

- The plugin inventory lists this row with `enabled: true`, `fiberPhase: active`.
- Switching OFF through the plugin manager persists `- id: deepseek-acp-resume` / `disabled: true`; a fresh ACP process reports no `loadSession` capability and returns native `-32601`.
- On **the same already-running ACP process**, switching OFF makes the next `session/load` return native `-32601`; switching ON lets the next load succeed and replay 347 updates. Diagnostics record ON → OFF → ON.
- A new real DeepSeek conversation answered `DSH_PLUGIN_OK`; a fresh process loaded it with replay and correctly answered a follow-up from the resumed context.

## State, privacy, and uninstall

Default state directory: `%USERPROFILE%\.dsh\acp-resume` (override with `DSH_ACP_RESUME_HOME` or plugin `config.stateDir`).

- Authoritative switch state lives in the DSH desktop profile (`package.json` bundles and `cordis.patch.yml` row override), managed by DSH. Use the Plugins page switch rather than editing it manually.
- `sessions\<id>.jsonl`: local plaintext replay cache written only while ON. It is never uploaded by this plugin and may be deleted separately.
- `relay.log`: metadata only, only with `DSH_ACP_RESUME_DEBUG=1`.

The project includes no telemetry, extra network calls, credentials, or bundled model. ACP model requests remain owned by DSH. Do not commit `.dsh` state, API keys, session logs, or local installation records to a public repository.

To uninstall, from the repository root:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\Uninstall-DeepSeekAcpResume.ps1
```

This invokes `dsh plugin remove` for both `acp` and `desktop`, removing the dependency and bundle selection. Restart DSH desktop and Unreal Editor afterward. To pause without uninstalling, just switch the Plugins-page row OFF. Uninstalling never deletes DeepSeek's own session logs.

## Compatibility and limitations

- Tested only with DSH `0.3.0-rc.3`, Node `24.22.3`, and Windows. `engines.dsh` is `^0.3.0-rc.3`; this is not a claim of support for untested versions.
- Relies on Cordis optional injection ordering, the ACP stdio profile's stream binding, and DSH's persisted bundle/row-switch format. Re-test after DSH upgrades.
- Replay follows DSH's original workspace validation; a moved project directory may be rejected by native `session/resume`.
- If upstream adds native `session/load` with transcript replay, prefer it and retire this plugin.
- Independent community compatibility project, **not affiliated with or endorsed by DeepSeek or Epic Games**. DeepSeek, Unreal Engine, and Unreal Assistant are trademarks of their respective owners.

## License

[MIT](LICENSE)
