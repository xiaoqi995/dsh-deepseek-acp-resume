# DeepSeek ACP Resume

A visible DSH Host plugin whose ordinary Plugins-page switch controls ACP v1 `session/load` and transcript replay for DeepSeek Harness. Version 1.1.0 adds the management row; functionality remains local to the ACP backend that Unreal Assistant starts.

## Visible control

The plugin is registered in the desktop profile, so it appears as **DeepSeek ACP Resume** / **DeepSeek ACP 会话续接** with DSH's normal enable switch.

- **ON:** persisted desktop row enabled and its bundle selected. ACP backends report `agentCapabilities.loadSession = true`, translate `session/load` to stock `session/resume`, replay historical `session/update` notifications before acknowledging, and then continue the real resumed session.
- **OFF:** persisted row disabled or bundle deselected. The ACP relay passes initialization, load, prompt and notifications through without rewriting or recording new transcript content. Stock DSH returns `Method not found: session/load`.

The ACP backend reads the persisted desktop state on each relevant operation, so a toggle takes effect on the next request of an already-running backend and also governs later UE launches when the DSH desktop app is closed.

## Installation

- Execution role: `dsh plugin --profile acp add link:<package>` — relay loads inside `dsh --profile acp` once startup is accepted.
- Visible role: `dsh plugin --profile desktop add link:<package>` (this machine used `plugin_manager install_bundle` online) — appears as an active lightweight row in the Plugins page.

Both profiles link to the same package. The stock `@deepseek-ai/dsh-acp` package mounts on PassThrough streams supplied by the relay; installed DSH package files are not changed. An optional `ctx.inject(['acpAppStartup'], ...)` lets the same module stay active without installing any relay in the desktop profile.

## Switch source of truth

DSH's plugin manager persists switches in the desktop profile: `dsh.profile.bundles` in `package.json` and row overrides such as `- id: deepseek-acp-resume` / `disabled: true` in `cordis.patch.yml`. The ACP-side reader interprets both row-level and bundle-level OFF states. If no desktop profile exists at all, it defaults ON for headless use.

## State and limitations

- Default state path `$DSH_HOME/acp-resume`; `sessions/*.jsonl` is a plaintext local replay cache written while ON. `relay.log` is metadata-only and only written with `DSH_ACP_RESUME_DEBUG=1`.
- Older conversations reconstruct from DSH's `session.v4.jsonl.zstd` plus attachment objects. Replay covers persistent ACP v1 display updates, not usage counters or transient UI.
- Tested on DSH 0.3.0-rc.3, Node 24.22.3, Windows. Coupled to Cordis optional injection ordering, ACP stdio binding and DSH's persisted switch format; re-test after upgrades.
- Uninstall removes the bundle from both `acp` and `desktop`. Unaffiliated with DeepSeek or Epic Games.
