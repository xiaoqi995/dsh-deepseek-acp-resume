# v1.1.0 — DeepSeek ACP Resume: fix session/load for Unreal Assistant

DeepSeek ACP Resume is a DSH-native compatibility plugin for Unreal Engine 5.9 Unreal Assistant. It fixes saved-conversation reopening when DeepSeek Harness is used as a Custom Agent: Unreal sends ACP v1 `session/load`, while stock DSH exposes `session/resume` without transcript replay and returns `Method not found: session/load` (`-32601`).

## Highlights

- **Visible Plugins-page switch.** After installation, **DeepSeek ACP Resume** / **DeepSeek ACP 会话续接** appears in DSH → Plugins. The ordinary row switch controls the feature.
- **ON:** ACP backends advertise `agentCapabilities.loadSession = true`; `session/load` is translated to native `session/resume`, saved history is replayed as standard `session/update` notifications, and then the resumed real DeepSeek session continues.
- **OFF:** transparent passthrough. Initialization is unchanged, no replay or new transcript cache writes occur, and stock DSH returns `Method not found: session/load`. Useful as a rollback switch without uninstalling.
- **Persisted state across processes.** The desktop switch is persisted by DSH's plugin manager. An enabled state also applies to later Unreal launches when the DSH desktop app is closed. Version 1.1.0 reads the latest switch on the next relevant request of an already-running backend.
- **No UE C++ plugin or Custom Agent rewrite.** Unreal Assistant keeps launching `dsh.cmd --profile acp`; installed DSH package files are not modified.

## What changed in 1.1.0

- Added a visible DSH desktop Plugins-page entry. The ordinary plugin switch now controls whether the compatibility relay is active.
- Switched to persisted-switch control: an enabled desktop row activates `session/load` + replay for ACP backends; disabling the row or its bundle restores transparent stock ACP behavior.
- The switch is read from DSH's persisted desktop profile state, so it also applies to already-running ACP backends and remains effective when Unreal launches `dsh --profile acp` without the desktop app open.
- Added enablement-state tests and refreshed the installer to register the visible desktop row as well as the ACP backend.

## Built on 1.0.0

- DSH-native in-process ACP v1 relay; stock `@deepseek-ai/dsh-acp` mounts through the relay's PassThrough streams.
- Standard `session/update` replay for user/assistant text and images, reasoning, tool calls, results, and images, ordered before the load acknowledgement; live notifications arriving during resume are queued behind it.
- Replay cache plus reconstruction of pre-install conversations from DSH's `session.v4.jsonl.zstd` durable logs and attachment objects.
- Deterministic dependency-free protocol tests and live DSH verification.

## Tested environment

- DeepSeek Harness `0.3.0-rc.3`
- Node `24.22.3`
- Windows
- GitHub Actions `tests` workflow: passing on the release commit.

## Verification notes

- Plugin inventory lists the row as active when ON.
- Switching OFF persists `disabled: true`; a fresh DSH process returns no `loadSession` capability and native `-32601`.
- On the same already-running ACP backend, ON → OFF → ON changes the next `session/load` from successful replay (347 updates) to native `-32601` and back.
- A real new DeepSeek session was reopened in a fresh DSH process with transcript replay; a follow-up question was answered from the resumed context.
- Run the local suite with `tests\run-tests.cmd` or `node tests\relay.test.cjs` (no model or network calls).

## Compatibility

Tested only on Windows with DSH `0.3.0-rc.3` and Node `24.22.3` (`engines.dsh: ^0.3.0-rc.3`). The plugin relies on Cordis optional injection ordering, ACP stdio binding, and DSH's persisted switch format; re-test after DSH upgrades. Replay is limited to durable ACP v1 display updates and does not reproduce usage counters or transient UI. Native workspace validation still applies.

License: MIT. Independent community project, not affiliated with or endorsed by DeepSeek or Epic Games.
