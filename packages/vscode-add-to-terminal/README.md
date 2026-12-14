# Add to Terminal

> 一键将文件引用、选中代码行范围、编译报错信息发送到终端，或直接送进 **DSH 当前选中的会话输入框**（DSH Desktop / DSH Web）——只写草稿，不自动提交。

![demo](demo.gif)

## 痛点

使用 Claude Code、DSH 等 AI 编程工具时，手动复制文件路径、行号和报错信息会频繁打断编码。Add to Terminal 把这些引用一次送到终端或 DSH 输入框，你只需要补充问题后回车。

## 核心功能

- **文件 + 行号引用**：编辑器中右键或 `Ctrl+Alt+T`（macOS `Cmd+Alt+T`），发送 `` `src/app.ts:42-58` ``。
- **资源管理器文件引用**：多选文件后右键，发送文件路径。
- **诊断信息**：红色/黄色波浪线的灯泡 Quick Fix 中加入 "Add to Terminal"。
- **终端目标**：发送到当前终端，不自动执行。
- **DSH 自动目标**：自动投递到 DSH 当前选择的会话，不弹页面列表、不需要记住页面。
- **失败分级**：DSH 不在线时按配置回退终端；已推送但未确认的写入不会自动重发，避免重复插入。

## 发送到 DSH（自动目标）

引用会变成 `@` 引用写入当前 DSH 会话的输入框草稿，不自动提交：

```text
@src/app.ts:30-45
@src/app.ts:42 error: Cannot find name 'foo'
```

工作方式：

- 扩展在操作系统临时目录的实例发现文件中找到运行中的 DSH 宿主；同时运行时优先 DSH Desktop。
- Host 自动选择**当前可写且最近聚焦的页面**。DSH Desktop 中选择哪个会话，就写入哪个会话的输入框，不需要在 VS Code 里再选页面。
- 状态栏显示连接状态和当前会进入的 DSH 会话，例如 `🔌 DSH 桌面版 已连接 · docs.10coding-demos · 线性代数讲义`。
- 状态栏项同时是全局 DSH 投递开关：点击关闭后显示 `DSH 已关闭 · 仅终端`，之后引用只发终端，并且停止探测 DSH；再次点击恢复正常投递。开关使用全局状态保存，不是按工作区保存。
- 关闭投递不会退出 DSH，也不会关闭 DSH 页面；它只影响 VS Code 扩展是否向 DSH 投递。手动关闭优先于 `destination` 和 `fallbackToTerminal`：`destination=both` 也只会发终端，`fallbackToTerminal=false` 也直接走终端。
- 不再提供「DSH 页面」树视图、页面 Quick Pick 和目标记忆。`destination=terminal` 时状态栏显示 `终端模式`，此时页面开关不可用；如需 DSH，把 destination 改为 `dsh` 或 `both`。
- `addToTerminal.dshFocus` 默认关闭；打开后，桌面版通过 `dsh://open` 聚焦窗口，网页版打开裸地址。收到内容时页面标签/窗口标题会闪 `●` 6 秒。
- 相对路径只在文件确实位于当前 DSH 会话工作目录下时使用；否则自动使用绝对路径。

前置条件：

- VS Code 扩展：本包最新版（当前包包含全局 DSH 投递开关）
- DSH 插件：`dsh-add-to-terminal` 最新版（协议 v1），DSH 版本需满足 `^0.3.0-rc.2`
- 协议版本需匹配；旧版插件 0.3.x / 扩展 0.6.x 与当前协议不互通，需要一起升级

`addToTerminal.dshUrl` / `addToTerminal.dshToken` 可以固定一个 DSH 宿主地址和桥接能力令牌；留空则自动发现。

## 配置

| 设置项 | 说明 | 默认值 |
|---|---|---|
| `addToTerminal.destination` | `dsh`（自动投递当前 DSH 会话）/ `terminal` / `both` | `dsh` |
| `addToTerminal.fallbackToTerminal` | DSH 不可用或确定失败时回退终端；不确定写入不回退 | `true` |
| `addToTerminal.dshUrl` | 固定一个 DSH 宿主地址；留空自动发现 | 空 |
| `addToTerminal.dshToken` | 固定宿主的桥接能力令牌；留空读取发现文件 | 空 |
| `addToTerminal.dshFocus` | 投递成功后把 DSH 带到前台 | `false` |
| `addToTerminal.dshPathStyle` | DSH `@` 引用中的路径风格：`relative` / `absolute` | `relative` |
| `addToTerminal.pathFormat` | 终端目标的路径格式：`relative` / `absolute` / `basename` | `relative` |

## 命令与快捷键

| 命令 | 触发 |
|---|---|
| `Add to Terminal: File Reference` | 编辑器 `Ctrl+Alt+T` / 右键菜单 |
| `Add to Terminal: File Path` | 资源管理器右键菜单 |
| `Add to Terminal: Diagnostic` | 诊断灯泡菜单 |
| `Add to Terminal: 切换 DSH 投递` | 状态栏点击 / 命令面板 |
| `Add to Terminal: 刷新 DSH 状态` | 命令面板（状态栏开启时也会每 5 秒自动刷新） |
| `Add to Terminal: 打开/聚焦 DSH 桌面版` | 命令面板 |

## 安装

- Marketplace 搜索 **Add to Terminal**（`EeLynn.add-to-terminal`），或安装 VSIX。
- 同时安装 `dsh-add-to-terminal` 最新版（协议 v1；见 `packages/dsh-add-to-terminal`）。

## 架构

```text
src/
  extension.ts                 组合根：装配、注册、销毁
  commands/                    命令适配
  providers/                   CodeActionProvider
  references/                  引用模型、采集、路径判断、诊断与渲染
  delivery/                    目的地/回退策略与结果通知
  ports/                       面向业务层的接口
  adapters/
    terminal/                  TerminalSink
    dsh/                       发现、HTTP、状态、聚焦、DshSink
  views/                       状态栏
  config/                      设置读取与全局 DSH 投递开关
```

- `reference`、`delivery`、`render` 不依赖 VS Code，可独立测试。
- 只有 `extension.ts` 创建对象和注册资源，所有资源由 `ExtensionContext.subscriptions` 管理。
- 目标是否在线、是否可写、会话 cwd 都由 DSH Host 回答；扩展只保存用户意图和全局投递开关。
- 扩展不保存「当前页面」状态，因此切换 DSH 会话后无需额外的连接操作。

## 开发

```bash
pnpm install
pnpm --filter @add-to-terminal/protocol build
pnpm --filter add-to-terminal build
pnpm --filter add-to-terminal check
pnpm --filter add-to-terminal package
```

`build` 先做 TypeScript 类型检查，再用 esbuild 打包为 `out/extension.js`（CJS，`vscode` 外置）。离线套件使用 `out-test/test-api.js`，不启动 VS Code 进程。

发布由根仓库的 Changesets + GitHub Actions Release workflow 完成（npm / VS Code Marketplace 均使用 OIDC Trusted Publishing，不在本地保存 PAT）。

## 已知限制

- DSH 版本必须满足插件声明的 `engines.dsh`，不兼容版本会被 DSH 拒绝加载。
- 自动目标以 DSH Host 维护的页面焦点/可写状态为准；同时打开多个 DSH 宿主时优先桌面版。
- 页面端不可写时直接返回失败，不做延迟写入；扩展会按配置提示或回退终端。
- 远程 VS Code、容器或 SSH 场景下，`os.tmpdir()` 不一定能看到 DSH 宿主的发现目录；请显式配置 `dshUrl` 与 `dshToken`。

## License

MIT
