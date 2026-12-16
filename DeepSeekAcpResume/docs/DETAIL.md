# DeepSeek ACP Resume — Unreal Assistant / UE 5.9 `session/load` compatibility

A visible DSH Host plugin whose ordinary Plugins-page switch controls ACP v1 `session/load` and transcript replay for DeepSeek Harness. It fixes Unreal Engine 5.9 Unreal Assistant's `Method not found: session/load` when reopening a saved conversation that uses DSH as a Custom Agent. Version 1.1.0 provides the visible management row; the compatibility work stays in-process inside the ACP backend launched by Unreal.

## Visible control

The plugin is registered in the desktop profile, so after installation it appears as **DeepSeek ACP Resume** / **DeepSeek ACP 会话续接** with DSH's normal enable switch.

- **ON:** the persisted desktop row is enabled and its bundle selected. ACP backends report `agentCapabilities.loadSession = true`, translate `session/load` to stock `session/resume`, replay historical `session/update` notifications before acknowledging, and then continue the real resumed session.
- **OFF:** the persisted row is disabled or its bundle deselected. The ACP relay passes initialization, load, prompt and notifications through without rewriting or recording new transcript content. Stock DSH returns `-32601 Method not found: session/load`.

The ACP backend reads the persisted desktop state on each relevant operation, so a toggle takes effect on the next request of an already-running backend and also governs later UE launches when the DSH desktop app is closed. Restart Unreal Editor once after installing or updating plugin code so its ACP child process loads the new version.

## Installation

- Execution role: `dsh plugin --profile acp add link:<package>` — the relay loads inside `dsh --profile acp` once startup is accepted.
- Visible role: `dsh plugin --profile desktop add link:<package>` — after installation, the package appears as an active, lightweight row in the Plugins page. The same linked package can also be installed into a running desktop profile through `plugin_manager install_bundle`, which applies it live.

Both profiles link to the same package. The stock `@deepseek-ai/dsh-acp` package mounts on PassThrough streams supplied by the relay; installed DSH package files are not changed. An optional `ctx.inject(['acpAppStartup'], ...)` lets the same module stay active without installing any relay in the desktop profile. Unreal Assistant keeps its original Custom Agent command (`dsh.cmd --profile acp`).

## Switch source of truth

DSH's plugin manager persists switches in the desktop profile: `dsh.profile.bundles` in `package.json` and row overrides such as `- id: deepseek-acp-resume` / `disabled: true` in `cordis.patch.yml`. The ACP-side reader interprets both row-level and bundle-level OFF states. If no desktop profile exists at all, it defaults ON for headless use.

## State and limitations

- Default state path `$DSH_HOME/acp-resume`; `sessions/*.jsonl` is a plaintext local replay cache written while ON. `relay.log` is metadata-only and is written only with `DSH_ACP_RESUME_DEBUG=1`. Neither is uploaded by the plugin.
- Older conversations reconstruct from DSH's `session.v4.jsonl.zstd` plus attachment objects. Replay covers persistent ACP v1 display updates, not usage counters or transient UI.
- Tested with DSH 0.3.0-rc.3, Node 24.22.3, and Windows. Coupled to Cordis optional injection ordering, ACP stdio binding, and DSH's persisted switch format; re-test after upgrades. This does not claim support for untested versions.
- Uninstall removes the bundle from both `acp` and `desktop`. Independent community project, not affiliated with or endorsed by DeepSeek or Epic Games.
