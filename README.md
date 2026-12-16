# DeepSeek ACP Resume — Unreal Assistant / UE 5.9 会话恢复插件

[![tests workflow](https://github.com/xiaoqi995/dsh-deepseek-acp-resume/actions/workflows/tests.yml/badge.svg)](https://github.com/xiaoqi995/dsh-deepseek-acp-resume/actions/workflows/tests.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform: Windows](https://img.shields.io/badge/Platform-Windows-0078D6.svg)](#兼容范围与验证边界)

**v1.1.0 · Tested with DSH 0.3.0-rc.3 · Node 24.22.3 · Windows**

**中文：** 修复 UE5.9（Unreal Engine 5.9）的 Unreal Assistant 把 DeepSeek Harness（DSH）作为 Custom Agent 时，重开旧对话报 `Method not found: session/load`、重开编辑器后上次对话上下文丢失的问题。

**English:** Fixes Unreal Engine 5.9 (UE5.9) Unreal Assistant when using DeepSeek Harness (DSH) as a Custom Agent: reopen a saved conversation without `Method not found: session/load` or losing the previous context after restarting the editor. A visible DSH switch enables ACP v1 `session/load` compatibility and saved transcript replay.

## 快速安装 / TL;DR

前置条件：Windows、已安装 DeepSeek Harness 桌面版，且已有 `acp` 与 `desktop` 两个 DSH profile（分别运行过 `dsh --profile acp` 并打开过 DSH 桌面端）。在仓库根目录执行：

```powershell
git clone https://github.com/xiaoqi995/dsh-deepseek-acp-resume.git
cd dsh-deepseek-acp-resume
powershell -NoProfile -ExecutionPolicy Bypass -File .\Install-DeepSeekAcpResume.ps1
```

- **不需要改 UE 的 Custom Agent 命令**：仍保持原生的 `dsh.cmd --profile acp`。
- **不需要 UE C++ 插件**：这是装在 DSH 里的原生插件，不改 DSH 安装文件，也不改 UE 安装。
- 安装后重新打开 Unreal Editor，在 **DSH → 插件** 找到 **DeepSeek ACP 会话续接**（英文界面 **DeepSeek ACP Resume**），使用条目自带的开关。
- **打开**：声明 `loadSession: true`，把 `session/load` 转为原生 `session/resume` 并回放保存的历史；**关闭**：透明直通，可随时回滚到原生行为。

## 和原生行为对比

| 模式 | `loadSession` / `session/load` | 历史回放 / transcript replay | 重开旧对话的结果 |
|---|---|---|---|
| 原生 DeepSeek Harness ACP | 未声明 `loadSession`，不实现 `session/load` | 原生 `session/resume` 只恢复后端会话，不向客户端回放 | UE 调用 `session/load` 收到 `-32601`，界面报无法重开会话 |
| **本插件 ON** | 声明 `loadSession: true`，拦截 `session/load` → 原生 `session/resume` | 用标准 `session/update` 回放保存的 transcript，再确认 load | Saved conversation 重新显示消息／工具记录，可继续真实上下文 |
| **本插件 OFF** | 不改 `initialize`，不拦截，原样透传 | 不缓存、不回放 | 与原生 DSH 完全一致，可回滚排查 |

开关由 DSH 插件管理器持久化。ON 写下的状态在 DSH 桌面端关闭后仍对 UE 新启动的 ACP 后台生效；1.1.0 也会在下一次相关请求读取最新状态。

## 常见报错 / FAQ

### 1. 重开 Unreal Editor 后出现这些报错

```text
The agent could not reopen this conversation. If you send a message here, the agent answers without the earlier messages.
```

```text
代理报告了错误："Method not found": session/load
```

```text
Method not found: session/load
```

JSON-RPC 错误码：

```text
-32601
```

**原因：** UE 5.9 的 Unreal Assistant 重开已保存的 Custom Agent 对话时，通过 ACP v1 发送 `session/load`；DeepSeek Harness 的原生 ACP profile 只实现 `session/resume`。`session/resume` 能恢复真实会话，但不会把历史消息作为 `session/update` 回放给 UE。因此 UI 无法恢复消息，还可能回退到一个新的空会话。

**本插件怎么修复：** 开关打开时，插件在 DSH 进程内接管这条 stdio 通路：告诉 UE `loadSession: true`，把 `session/load` 调用原生的 `session/resume`，先回放保存的历史，再返回成功。之后继续提问时，回复来自真实恢复的 DeepSeek 会话，不是预设或伪造文本。

### 2. 重开编辑器后上次对话没有了，是数据被删了吗？

通常没有。DeepSeek 自己的持久日志仍在。问题是 UE 的读取方式和原生 DSH 暴露的 ACP 方法对不上。启用插件并选中**原来那个已保存对话**即可回放。若当时 UI 已回退新建了一个空对话，继续在那个新对话里打字不会找回旧上下文；请找到原来的 saved conversation。

### 3. 安装后还是报 `session/load` 怎么办？

- 确认 **DSH → 插件** 中 **DeepSeek ACP 会话续接 / DeepSeek ACP Resume** 的开关为打开。
- 如果插件页还没显示该条目，重启 DSH 桌面端刷新列表。
- 安装或更新插件代码后，完全关闭并重新打开一次 Unreal Editor，让它重新启动 `dsh --profile acp` 子进程。
- 仍无法判断时，可在启动 UE 前设 `DSH_ACP_RESUME_DEBUG=1`，查看 `%USERPROFILE%\.dsh\acp-resume\relay.log`。日志只记开关状态、回放条数、会话 ID 与错误，不含对话正文。

### 4. 关闭插件会怎样？

插件列表切到 OFF，或停用整个 bundle 后，ACP 中继透明直通：不声明 `loadSession`、不翻译 `session/load`、不回放、不写新缓存，原生 DSH 重新返回 `Method not found: session/load`。因此关闭就是一个干净的兼容性回滚开关，不必卸载。

### 5. 会不会修改 DSH、UE 或替模型回答？

不会改任何已安装的 DSH／UE 包文件，也没有额外模型、API Key、遥测或网络代码。插件只通过 DSH 的 profile 组合扩展；模型推理、Unreal MCP 工具、权限确认、取消与持久化仍由 DSH 原生 ACP 服务负责。

## 工作方式

```text
UE 5.9 Unreal Assistant ── Custom Agent: dsh.cmd --profile acp ──▶ DSH acp 进程
                                                                     │
                       ┌─────────────────────────────────────────────┤
                       │ DSH 原生插件读取桌面插件开关                │
                       │ ON : initialize/load 兼容 + transcript 回放 │
                       │ OFF: 原样透传                               │
                       └──────────────────────┬──────────────────────┘
                                              ▼
                        原生 @deepseek-ai/dsh-acp（真实模型 / UE MCP）
```

- 一个包同时服务两个 profile：`desktop` 上的条目是你看到的开关；`acp` profile 中的同一包执行兼容中继。
- 安装脚本会备份目标 profile 的小配置文件到 `%LOCALAPPDATA%\DeepSeekAcpResume\backups\`，然后调用官方 `dsh plugin --profile <name> add`。
- 详细安装、验证、状态目录与排错见 [中文插件文档](DeepSeekAcpResume/README.zh-CN.md) 或 [English plugin documentation](DeepSeekAcpResume/README.md)。

## 验证与测试

自动测试不访问网络、不调用模型：

```bat
tests\run-tests.cmd
```

也可以直接用 Node 24：

```powershell
node tests\relay.test.cjs
```

测试覆盖：进程内 `PassThrough` ACP 协议、真实形态的持久化开关解析、同一中继 `OFF → ON → OFF` 动态启停、历史回放顺序、实时通知排队、拒绝输入的缓存回滚、旧会话从 DSH v4 持久日志重建。GitHub Actions `tests` workflow 运行同一套测试。

在真实环境验证中（DSH `0.3.0-rc.3`、Node `24.22.3`、Windows）：

- 插件管理接口可列出该插件且 `fiberPhase` 为 `active`；切换 OFF 会持久化 `disabled: true`，新 ACP 进程返回原生缺失 `loadSession` 与 `-32601`。
- 同一个已运行的 ACP 进程：ON → 切 OFF 后下一次 `session/load` 返回原生 `Method not found`；再切 ON 后同进程成功恢复并先回放 **347 条**标准 ACP 更新。
- 真实 DeepSeek 新会话跨进程恢复后继续追问上一回复，回复正确，证明不是只显示静态文本。

## 隐私、状态与卸载

- 默认本地状态目录：`%USERPROFILE%\.dsh\acp-resume`，可用 `DSH_ACP_RESUME_HOME` 或插件配置 `stateDir` 覆盖。
- `sessions/*.jsonl`：插件开启时保存的本地明文回放缓存，不上传；关闭后不写新缓存。
- `relay.log`：仅 `DSH_ACP_RESUME_DEBUG=1` 时写，只含元数据。
- 暂停功能：在 DSH 插件页直接关闭开关。
- 卸载：`powershell -NoProfile -ExecutionPolicy Bypass -File .\Uninstall-DeepSeekAcpResume.ps1`，会从 `acp` 与 `desktop` 移除依赖与 bundle。不要删除 DSH 自己的会话日志。

## 仓库结构

```text
.
├── DeepSeekAcpResume/          # DSH 插件包（桌面开关角色 + ACP 中继）
│   ├── index.js
│   ├── cordis.patch.yml
│   ├── lib/{relay,enablement,bridge-core}.cjs
│   ├── locale/{en,zh}.json
│   ├── docs/DETAIL.md
│   └── package.json
├── Install-DeepSeekAcpResume.ps1
├── Uninstall-DeepSeekAcpResume.ps1
├── tests/                       # 无第三方依赖的进程内协议测试
├── .github/workflows/tests.yml  # GitHub Actions：Node 24
├── RELEASE_NOTES_v1.1.0.md      # 可复制的 GitHub Release 正文
├── LICENSE                      # MIT
└── README.md
```

## 兼容范围与验证边界

- 实测 DSH `0.3.0-rc.3`、Node `24.22.3`、Windows；`engines.dsh = ^0.3.0-rc.3`，范围未扩大到未测版本。
- 依赖 Cordis 可选注入顺序、ACP stdio 绑定和 DSH 插件管理器持久化格式（bundle 列表及 `cordis.patch.yml` 的 `disabled` 覆盖）；升级 DSH 后需复测。
- 回放用户／助手文字和图片、思考、工具调用及结果；用量计数和瞬时 UI 状态不回放，配置项取真实 `session/resume` 响应。恢复仍遵守 DSH 的原工程目录校验。
- 如 DSH 官方未来原生支持 `session/load` 与回放，优先采用官方实现并可卸载本插件。
- 本项目是独立社区插件，**与 DeepSeek、Epic Games 无隶属或背书关系**；不包含其源码或模型。

## License

[MIT](LICENSE)
