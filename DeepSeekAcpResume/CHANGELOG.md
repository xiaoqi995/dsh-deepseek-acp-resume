# Changelog

## 1.1.0 — 2026-12-16

- Added a visible DSH desktop Plugins-page entry. The ordinary plugin switch now controls whether the compatibility relay is active.
- Switched to persisted-switch control: an enabled desktop row activates `session/load` + replay for ACP backends; disabling the row or its bundle restores transparent stock ACP behavior.
- The switch is read from DSH's persisted desktop profile state, so it also applies to already-running ACP backends and remains effective when Unreal launches `dsh --profile acp` without the desktop app open.
- Added enablement-state tests and refreshed the installer to register the visible desktop row as well as the ACP backend.

## 1.0.0 — 2026-12-16

- First DSH-native release (`dsh-plugin-deepseek-acp-resume`), tested with DeepSeek Harness `0.3.0-rc.3` on Windows.
- Added an in-process ACP v1 relay that loads inside a DSH ACP stdio profile alongside the stock `@deepseek-ai/dsh-acp` server; no installed DSH package file is patched.
- Advertises `agentCapabilities.loadSession = true` and translates client `session/load` into the stock server's native `session/resume`.
- Replays user/assistant text and images, reasoning, tool calls, and tool results as ordered `session/update` notifications before acknowledging `session/load`.
- Persists a wire-level transcript cache and reconstructs pre-install conversations from DeepSeek's durable `session.v4.jsonl.zstd` logs, including sandboxed image attachments.
- Queues live backend notifications during resume behind the replay and load acknowledgement.
- Added Cordis readiness ordering so the stock ACP server binds through the relay without modifying its package.
- Added deterministic in-process tests and live DSH verification.
