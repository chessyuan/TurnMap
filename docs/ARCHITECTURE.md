# 总体架构

内容脚本在扩展 Worker 成功打开 IndexedDB 后，将刻度和导航抽屉挂载到同一个 Shadow Root。进入会话会启动 DOM 采集，切换会话会取消上一次的采集、定位和订阅。主控在两个扩展入口接入 A、B、C、D 的公开实现。

## 模块与数据流

```mermaid
flowchart LR
    A["A · ChatGPT DOM 适配器"] -->|消息快照| N["导航与采集协调"]
    N -->|reveal / readOlder| A
    C["C · 刻度与预览"] <-->|定位与阅读位置| N
    D["D · Shadow DOM 抽屉"] <-->|定位与阅读位置| N
    N <-->|快照写入、按 ID 读取| B["内容脚本数据客户端"]
    C <-->|索引订阅| B
    D <-->|索引、搜索、收藏、主题| B
    B <-->|Chrome runtime 消息与端口| W["B · Worker 仓库"]
    W <-->|事务| DB[("扩展 IndexedDB")]
```

| 目录 | 职责与边界 |
| --- | --- |
| `src/shared/index.ts` | 领域模型、服务签名和错误的公共类型入口。 |
| `src/entrypoints/` | 主控组合根。内容脚本绑定当前会话的生命周期。Worker 在脚本顶层注册消息监听，使休眠后的首次请求也能唤醒它。 |
| `src/content/adapters/chatgpt/`、`extraction/`、`observers/`（均在 content 下） | A 识别站点可见消息 DOM、交付快照和标题，管理页面观察器及定位。 |
| `src/background/database/`、`src/shared/indexing/`、`src/shared/search/` | B 负责数据库、事务、索引投影、全文检索、收藏和主题。 |
| `src/content/ui/rail/`、`src/content/ui/preview/` | C 渲染刻度与预览，跟踪阅读位置，调用统一定位服务。 |
| `src/content/ui/toc/`、`src/content/ui/panel/`、`src/content/ui/bookmarks/` | D 在扩展 Shadow Root 内渲染目录与抽屉，通过 PanelServices 访问业务数据。 |

## 扩展上下文

- Manifest V3 只向 `https://chatgpt.com/*` 顶层页面的隔离世界注入脚本。在整个来源加载，便于处理 SPA 从首页进入会话。会话适配以稳定的 `/c/<id>` 为入口。扩展无需额外 API 权限。
- 内容脚本中直接使用 IndexedDB 会落到宿主页面的存储语境。TurnMap 把数据库放在扩展 Service Worker，消息只在本扩展内部流动。文本留在当前浏览器 profile，搜索范围限定到指定会话。[Chrome 存储与来源](https://developer.chrome.com/docs/extensions/develop/concepts/storage-and-cookies)
- 一次性读写使用 `runtime.sendMessage`，索引订阅使用 `runtime.connect`。Worker 检查内部消息的发送方、来源和请求格式，转调 B 的数据服务。客户端按请求 ID 转发取消，将传输用的 `null` 还原为无返回值的成功结果。索引端口重连后从数据库读取当前修订。[Chrome 消息协议](https://developer.chrome.com/docs/extensions/develop/concepts/messaging)
- 主控在会话切换时先中止旧会话的控制器和订阅，再为新会话创建 capture、面板和监听。用户取消历史补全只终止该次运行。Worker 可在请求间重启，跨请求的一致性依赖已提交数据。

## 扩展 IndexedDB

| Object store | 主键 | 内容与用途 |
| --- | --- | --- |
| `conversations` | `conversationId` | 元数据、已知消息的有序 ID、递增修订号及已到达开头的证据。 |
| `messages` | `[conversationId, messageId]` | 消息正文、角色、流状态及最近有效观测时间。 |
| `bookmarks` | `[conversationId, messageId]` | 每条消息最多一条收藏，含备注和时间。 |
| `headingBookmarks` | `[conversationId, messageId, headingId]` | 同一回答可以分别收藏多个标题。标题与消息收藏均支持备注和标签。 |
| `topicGroups` | `[conversationId, id]` | 会话内的主题组，M1 用于主题抽屉。 |
| `promptTemplates` | `id` | 当前扩展 profile 的提示词模板，供后续里程碑使用。 |

数据库名为 `turnmap`。v2 增加本地搜索索引、进度及恢复所需的记录，v3 增加独立的标题收藏。快照、收藏和主题的变更与会话修订号一起提交，索引订阅在提交后更新。抽屉从同一投影读取有序消息、标题、收藏和主题，正文按需分页。[数据层与迁移](../src/background/database/README.md)

## 构建与验证

TypeScript 开启 strict、精确可选属性和索引访问检查。esbuild 将两个入口分别打为本地自包含的经典脚本，并把根 manifest 原样复制到 `dist/`。Vitest 检查基础约束，Playwright 在专用持久 Chromium 中加载构建产物。源码入口、数据结构及权限范围的变更由主控整合。[Playwright 扩展测试](https://playwright.dev/docs/chrome-extensions)
