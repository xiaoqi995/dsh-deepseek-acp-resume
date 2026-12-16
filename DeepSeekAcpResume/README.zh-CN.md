# DeepSeek ACP 会话续接 — Unreal Assistant / UE 5.9 会话恢复插件

**让 DeepSeek Harness（DSH）作为 Unreal Assistant Custom Agent 时可以重开旧对话：修复 UE5.9（Unreal Engine 5.9）的 `Method not found: session/load`，重启编辑器后找回上次对话与上下文，并通过可见开关启用 ACP v1 `session/load` 兼容与 transcript replay（历史回放）。**
[English documentation](README.md) · [插件详情](docs/DETAIL.md)

包名：`dsh-plugin-deepseek-acp-resume` · 版本 **v1.1.0** · **Tested with DSH `0.3.0-rc.3` · Node `24.22.3` · Windows** · MIT

## 为什么需要这个插件

Unreal Engine 5.9 的 Unreal Assistant 重新打开已保存的 Custom Agent 对话时，会通过 ACP v1 发送 `session/load`。DeepSeek Harness 的原生 ACP profile 支持 `session/resume`，但不实现 `session/load`；原生的 `session/resume` 只恢复后端会话，**不会把历史作为 `session/update` 回放给客户端**。因此界面通常会报：

```text
The agent could not reopen this conversation. If you send a message here, the agent answers without the earlier messages.
```

```text
代理报告了错误："Method not found": session/load
```

```text
Method not found: session/load
```

JSON-RPC 错误码：`-32601`。

上次对话通常仍保存在 DSH 的本地持久化中；缺的是 ACP 方法兼容与给 Unreal 客户端的历史回放。本插件是 **DSH 原生、进程内的兼容层**，在 DSH 插件页面用一个普通开关控制是否启用 `session/load` 与回放。

## 安装后你会看到什么

打开 **DSH → 插件**，查找 **DeepSeek ACP 会话续接**（英文界面 **DeepSeek ACP Resume**）。它直接使用 DSH 插件列表自带的开关，没有另造设置页。

| 开关状态 | 实际效果 |
|---|---|
| **打开（ON）** | ACP 后台声明 `loadSession = true`。中继拦截 `session/load`，调用原生 `session/resume`，按顺序把历史作为标准 `session/update` 回放，再确认 load，Unreal Assistant 因此能恢复消息与工具记录。之后的新提问继续使用真实恢复的 DeepSeek 上下文。 |
| **关闭（OFF）** | 透明直通：不改 `initialize` 能力、不拦截／不回放 `session/load`、关闭期间不写新对话缓存。原生 DSH 重新返回 `Method not found: session/load`。可用于回滚、对照和排查。 |

开关状态由 DSH 插件管理器持久化在桌面 profile。开关为 ON 时，即使 DSH 桌面端没有运行，之后启动的 UE 也会启用兼容功能。1.1.0 中，已经运行的 ACP 后台会在下一次相关请求读取最新开关；安装或更新插件代码后，重新打开一次 Unreal Editor，让新 ACP 子进程加载新代码。

### 原生 DSH 与本插件对比

| 模式 | `loadSession` / `session/load` | 历史回放 | 重开已保存对话 |
|---|---|---|---|
| 原生 DeepSeek Harness ACP | 未声明 `loadSession`，不实现 `session/load` | 原生 `session/resume` 恢复会话上下文，但不会向客户端回放 | UE 收到 `-32601`，提示无法重开该对话 |
| **本插件 ON** | 声明 `loadSession: true`；`session/load` → 原生 `session/resume` | 在 load 成功响应前用标准 `session/update` 回放历史 | 历史与工具记录恢复，真实上下文可继续 |
| **本插件 OFF** | 不改写，请求原样交给原生服务 | 关闭 | 与原生 DSH 一致；无需卸载即可回滚 |

## 快速安装

前置条件：Windows、已安装 DeepSeek Harness 桌面版，并已有 `acp`、`desktop` 两个 DSH profile（分别运行过 `dsh --profile acp`、打开过 DSH 桌面端）。从仓库根目录执行：

