# 总体架构

TurnMap 把平台 DOM、持久数据、应用服务和界面分给四个所有者。主控维护类型契约和两个扩展入口。已运行的基础链路为 `manifest → content.js → runtime.sendMessage → background.js → IndexedDB → Shadow Root`。只有数据库真实打开后，内容脚本才挂载宿主。当前宿主为空，业务工作从路线图的 M1 开始。

## 模块与数据流

```mermaid
flowchart LR
    A["A · ChatGPT DOM 适配器"] -->|消息快照| C["C · 导航与搜索"]
    C -->|reveal / readOlder| A
    D["D · Shadow DOM 面板"] -->|定位、补全、搜索| C
    C <-->|快照写入、分页读取| B["B · 仓库客户端"]
    D <-->|索引订阅、收藏| B
    B <-->|Chrome runtime 消息与端口| W["B · Worker 仓库"]
    W <-->|事务| DB[("扩展 IndexedDB")]
```

| 目录 | 职责与边界 |
| --- | --- |
| `src/shared/` | 领域模型、服务签名和错误的唯一来源。类型入口为 `index.ts`。 |
| `src/entrypoints/` | 主控组合根。内容脚本绑定当前会话的生命周期。Worker 在脚本顶层注册消息监听，使休眠后的首次请求也能唤醒它。 |
| `src/adapter/` | 唯一读取站点消息 DOM、滚动对话和验证目标节点的模块。只输出可序列化快照。 |
| `src/data/` | 负责 Worker 数据库、事务、客户端与消息协议两端、索引投影及跨标签页通知。 |
| `src/services/` | 在内容脚本侧组合注入的适配器和仓库，执行采集、定位、历史补全与分页搜索。 |
| `src/ui/` | 只在扩展 Shadow Root 内渲染。通过 `PanelServices` 读取索引、显示状态、响应用户操作。 |

## 扩展上下文

- Manifest V3 只向 `https://chatgpt.com/*` 顶层页面的隔离世界注入脚本。在整个来源加载，便于处理 SPA 从首页进入会话。会话适配以稳定的 `/c/<id>` 为入口。扩展无需额外 API 权限。
- 内容脚本中直接使用 IndexedDB 会落到宿主页面的存储语境。TurnMap 把数据库放在扩展 Service Worker，消息只在本扩展内部流动。文本留在当前浏览器 profile，搜索范围限定到指定会话。[Chrome 存储与来源](https://developer.chrome.com/docs/extensions/develop/concepts/storage-and-cookies)
- 一次性读写使用 `runtime.sendMessage`，索引订阅使用 `runtime.connect`。跨边界只传 JSON 可表示的数据。B 在边界校验来源和载荷，将逻辑上的 `Result<void>` 成功值编码为 `null`，在客户端还原。DOM 节点、AbortSignal、异步迭代器及 IDB 句柄均留在各自上下文。[Chrome 消息协议](https://developer.chrome.com/docs/extensions/develop/concepts/messaging)
- 主控在会话切换时先中止旧会话的控制器和订阅，再为新会话创建 capture、面板和监听。用户取消历史补全只终止该次运行。Worker 可在请求间重启，跨请求的一致性依赖已提交数据。

## IndexedDB v1

| Object store | 主键 | 内容与用途 |
| --- | --- | --- |
| `conversations` | `conversationId` | 元数据、已知消息的有序 ID、递增修订号及已到达开头的证据。 |
| `messages` | `[conversationId, messageId]` | 消息正文、角色、流状态及最近有效观测时间。 |
| `bookmarks` | `[conversationId, messageId]` | 每条消息最多一条收藏，含备注和时间。 |
| `topicGroups` | `[conversationId, id]` | 会话内的主题组，供后续里程碑使用。 |
| `promptTemplates` | `id` | 当前扩展 profile 的提示词模板，供后续里程碑使用。 |

数据库名为 `turnmap`。基础版创建上述五个空 store。B 负责以后向前迁移及保留旧数据。快照合并或收藏更新涉及的记录和会话修订号在同一事务提交。订阅通知在提交后发送。第一个版本使用会话内有序 ID 生成索引，正文按需分页，避免让 UI 通过整段会话文本来构建目录。

## 构建与验证

TypeScript 开启 strict、精确可选属性和索引访问检查。esbuild 将两个入口分别打为本地自包含的经典脚本，并把根 manifest 原样复制到 `dist/`。Vitest 检查基础约束，Playwright 在专用持久 Chromium 中加载构建产物。源码入口、数据结构及权限范围的变更由主控整合。[Playwright 扩展测试](https://playwright.dev/docs/chrome-extensions)
