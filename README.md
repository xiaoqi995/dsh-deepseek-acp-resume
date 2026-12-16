# DeepSeek ACP Resume

**DeepSeek Harness 的可见插件开关 + ACP v1 会话续接兼容层**  
[English plugin documentation](DeepSeekAcpResume/README.md) · [中文插件文档](DeepSeekAcpResume/README.zh-CN.md)

版本 **1.1.0** · 实测 DSH `0.3.0-rc.3` / Node `24.22.3` / Windows · MIT License

## 解决什么问题

Unreal Engine 5.9 的 Unreal Assistant 重开 Custom Agent 的已保存对话时会发送 ACP v1 `session/load`。DeepSeek Harness 的原生 ACP profile 只提供 `session/resume`，不实现 `session/load`，且原生恢复不会向客户端回放历史，因此会报：

```text
Method not found: session/load
```

这个项目给 DeepSeek Harness 增加一层本地进程内 ACP 中继：

- 在 DSH 的普通插件列表里显示 **DeepSeek ACP 会话续接 / DeepSeek ACP Resume**；
- 插件列表的普通开关控制兼容功能是否启用；
- 打开时，把 `session/load` 转为原生的 `session/resume` 并回放保存的对话，再继续真实会话；
- 关闭时，透明直通，保持原生行为；
- **不改 DSH 安装目录里的包文件，不需要 UE C++ 插件，也不修改 UE 的 Custom Agent 命令。**

```text
DSH 插件列表：DeepSeek ACP 会话续接 [开关]
                     │ 开关持久化于 desktop profile
                     ▼
UE → dsh.cmd --profile acp
       插件（桌面状态为开：改写/回放；为关：透明直通）
                     │ 进程内 stdio 管道
                     ▼
       原生 @deepseek-ai/dsh-acp（真实模型、工具、UE MCP）
```

## 开关行为

| 开关 | 行为 |
|---|---|
| **打开** | `initialize` 声明 `loadSession: true`；`session/load` 调用原生 `session/resume`，按顺序回放历史，再确认恢复；后续提问保留真实上下文。状态持久保存，DSH 桌面端关闭后 UE 新启动的 ACP 后台仍生效。 |
| **关闭** | 不声明 `loadSession`、不拦截 `session/load`、不回放、不写新缓存。原生 DSH 返回 `Method not found: session/load`。 |

已运行的 1.1.0 ACP 后台在下一次相关请求读取最新开关；安装或更新代码后重开一次 UE 编辑器加载新代码。

## 安装

要求：Windows、DeepSeek Harness 桌面版、已经生成 `acp` 与 `desktop` 两个 DSH profile（分别运行过 `dsh --profile acp` 和 DSH 桌面端）。

```powershell
git clone https://github.com/xiaoqi995/dsh-deepseek-acp-resume.git
cd dsh-deepseek-acp-resume
powershell -NoProfile -ExecutionPolicy Bypass -File .\Install-DeepSeekAcpResume.ps1
```

安装脚本定位 `dsh.cmd` 并调用官方 `dsh plugin --profile <name> add`：

