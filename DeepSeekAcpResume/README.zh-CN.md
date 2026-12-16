# DeepSeek ACP 会话续接

**在 DSH 插件列表里可见、由列表里的普通开关控制启停的 ACP 历史续接插件**

包名：`dsh-plugin-deepseek-acp-resume` · 版本 **1.1.0** · 实测 DSH `0.3.0-rc.3` / Windows / Node 24.22.3 · MIT

## 你会看到什么

安装后打开 **DSH → 插件**，可以找到：

- 英文界面：**DeepSeek ACP Resume**
- 中文界面：**DeepSeek ACP 会话续接**

它使用 DSH 插件列表自带的开关，没有另造一个设置页。

| 开关状态 | 实际效果 |
|---|---|
| **打开（默认）** | `dsh --profile acp` 声明 `loadSession = true`，把 `session/load` 翻译为真实 `session/resume` 并回放历史。**一直生效**：后来启动的 UE 编辑器／ACP 进程即使此时 DSH 桌面端没开着，也会按已保存的开关状态启用；已经打开的 ACP 进程也会在下一个请求读取到开关变化。 |
| **关闭** | 中继进入透明直通模式：不改 `initialize` 能力、不翻译 `session/load`、不写对话缓存。原生 DSH 会重新返回 `Method not found: session/load`，即与安装插件前的原生行为一致。 |

开关状态由 DSH 插件管理器保存在 `desktop` profile 的配置文件里，不靠桌面端进程一直运行来维持。

> 本机已安装并开启。若插件页还没有刷新出条目，关掉再打开 DSH 桌面端即可。修改开关后不用重启即可影响下一次 ACP 请求；重开 UE 编辑器后新启动的 DSH 进程也读到同一个开关。

## 为什么一个插件同时装在 desktop 和 acp

DSH 的插件列表只显示当前桌面 profile 的插件，而 UE 启动的是独立的 `dsh --profile acp` 进程。1.1.0 用一个包承担两种角色：

```text
DSH 桌面端插件列表
  DeepSeek ACP 会话续接  [开关]  ← 你操作的地方
        │ 状态持久化到 desktop profile
        ▼
UE 启动 dsh --profile acp
  ┌──────────────────── 同一个 DSH 进程 ────────────────────┐
  │  插件读取桌面开关状态                                   │
  │  开：initialize/load 改写 + 历史回放                    │
  │  关：原样透传                                          │
  │            │ SDK 面向的 stdio（进程内管道）              │
  │            ▼                                           │
  │  原生 @deepseek-ai/dsh-acp（不改安装文件）              │
  │  真实模型、工具、UE MCP、权限、持久化                   │
  └─────────────────────────────────────────────────────────┘
```

- 在桌面 profile 中，插件正常激活，登记开关并等待可选的 ACP 启动服务；它不会碰桌面端的 stdio 或聊天。
- 在 ACP profile 中，`acpAppStartup` 出现后插件用两个 `PassThrough` 接管进程交给原生 `@deepseek-ai/dsh-acp` 的 stdio，并提供 `acpResumeBridgeReady`，原生 ACP 行等它就绪后才挂载。
- **不修改 DSH 安装目录下的任何包文件**，只通过 profile 的 bundle/宿主补丁组合扩展。

## 生效后的行为

开关打开时处理客户端 `session/load`：

1. 若桌面会话开关为开，发内部 `session/resume` 给同进程的原生 ACP 服务。
2. 原生恢复真实持久会话，保留 cwd、编辑器 MCP、模型、权限与真实上下文。
3. 插件先把历史作为标准 `session/update` 回放，再返回 `session/load` 成功响应；恢复期间实时通知排在响应后。
4. 新提问继续由真实 DeepSeek 会话处理，不是假回复。
5. 开关关闭时以上改写全部不执行，直接走原生服务。

历史来源：经开启状态插件观察过的对话有 `sessions\<id>.jsonl` 回放缓存；安装前旧会话或日志更新时从 DSH 的 `session.v4.jsonl.zstd` 持久日志重建，支持文字、图片附件、思考、工具调用与结果。配置项由真实 `session/resume` 返回，usage/瞬时 UI 不参与回放。

## 安装说明

本机已安装，无需重复执行。给其他机器安装：

