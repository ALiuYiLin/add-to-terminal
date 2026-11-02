# dsh-add-to-terminal

DSH 侧桥接插件：把 VS Code 的 [Add to Terminal](https://github.com/ALiuYiLin/add-to-terminal) 扩展发来的代码引用，写进 **DSH 页面当前的输入框草稿**（不提交，你补一句话再回车）。

"DSH 页面"既可以是浏览器里的 **DSH Web** 标签页，也可以是 **DSH 桌面版**（Electron）的窗口：桌面版的页面跑在内置的 `dsh-app://app` 源上，页面请求由 Electron 主进程转发给宿主，所以页面半的传输与写草稿逻辑完全不用改。

```
VS Code 选中代码 ─Ctrl+Alt+T─▶ 本插件（DSH 宿主） ─SSE─▶ DSH 页面 ─▶ 输入框草稿
                                                            ├─ Web：浏览器标签页
                                                            └─ 桌面版：dsh-app://app 窗口（经 Electron 转发）
```

## 安装（用户）

需要**两半**都装上：

**① VS Code 扩展**：在 VS Code 市场搜索 **Add to Terminal**（需 0.6.0 或更高），或安装 VSIX。

**② 本插件（DSH 侧）**：装到**你实际在用的那个 DSH profile**：

| 你在用 | profile | 装法 |
|---|---|---|
| DSH 桌面版 | `desktop` | 桌面版 **设置 → 插件** 里启用 `dsh-add-to-terminal`；或 `dsh plugin --profile desktop add dsh-add-to-terminal` |
| 浏览器 DSH Web | `web` | DSH Web 的 **设置 → 插件**；或 `dsh plugin --profile web add dsh-add-to-terminal` |

两个都用就两个 profile 各装一次——扩展会同时发现两个 DSH 实例，在面板里用「桌面 / 网页」区分，互不串台。

插件启用后会把**每个 DSH 宿主实例**的地址与令牌写进 `<系统临时目录>/dsh-add-to-terminal/instances/<instanceId>.json`（并保留一份旧的 `bridge.json` 给老扩展），VS Code 扩展自动发现，零配置（端口随机也没关系）。插件被禁用/卸载时属于它的文件会被删除。

装好后：VS Code 的**资源管理器侧边栏**会出现 **「DSH 页面」** 区块，列出当前打开着 DSH 的页面。点一行即连接（设为目标 + 立刻投递当前选区 + 按设置把 DSH 带到前台），之后 `Ctrl+Alt+T` 一直投给它。状态栏显示当前目标；页面收到内容时它的标签标题（桌面版为窗口标题）会闪 `●`。

> 没开 DSH 时不会报错：扩展会安静地走"只发到终端"（这是设计，不是故障）。

## 为什么需要 DSH 侧插件

输入框草稿在**页面**里（页面本地存储），宿主进程写不了 —— 所以必须有一个页面侧插件，而"页面怎么知道该写什么"需要一个会合点。本插件就是会合点 + 页面侧写入者。桌面版也一样：窗口是同一个 web 前端，只是跑在 `dsh-app://app` 下并由 Electron 转发请求。

## 组成

TypeScript 源码在 `src/`，编译产物在 `lib/`：

| 文件 | 说明 |
|---|---|
| `src/host.ts` | 宿主半：在 Web 服务器上挂 `/dsh-add-to-terminal/*` 路由，维护发现文件（每实例一份 + legacy） |
| `src/client.ts` | 页面半：每个 DSH 页面（浏览器标签页 / 桌面版窗口）连一条 SSE，收到引用后用 `conversation.input.left` 槽位的 `inputActions` 写入草稿，并上报 `edition` |
| `src/ambient.d.ts` | 两半共用类型（页面半必须是 classic script，不能 import 类型） |
| `test/host.cjs` | 宿主半套件：一次性 `node:http` 服务器跑真实编译产物（不用装进任何 profile） |
| `test/client.cjs` | 页面半套件：stub DOM 里跑真实 `lib/client.js`（含 `dsh-app:` → 桌面版） |

## 接口

| 方法 | 路径 | 调用方 | 说明 |
|---|---|---|---|
| GET | `/dsh-add-to-terminal/ping` | 页面 / VS Code | "这个地址后面真的有桥接吗"，同时返回身份：`instanceId`、`edition`（`desktop`/`web`）、`profile`、`pluginVersion`。页面开流前先问，避免对着 SPA 兜底页疯狂重连；扩展用它给发现的宿主打标签 |
| GET | `/dsh-add-to-terminal/targets` | VS Code（需 token） | 列出已连接的 DSH 页面（含 `edition`/`client`/`stage`/`note` 诊断字段），并回带 `bridge` 身份 |
| GET | `/dsh-add-to-terminal/context?tabId=` | VS Code（需 token） | 该页面对应会话的 `cwd`（用于路径判定；会话服务缺失时返回 `null`） |
| POST | `/dsh-add-to-terminal/push` | VS Code（需 token） | `{ instanceId?, tabId, text, nonce }` → 投递到指定标签页；`instanceId` 与本实例不符时回 `wrong-instance` |
| GET | `/dsh-add-to-terminal/stream?tabId=` | 页面 | 标签页的 SSE 连接（桌面版经 `dsh-app://app` 转发） |
| POST | `/dsh-add-to-terminal/present` | 页面 | 上报标签、可写性、会话 id、`edition`、阶段、聚焦状态 |
| POST | `/dsh-add-to-terminal/ack` | 页面 | 写入成功/失败确认 |

### 发现文件

每个宿主进程一份，目录里还可能同时存在旧版留下的单文件：

```jsonc
// <os.tmpdir()>/dsh-add-to-terminal/instances/<instanceId>.json
{
  "schema": 2,
  "instanceId": "6f2d9c1e-…",
  "edition": "desktop",          // desktop | web | cli | unknown
  "profile": "desktop",          // 可选：cwd 在 <DSH_HOME>/profiles/<name> 时自动带上
  "url": "http://127.0.0.1:53625",
  "port": 53625,
  "token": "…",
  "route": "/dsh-add-to-terminal",
  "pid": 12345,
  "startedAt": 1762000000000,
  "updatedAt": 1762000123000,
  "pluginVersion": "0.3.0"
}
// <os.tmpdir()>/dsh-add-to-terminal/bridge.json   ← 旧扩展用的单文件（不会抢占别人的）
```

写入是 `tmp + rename` 原子替换，每 30 秒自愈刷新 `updatedAt`；dispose 只删属于自己的文件。桌面版与 `dsh web` 同时跑时，扩展会探测到两个宿主，页面按各自实例路由。

## 面板上的标签

`present` 上报的 `label` 是 **`工作区 · 标题`**（会话 `cwd` 末段 + 会话标题），例如 `dsh-info · 选中代码发送到dsh web输入框设计`。不含浏览器名/版本，也不含 tabId：

- 「哪个浏览器打开的这个页面」跟会话内容无关，占地方还容易跟另一个标签页混淆；
- 真正的区分信息是"哪个工作区、哪个会话"；
- 还没有会话（Hero / 空页面）时退到页面标题；连页面标题都没有时用 `DSH 页面`；
- 扩展侧用短 tabId（`#4eb1`）在面板里区分同一会话的多个标签页。

## 信任模型

- 扩展侧接口：要求 `x-dsh-bridge-token`，并且**拒绝任何带 `Origin` 的请求**（浏览器无法在无预检的情况下伪造）；
- 页面侧接口：只接受同源请求。DSH 桌面版转发页面请求时会**删掉 `Origin`**、附上宿主的 cookie，所以"无 Origin 即同源"这条规则对两个形态都成立；
- 只写草稿，不提交；本插件没有任何"代替用户发送"的能力。
- 桌面版窗口的"带到前台"由扩展调用系统协议 `dsh://open` 完成，**不带任何 payload**；插件本身不接触 Electron IPC。

## 页面安全约束（踩过坑后写死的规则）

这个插件跑在 DSH 页面里，**绝不允许**因为自己出错而影响页面：

1. `window.__ModuleLoader__` 的注册带 try/catch：重复或过期的 bundle 重放不会把异常抛进启动审计；
2. `apply()` 永不抛异常；
3. **只有 `/ping` 明确答出桥接标记后才开 SSE**。否则后端没有桥接时请求会落到 SPA 兜底处理器、拿到 `text/html`，`EventSource` 因 MIME 错误每 3 秒重连一次，抢掉同源 HTTP/1.1 的连接配额 —— 这会让整个 Web 界面卡在加载；
4. 所有重连都走"探测 + 指数退避"（3s 起，上限 60s），不使用浏览器自带的热重连；
5. 未绑定输入框时收到的内容进有界队列（最多 5 条），挂载后冲刷；写入失败会 ack `insert-failed`，不静默丢弃。

## 开发

```bash
npm install
npm run build     # src/ -> lib/
npm run check     # 宿主半 32 项 + 页面半 31 项，全部离线
```

宿主半的 `edition` 默认按进程入口判定：入口是 `dsh-desktop-host/lib/index.js`（或宿主进程带 IPC）⇒ `desktop`，否则 `web`。测试或特殊部署可用配置覆盖：

```yaml
- insert:
    - id: dsh-add-to-terminal
      name: 'dsh-add-to-terminal'
      inject: ['webServer']
      config:
        edition: web          # 或 desktop / cli；也可用 DSH_ADD_TO_TERMINAL_EDITION 环境变量
```

本地调试（不经过 pnpm、改一行 4 秒生效、失败只 warning）：在 profile 的 `cordis.patch.yml` 里加一行**文件路径行**

```yaml
- insert:
    - id: dsh-add-to-terminal
      name: '/abs/path/to/dsh-add-to-terminal/lib/host.js'
      inject: ['webServer']
```

> 绝对路径行**不要**带 `?v=1`：`?` 会被编码成 `%3F` 当成文件名 → `failed to import`。
>
> 反过来，**不要**用手写 `package.json` 依赖（`link:`）的方式启用：`dsh plugin` 是 pnpm 的转发，手写依赖容易与 `pnpm-lock.yaml` 不一致，而 DSH 启动时对"显式启用目标"的失败会拒绝整个启动 —— 表现就是页面 shell 出来了但模型选择/会话列表永远加载。

## 发布

```bash
npm publish --access public     # prepublishOnly 会自动跑 build
```

同时记得发布 VS Code 扩展侧（`vsce publish`）。

## 已知限制

- 页面半是从包里提供的，**改了它需要重启 DSH 或刷新页面**才会生效（实测 HMR 换不掉旧产物）；桌面版同理，重启应用最稳；
- 桥接恢复后，扩展侧若停在"断开"状态，需要在面板里点一次页面或用状态栏重连；
- 排障先看 `/targets` 的 `edition`/`client` 与 `stage`：`edition` 是页面自报的形态，`client` 是页面正在跑的构建，`stage` 是 `loaded → applied → slot-registered → seated` 走到哪一步；
- `dsh://open` 在桌面版**没运行时会把它启动起来**；扩展只在用户开启 `addToTerminal.dshFocus` 或点击"打开 DSH 桌面版"时才调用。

## License

MIT
