# dsh-add-to-terminal

DSH 侧桥接插件：把 VS Code 的 Add to Terminal 扩展发来的代码引用，写进 **DSH 当前选中会话的输入框草稿**（不提交，你补一句话再回车）。

DSH Desktop 与 DSH Web 共用同一个 bundle：Host 半边挂在 DSH WebServer 上，Client 半边在页面里通过 `conversation.input.left` 槽位绑定输入框。

> 要求 DSH `^0.4.0-rc.2`。扩展需使用协议 v1（0.7.0+）；全局 DSH 投递开关需要扩展 0.8.0+。当前版本以 `package.json` 和发布记录为准。

## 工作方式

```text
VS Code 扩展
  └─ /dsh-add-to-terminal/v1/info|status|context|push（桥接能力令牌）
       └─ Host 通过 SSE 推送
            └─ DSH 页面（DSH 页面认证）
                 └─ 当前会话输入框草稿
```

扩展不再列出或选择页面。Host 维护连接表，自动选择**当前可写且最近聚焦的页面**；在 DSH Desktop 中就是当前选择会话对应的页面。DSH Web 标签页也走同样的自动选择逻辑。

## 组成

一个 DSH bundle 包，Host/Client 构建产物都在 `lib/`：

| 文件 | 说明 |
|---|---|
| `src/host/` | Host：Cordis 插件、路由鉴权、页面注册表、投递服务、发现文件 |
| `src/client/` | Client：`window.__ModuleLoader__` 注册、SSE 连接监督、槽位绑定、幂等草稿写入 |
| `src/globals.d.ts` | 构建注入的插件版本声明 |
| `lib/host.js` | esbuild 打包的 ESM Host 入口 |
| `lib/client.js` | esbuild 打包的浏览器端 IIFE，供 DSH 客户端模块系统加载 |
| `test/host.cjs` | Host 离线套件（真实编译产物 + 假 WebServer） |
| `test/client.cjs` | Client 离线套件（隔离的 DOM/Fetch/EventSource stub） |

### Host 路由与鉴权

所有路由都在 `/dsh-add-to-terminal/v1` 下；DSH 0.3 要求路由显式声明 `auth`：

| 方法 | 路径 | DSH 层鉴权 | 调用方 | 说明 |
|---|---|---|---|---|
| GET | `/info` | `anonymous` | 扩展 / 页面 | 桥接身份、协议版本、插件版本，供发现探活 |
| GET | `/status` | `anonymous` + 桥接令牌 | 扩展 | 当前会话标签、页面数量 |
| GET | `/context` | `anonymous` + 桥接令牌 | 扩展 | 当前会话 cwd（`sessionQuery` 缺失时为 `null`） |
| POST | `/push` | `anonymous` + 桥接令牌 | 扩展 | 投递文本，Host 自动选目标并等待页面 ack |
| GET | `/stream` | `required` | 页面 | 页面 SSE 连接 |
| POST | `/present` | `required` | 页面 | 标签、可写性、会话 id、焦点、诊断 stage 上报 |
| POST | `/ack` | `required` | 页面 | 写入成功/失败回执 |

- 扩展接口必须携带 `x-dsh-bridge-token`，并拒绝任何带浏览器 `Origin` 的请求。
- 页面接口使用 DSH 自己的页面认证并要求同源；桌面版转发时会删除 `Origin`，与 Web 页面使用同一规则。
- 这是针对 DSH 0.3 鉴权模型的适配。旧实现假定的「Web 服务器本身没有鉴权」不再成立。

## 发现文件

每个 DSH 宿主进程写一份：`<os.tmpdir()>/dsh-add-to-terminal/instances/<instanceId>.json`。

```jsonc
{
  "schema": 3,
  "protocol": 1,
  "instanceId": "6f2d9c1e-…",
  "edition": "desktop",
  "profile": "desktop",
  "url": "http://127.0.0.1:2191",
  "port": 2191,
  "host": "127.0.0.1",
  "token": "…",
  "route": "/dsh-add-to-terminal",
  "pid": 12345,
  "startedAt": 1762000000000,
  "updatedAt": 1762000123000,
  "pluginVersion": "0.4.0"
}
```

- 写入使用 `tmp + rename` 原子替换，文件权限 0600；每 30 秒刷新 `updatedAt`；卸载时只删除自己的文件。
- 旧的单文件 `bridge.json` 不再写入或读取；schema 2 的发现记录会被扩展忽略。
- Host 启动时会清理 pid 已退出且超过 7 天未更新的实例文件。