```powershell
git clone https://github.com/xiaoqi995/dsh-deepseek-acp-resume.git
cd dsh-deepseek-acp-resume
powershell -NoProfile -ExecutionPolicy Bypass -File .\Install-DeepSeekAcpResume.ps1
```

- **不需要改 Unreal Assistant 的 Custom Agent 命令**：仍是原生 `dsh.cmd --profile acp`。
- **不需要 UE C++ 插件**；这是 DSH 侧原生插件，也不会修改已安装的 DSH 或 UE 包文件。
- 安装后重启一次 Unreal Editor。若 DSH 插件页尚未刷新出条目，关闭并重开 DSH 桌面端。

安装脚本先把 profile 的小配置文件备份到 `%LOCALAPPDATA%\DeepSeekAcpResume\backups\`，再调用官方 DSH CLI：

```text
dsh plugin --profile acp add link:<本包路径>
dsh plugin --profile desktop add link:<本包路径>
```

若通过 CLI 注册 desktop profile，建议先关闭 DSH 桌面端。在已运行的 DSH 中，也可以通过插件管理器的 `plugin_manager install_bundle` 安装同一个包，它会热生效到列表。

不运行脚本时，可在仓库根目录手动执行：

```powershell
$dsh = "<DeepSeek 安装目录>\resources\runtime\cli\bin\dsh.cmd"
$package = (Resolve-Path ".\DeepSeekAcpResume").Path
& $dsh plugin --profile acp add "link:$package"
& $dsh plugin --profile desktop add "link:$package"
```

Unreal Assistant 保持原设置：

| 字段 | 值 |
|---|---|
| Custom Agent Command | `<DeepSeek 安装目录>\resources\runtime\cli\bin\dsh.cmd` |
| Custom Agent Arguments | `--profile acp` |

## 工作方式

DSH 的 profile 相互隔离，因此同一个包承担两个协作角色：

```text
DSH 桌面端插件列表
  DeepSeek ACP 会话续接  [开关]
        │ 持久化到 desktop profile（bundle 选择 + disabled 覆盖）
        ▼
UE 启动 dsh --profile acp
  ┌──────────────────── 同一个 DSH 进程 ────────────────────┐
  │  插件按需读取桌面开关                                   │
  │  ON ：改写 initialize/load + 回放历史                    │
  │  OFF：全部原样透传                                      │
  │            │ SDK 面向的 stdio（进程内 PassThrough）      │
  │            ▼                                           │
  │  原生 @deepseek-ai/dsh-acp（不改安装文件）              │
  │  真实模型、工具、UE MCP、权限确认、持久化               │
  └─────────────────────────────────────────────────────────┘