先决条件：已有 `acp` profile（以前运行过 `dsh --profile acp`）和 `desktop` profile（安装过 DSH 桌面端）。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\DSHPlugin\Install-DeepSeekAcpResume.ps1
```

脚本会：

1. 备份目标 profile 的小配置文件到 `%LOCALAPPDATA%\DeepSeekAcpResume\backups\`；
2. 调用官方 `dsh plugin --profile acp add link:<本包>`，安装执行中继的 ACP 侧；
3. 调用官方 `dsh plugin --profile desktop add link:<本包>`，注册可见插件条目（若桌面端已开，建议先退出再执行；本机实际安装使用 DSH 的 `plugin_manager install_bundle` 在线完成，无需重启）。

手动安装等价命令：

```powershell
& "D:\deepseek\resources\runtime\cli\bin\dsh.cmd" plugin --profile acp add "link:D:/ue5 project AI/ue_dsh_plugin/DSHPlugin/DeepSeekAcpResume"
& "D:\deepseek\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add "link:D:/ue5 project AI/ue_dsh_plugin/DSHPlugin/DeepSeekAcpResume"
```

UE 的 Unreal Assistant 保持原配置即可：

| 字段 | 值 |
|---|---|
| Custom Agent Command | `D:\deepseek\resources\runtime\cli\bin\dsh.cmd` |
| Custom Agent Arguments | `--profile acp` |

装好或更新插件后，完全关闭并重新打开一次 UE 编辑器，让旧 ACP 子进程退出、新进程加载新版代码。

## 如何确认开关生效

### 在插件列表

打开 DSH → 插件，找到 **DeepSeek ACP 会话续接 / DeepSeek ACP Resume**，右边是普通启用开关。关闭时条目仍保留但显示禁用，重新打开即恢复。

命令行查看本机持久状态：桌面端 `profiles\desktop\cordis.patch.yml` 中出现

```yaml
- id: deepseek-acp-resume
  disabled: true
```

表示开关关；该覆盖被移除（或 `disabled: false`）且 `desktop/package.json` 的 bundles 仍含 `dsh-plugin-deepseek-acp-resume` 表示开。

### 观察 ACP 行为

- 开关关：`initialize` 不再返回 `loadSession: true`；`session/load` 返回原生 `-32601 Method not found: session/load`。
- 开关开：`initialize` 返回 `loadSession: true`；`session/load` 响应前先回放历史，再成功恢复。
- 需要元数据诊断日志时，启动 UE 前设 `DSH_ACP_RESUME_DEBUG=1`，查看 `%USERPROFILE%\.dsh\acp-resume\relay.log` 里的 `compatibility switch is ON/OFF`、回放条数；不记对话内容。

本机 1.1.0 已验证：

- DSH 实际插件管理 API 列表：`moduleName=dsh-plugin-deepseek-acp-resume`，`enabled=true`，`fiberPhase=active`。
- 用同一插件管理 API 切 OFF：持久配置写入 `disabled: true`；新的真实 DSH 进程返回原生 `loadSession` 缺失与 `Method not found: session/load`。
- **同一个已运行的 DSH ACP 进程**：ON → 切 OFF → 请求 `session/load` 得原生错误 → 切 ON → 同进程 `session/load` 成功回放 347 条。日志按顺序记录 `switch is ON → OFF → ON`。
- 全新真实 DeepSeek 会话跨进程测试：`DSH_PLUGIN_OK` 后退出，用新进程 `session/load` 回放原提问／思考／回答，再追问仍回复 `DSH_PLUGIN_OK`。
- `DSHPlugin\tests\run-tests.cmd`：3 组进程内协议测试全部通过，含 OFF→ON→OFF 动态开关。

## 状态与隐私

默认状态目录：`%USERPROFILE%\.dsh\acp-resume`（`DSH_ACP_RESUME_HOME` 或插件 config `stateDir` 可覆盖）。

- 开关本体的持久状态位于 `desktop` profile 配置，不在本目录；不要手改，优先用插件列表开关。
- `sessions\*.jsonl`：开启状态下的本地明文回放缓存；关闭时不写新对话缓存。已有旧缓存不会自行上传，可手删。
- `relay.log`：仅 `DSH_ACP_RESUME_DEBUG=1` 时写，只含元数据。
- 没有遥测、额外网络代码或额外账号；模型请求仍由 DSH 自己发出。

## 卸载

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\DSHPlugin\Uninstall-DeepSeekAcpResume.ps1
```

脚本从 `acp` 与 `desktop` 两个 profile 调用官方 `dsh plugin remove`（同时移除依赖与 bundles 条目）。重启 DSH 桌面端和 UE 后恢复原始行为。只想暂停功能不必卸载，直接关插件列表里的开关即可。状态目录 `%USERPROFILE%\.dsh\acp-resume` 可手删；不要删 DSH 自己的会话数据。

## 兼容边界

- 仅实测于 DSH `0.3.0-rc.3` / Node `24.22.3` / Windows；`engines.dsh` 为 `^0.3.0-rc.3`，其它版本需复测。
- 依赖 Cordis 可选注入顺序、ACP stdio profile 的进程流绑定、插件管理器持久化格式（bundle 列表与 `cordis.patch.yml` disabled 覆盖）；DSH 升级后应重新跑测试。
- 若未来官方原生补齐 `session/load` 与回放，直接用官方实现并卸载本插件。
- 不包含 DeepSeek 或 Epic 的源码；与二者无隶属或背书关系。