1. 在 `acp` profile 安装实际执行的中继；
2. 在 `desktop` profile 注册可见的开关行；
3. 将安装前的 profile 小配置文件备份到 `%LOCALAPPDATA%\DeepSeekAcpResume\backups\`。

若 DSH 桌面端开着，CLI 注册 desktop 前建议先退出，注册完成后再打开；在已经运行的 DSH 中也可通过插件管理器的「添加本地插件」安装同一个包目录。

Unreal Assistant 保持原设置：

| 字段 | 值 |
|---|---|
| Custom Agent Command | `<DeepSeek 安装目录>\resources\runtime\cli\bin\dsh.cmd` |
| Custom Agent Arguments | `--profile acp` |

重启 Unreal Editor 一次即可。

## 验证

插件页刷出条目后可见 **DeepSeek ACP 会话续接 / DeepSeek ACP Resume**，当前为启用。也可检查持久化配置：

- `profiles/desktop/package.json` 的 `dsh.profile.bundles` 含 `dsh-plugin-deepseek-acp-resume`；
- `profiles/desktop/cordis.patch.yml` 无本插件 `disabled: true` 覆盖时为开；出现 `- id: deepseek-acp-resume` / `disabled: true` 时为关；
- `dsh --profile acp --dump-config` 应含 `deepseek-acp-resume` 与 `acpResumeBridgeReady`。

自动测试（无网络、无模型调用）：

```bat
tests\run-tests.cmd
```

也可以直接用 Node 24：

```powershell
node tests\relay.test.cjs
```

测试覆盖：真实 `PassThrough` 进程内协议、兼容开关持久状态解析、同进程 `OFF → ON → OFF` 动态生效、回放顺序、实时通知排队、拒绝输入缓存回滚、预装历史从 v4 持久日志重建。

真实环境还验证了：通过插件管理器关闭开关后新进程返回原生 `Method not found`；同一个已运行真实 ACP 进程关闭开关立即返回原生错误，再打开后同进程成功回放 347 条；真实 DeepSeek 会话跨进程恢复后追问上一回复能答对原文。

更详细说明见 [中文插件文档](DeepSeekAcpResume/README.zh-CN.md)、[English documentation](DeepSeekAcpResume/README.md) 与 [插件详情](DeepSeekAcpResume/docs/DETAIL.md)。

## 隐私与状态

- 默认本地状态：`%USERPROFILE%\.dsh\acp-resume`。可用 `DSH_ACP_RESUME_HOME` 或插件配置 `stateDir` 覆盖。
- `sessions/*.jsonl` 是开启状态下为经手会话保存的本地明文回放缓存；不上传。
- 设 `DSH_ACP_RESUME_DEBUG=1` 才写 `relay.log`，只含开关状态、回放条数、ID、错误等元数据，不含对话文字。
- 项目不包含遥测或额外网络代码。模型请求由 DSH 自己发出。**不要提交 `.dsh` 目录、API Key、会话日志或 `INSTALLED.md` 等本机信息。**

## 卸载

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\Uninstall-DeepSeekAcpResume.ps1
```

脚本从 `acp` 与 `desktop` 同时移除插件。只暂停功能不必卸载，直接在插件列表关闭开关即可。本地状态目录可另删，不要删 DSH 自己保存的会话。

## 目录结构

```text
.
├── DeepSeekAcpResume/          # DSH 插件包（同时包含桌面控制角色与 ACP 中继）
│   ├── index.js
│   ├── cordis.patch.yml
│   ├── lib/{relay,enablement,bridge-core}.cjs
│   ├── locale/{en,zh}.json
│   ├── docs/DETAIL.md
│   └── package.json
├── Install-DeepSeekAcpResume.ps1
├── Uninstall-DeepSeekAcpResume.ps1
├── tests/                       # 无需额外 npm 依赖的进程内协议测试
├── .github/workflows/tests.yml  # GitHub Actions：Node 24 运行测试
├── LICENSE                      # MIT
└── README.md
```

## 兼容边界

- 实测 DSH `0.3.0-rc.3`、Node `24.22.3`、Windows；`engines.dsh = ^0.3.0-rc.3`。
- 依赖 Cordis 可选注入顺序、ACP stdio 绑定及 DSH 插件管理器持久化格式（bundle 列表和 `cordis.patch.yml` 的 `disabled` 覆盖）；升级 DSH 后请重新测试。
- 回放用户/助手文字与图片、思考、工具调用及结果；用量计数与瞬时 UI 不复刻。恢复沿用 DSH 的工程目录校验；移动过的工程目录可能被原生拒绝恢复。
- 如 DSH 官方以后原生补齐 `session/load` 与回放，优先采用官方实现并卸载本插件。
- 独立社区项目，与 DeepSeek、Epic Games 无隶属或背书关系。

## License

[MIT](LICENSE)
