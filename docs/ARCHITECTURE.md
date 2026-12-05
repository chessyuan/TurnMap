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
    O["扩展设置页 · 导出 / MyPrompts / 数据管理"] <-->|B 的 FeatureDataService| DB
    O <-->|当前工作区的目录及所选分支| H["ChatGPT 标签页 · 同源只读历史"]
```

| 目录 | 职责与边界 |
| --- | --- |
| `src/shared/index.ts` | 领域模型、服务签名和错误的公共类型入口。 |
| `src/entrypoints/` | 主控组合根。内容脚本绑定当前会话的生命周期。Worker 在脚本顶层注册消息监听，使休眠后的首次请求也能唤醒它。 |
| `src/content/adapters/chatgpt/`、`extraction/`、`observers/`（均在 content 下） | A 识别站点可见消息 DOM、交付快照和标题，管理页面观察器及定位。 |
| `src/background/database/`、`src/shared/indexing/`、`src/shared/search/` | B 负责数据库、事务、索引投影、全文检索、收藏和主题。 |
| `src/content/ui/rail/`、`src/content/ui/preview/` | C 渲染刻度与预览，跟踪阅读位置，调用统一定位服务。 |
| `src/content/ui/toc/`、`src/content/ui/panel/`、`src/content/ui/bookmarks/` | D 在扩展 Shadow Root 内渲染目录与抽屉，通过 PanelServices 访问业务数据。 |
| `src/options/`、`src/content/ui/settings/`、`src/content/ui/export/`、`src/content/ui/prompts/` | 独立扩展页装配设置、导出、MyPrompts 和数据管理，通过 FeatureDataService 访问同一仓库。 |

## 扩展上下文

- Manifest V3 只向 `https://chatgpt.com/*` 顶层页面的隔离世界注入脚本。在整个来源加载，便于处理 SPA 从首页进入会话。会话适配以稳定的 `/c/<id>` 为入口。扩展无需额外 API 权限。
- 内容脚本中直接使用 IndexedDB 会落到宿主页面的存储语境。TurnMap 由 Worker 和选项页在扩展来源打开同一个数据库。文本留在当前浏览器 profile，搜索范围限定到指定会话。[Chrome 存储与来源](https://developer.chrome.com/docs/extensions/develop/concepts/storage-and-cookies)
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
| `promptTemplates` | `id` | MyPrompts 个人提示词，包含标题、正文、分类与更新时间。 |
| `profileSettings` | 独立记录键 | 全局偏好与清理索引的时间界线。 |

数据库名为 `turnmap`。v2 增加本地搜索索引、进度及恢复所需的记录，v3 增加独立的标题收藏。快照、收藏和主题的变更与会话修订号一起提交，索引订阅在提交后更新。抽屉从同一投影读取有序消息、标题、收藏和主题，正文按需分页。[数据层与迁移](../src/background/database/README.md)

## 构建与验证

0.2 的选项页通过 manifest 的 `options_ui` 声明。插件图标和抽屉都可以打开该页。选项页处于扩展来源，直接通过 B 的 `openDataService()` 复用同一 v4 IndexedDB。跨连接通知在事务提交后发送。Worker 通过内部端口把最新偏好提供给聊天页，两侧使用同一套主题和角色设置。站点页面不能调用选项页的数据清理接口。导出在选项页内分页读取本地仓库和 SearchService，在确认代次与修订一致后生成下载。

0.2.1 的完整问答取自当前工作区会话或用户选取的官方导出文件。账号目录按普通、归档和项目读取到分页结束；正文按所选的 `current_node` 沿父链核对到根，分页模式核对游标与节点连续性。账号请求在已登录的 ChatGPT 标签页内执行，仅允许固定同源只读路径。账号认证信息留在该请求上下文，扩展选项页只收到公开会话内容。选项页优先使用打开它的站点标签页，关闭或中止传输会终止读取。

官方导出的会话分卷在本机按 JSON 记录边界建立文件位置表，保留元数据和文件切片，选择会话后再读取消息链。文件目录、账号目录与本地索引按会话 ID 合并显示。清理索引只作用于原有 IndexedDB。选择账号会话、读取文件及下载完整问答均不写入本地索引。已保存的收藏与主题从同一会话的索引投影读取。

批量导出在设置页内逐段读取已选 ID，按单段导出使用的规则校验正文，用浏览器的压缩流生成 ZIP。目录过滤不改变选择集。同名文件由序号区分，包内 `manifest.json` 记录逐段 ID、来源、问答数及失败原因。收到账号限流时暂停后续账号读取，来自本机文件的对话仍可继续。取消或全部失败时不触发下载。

0.2.2 从扩展图标、快捷键或聊天抽屉打开独立的工具窗口。Worker 将发起操作的 ChatGPT 标签 ID 交给小窗，重新加载或切换分区仍能联系同一来源。无指定来源的扩展选项页在同一浏览器配置的窗口中探测 TurnMap 内容脚本。普通窗口和无痕窗口分别处理。原来源已关闭时，小窗会提示重新连接。

账号目录按来源报告覆盖情况。适配器在普通、归档和项目列表之间按会话 ID 去重，网络目录不完整时可补充原聊天页面和侧栏中可验证的会话链接。通过链接选取的正文先检查会话身份。离线 ZIP 读取器只展开会话 JSON 分卷及包含这些分卷的 Conversations 子包，校验分卷后一次性更新小窗内的文件目录。

0.2.6 在打开聊天时为右侧刻度读取当前分支的一批提问。首次同源 GET 带上轮数，更早一页按站点返回的游标从该会话的 `/messages` 读取。旧站点若返回完整消息树，沿当前节点的父链生成预览并在标签页内分批展示。每个会话单独保存短预览、游标和展开范围。正文的 DOM 采集与本地全文检索继续独立工作。目录只在用户选中消息时调用导航服务。[ChatGPT 网页分页实现](https://chatgpt.com/cdn/assets/startup-v2/optimized/assets/337882.38be049a4e.js)

0.2.7 会先展示已经读到的提问和回答。若上一轮的回答出现在分页开头，目录会等对应提问到达后将两者一起展示。服务器报告分支或游标改变时，重试从新分支按当前设置读取一批。虚拟列表远跳后，如果新窗口缺少已知消息作锚点，数据库会拒绝该次写入。观察器继续等待，之后的窗口与已收录消息重新重叠时便可继续写入。

同一 URL 内编辑旧提问时，DOM 观察器从公开消息 ID、编辑操作和重复渲染的消息位置识别分叉。内容脚本先把窗口交给本页刻度，再把同一份证据写入 IndexedDB。分叉前的分页响应由原请求的取消信号隔离。仍挂载的消息由本地实时采集，搜索、目录与收藏读取事务提交后的活动顺序。

实时刻度使用当前聊天页面已渲染且带稳定 ID 的消息。主采集在排队写入 IndexedDB 前将窗口交给页面目录，因此历史响应较慢、上一条回答仍在生成或数据库正在写入时，后续提问也可以参与导航。切换会话时，观察器会选中活动的聊天区域，并持续等待页面挂载。扩展 Worker 短暂断线时，索引订阅与可幂等的快照写入按退避间隔重连。

页面刷新时，内容脚本在退出前把已经观察到、仍待确认的消息窗口交给扩展 Worker。Worker 按观察顺序写入同一个仓库，保留原始时间和排序锚点。存在分支歧义的窗口要先确认当前版本，再写入索引。这样即使刷新后 ChatGPT 只挂载一小段历史，上一页已经显示的提问也可以从索引恢复。

旧索引与重开的分支发生冲突时，内容脚本可在后台检查站点的活动消息顺序。涉及多页时，它核对游标、会话归属、分支末端和最新页，再比对仍挂载的消息。只有已取得实际正文的消息会出现在本地索引。切走的消息、标题收藏、备注和主题关系继续保存在同一个数据库。较新的 DOM 窗口会取消过时的修复。

TypeScript 开启 strict、精确可选属性和索引访问检查。esbuild 将内容脚本、Worker 和选项页入口打包，并将页面 HTML、样式和 manifest 复制到 `dist/`。Vitest 检查模块契约，Playwright 在专用持久 Chromium 中加载构建产物。[Playwright 扩展测试](https://playwright.dev/docs/chrome-extensions)