```

- **桌面角色：** 作为轻量、active 的插件条目出现在 DSH 插件列表，登记用户可见的开关；可选等待 `acpAppStartup`，从不接触桌面端聊天或 stdio。
- **ACP 角色：** `--profile acp` 的启动被接受后，可选的 `ctx.inject(['acpAppStartup'], ...)` 回调安装进程内中继并提供 `acpResumeBridgeReady`。原生 ACP 行等它就绪后才挂载，因此绑定到中继的进程内流；不修改已安装的 DSH 包文件。

开关打开时，`initialize` 才声明 `loadSession: true`。处理 `session/load` 时，中继用内部 id 调用原生 `session/resume`，把持久对话投影为标准 `session/update`，先回放再确认原 load，然后释放排队中的实时后端通知。模型路由、工具、MCP、权限、取消、持久化仍由原生服务负责；回答来自真实恢复的 DeepSeek 上下文，不是插件伪造的回复。

回放覆盖持久化的 ACP v1 可见内容：用户／助手文字与图片、思考、工具调用、结果和图片；没有结果的悬空工具调用以 failed 关闭。用量计数与瞬时 UI 状态不回放，当前 `configOptions` 来自真实 `session/resume` 响应。没有中继缓存的旧会话从 DSH 的 `session.v4.jsonl.zstd` 日志及附件对象重建。

## 验证

- 插件页／插件清单中可找到 `dsh-plugin-deepseek-acp-resume`（条目 `include:deepseek-acp-resume`），开启时为 active。
- ON：`initialize.agentCapabilities.loadSession === true`；`session/load` 先回放再成功返回。
- OFF：原生 `loadSession` 缺失；`session/load` 返回 `-32601 Method not found: session/load`。
- 启动客户端前设 `DSH_ACP_RESUME_DEBUG=1`，可在 `%USERPROFILE%\.dsh\acp-resume\relay.log` 查看仅元数据的诊断：开关切换、回放条数、会话 ID 与错误；不记录对话文字。

自动测试不访问网络、不调用模型。从仓库根目录执行：

```bat
tests\run-tests.cmd
```

也可以直接用 Node 24：

```powershell
node tests\relay.test.cjs
```

3 组无第三方依赖的进程内测试覆盖 ACP 翻译与回放顺序、持久化行／bundle 开关状态，以及同一个运行中中继的 `OFF → ON → OFF` 动态行为。

在真实环境验证中（DSH `0.3.0-rc.3`、Node `24.22.3`、Windows）：

- 插件清单列出该行，`enabled: true`、`fiberPhase: active`。
- 通过插件管理器关闭开关会持久化 `- id: deepseek-acp-resume` / `disabled: true`；新的真实 ACP 进程不报告 `loadSession`，并返回原生 `-32601`。
- **同一个已运行的 ACP 进程**：切 OFF 后下一次 `session/load` 返回原生 `-32601`；再切 ON 后下一次 load 成功并先回放 347 条更新。诊断按顺序记录 ON → OFF → ON。
- 真实 DeepSeek 新会话回复 `DSH_PLUGIN_OK`；全新进程加载它并回放后，追问上一回复仍答对，证明恢复的是真实上下文。

## 状态、隐私与卸载

默认状态目录：`%USERPROFILE%\.dsh\acp-resume`（用 `DSH_ACP_RESUME_HOME` 或插件配置 `stateDir` 覆盖）。

- 开关权威状态由 DSH 插件管理器保存在 desktop profile（`package.json` bundles 与 `cordis.patch.yml` 行覆盖）。请用插件页开关，不要手改。
- `sessions\<id>.jsonl`：仅在 ON 时写的本地明文回放缓存，不上传，可单独删除。
- `relay.log`：仅 `DSH_ACP_RESUME_DEBUG=1` 时写，只有元数据。

项目没有遥测、额外网络调用、凭据或内置模型；模型请求由 DSH 发出。不要把 `.dsh` 状态、API Key、对话日志或个人安装记录提交到公开仓库。

从仓库根目录卸载：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\Uninstall-DeepSeekAcpResume.ps1
```

脚本对 `acp` 与 `desktop` 同时调用 `dsh plugin remove`，移除依赖与 bundle 选择。之后重启 DSH 桌面端和 Unreal Editor。只暂停不必卸载，直接关插件列表里的开关即可。卸载不会删除 DeepSeek 自己的会话日志。

## 兼容边界

- 仅实测于 DSH `0.3.0-rc.3`、Node `24.22.3`、Windows；`engines.dsh` 是 `^0.3.0-rc.3`，不代表支持未测版本。
- 依赖 Cordis 可选注入顺序、ACP stdio profile 的进程流绑定、DSH 持久化的 bundle/行开关格式；DSH 升级后请重新测试。
- 回放遵循 DSH 原有的工程目录校验；移动过工程目录可能被原生 `session/resume` 拒绝。
- 若上游将来原生支持 `session/load` 和对话回放，优先采用官方实现并可卸载本插件。
- 独立社区兼容项目，**与 DeepSeek、Epic Games 无隶属或背书关系**；相关商标归各自权利人所有。

## 许可证

[MIT](LICENSE)