## 投递语义

- 投递按 `nonce` 幂等：页面会记录最近的写入结果，同一 `nonce` 重复投递不会重复写入，并重新回 ack。
- 页面不维护待写入队列。composer 未挂载时返回 `no-composer`，Host 把失败交回扩展；扩展再按配置提示或回退终端。
- 页面写入只调用输入框的 `captureInsertion` / `insertText`，绝不提交消息。
- 页面绑定使用递增的 binding generation；旧 seat 的 cleanup 不会清掉新 seat 的绑定。每次 `present` 带单调递增的 revision，Host 忽略更旧的报告。
- 页面每 15 秒做一次状态校准，并在 `online`、窗口 focus/blur、系统可见性变化时重新上报；局域网/待机恢复后不需要等待 SSE 重连。
- Host 等待 ack 默认 2.5 秒；超时返回 `no-ack`，扩展将其视为**结果未知**，不自动重试到终端，避免重复。
- 页面连接与 composer 生命周期分离；连接监督器由 `apply(ctx)` 通过 `ctx.effect` 创建，由 Cordis 在插件卸载/HMR 时释放。每个 `BridgePageClient` 实例使用独立的内存 `tabId`（不写共享 `sessionStorage`），同页多个实例不会互相踢掉 SSE 连接；没有 `ctx.slots` 的非 UI 上下文不会启动桥接。Client 不再使用模块级可变全局状态。
- SSE 只在 `/v1/info` 明确返回兼容桥接后才打开，失败按 3s→60s 退避；不会对着 SPA 兜底页热重连。

## 安装

需要 **两半**都安装：

1. **VS Code 扩展**：Add to Terminal 最新版（协议 v1；0.8.0+ 包含全局 DSH 投递开关；Marketplace 或 VSIX）。
2. **本插件**：装到实际使用的 DSH profile。

| 你在用 | profile | 装法 |
|---|---|---|
| DSH Desktop | `desktop` | 桌面版 **设置 → 插件** 启用 `dsh-add-to-terminal`；或 `dsh plugin --profile desktop add dsh-add-to-terminal` |
| 浏览器 DSH Web | `web` | DSH Web **设置 → 插件**；或 `dsh plugin --profile web add dsh-add-to-terminal` |

安装/升级后重启 DSH 或刷新页面。Host 的 `engines.dsh` 是 `^0.4.0-rc.2`；不满足时 DSH 会拒绝加载并返回兼容性原因。

## 开发

```bash
pnpm install
pnpm build
pnpm --filter dsh-add-to-terminal check
```

`pnpm build` 先执行 `tsc --noEmit`，再用 esbuild 生成 `lib/host.js` 与 `lib/client.js`，并把 `__PLUGIN_VERSION__` 注入构建。Host 以 ESM 运行，Client 是浏览器 bundle；协议包在构建期内联，不需要作为 profile 依赖发布。

离线测试使用临时发现目录和一次性 `node:http` 服务器，不访问真实 DSH profile。

发布由根仓库的 Changesets + GitHub Actions Release workflow 完成；npm 发布使用 OIDC Trusted Publishing，详见根目录的 `.changeset/README.md`。

本地调试可在 profile 的 `cordis.patch.yml` 中使用绝对路径行：

```yaml
- insert:
    - id: dsh-add-to-terminal
      name: '/abs/path/to/dsh-add-to-terminal/lib/host.js'
      inject: ['webServer']
```

> 绝对路径行不要带 `?v=1`。不要用手写 `link:` 依赖启用插件：DSH 会对显式启用但激活失败的插件拒绝整个启动。

## 已知限制

- 页面端连接依赖 DSH 页面认证。DSH Desktop 使用 `dsh-app://app` 转发时会附上宿主 Cookie 并删除 `Origin`，页面端不需要知道端口或令牌。
- 自动目标以页面最近聚焦时间排序；如果一个宿主内同时有多个可写页面，最近聚焦的页面会收到投递。
- 修改 Client 产物后需要重启 DSH 或刷新页面；Host 产物可随插件重载生效。
- 同一时间仅保证扩展与插件协议 v1 匹配；旧版 `bridge.json` 和旧协议路由不再兼容。
- 远程 DSH 或容器场景需要扩展显式配置可达的 `dshUrl` 与 `dshToken`。

## License

MIT
