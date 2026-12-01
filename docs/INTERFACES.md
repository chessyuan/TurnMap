# 共享接口 v1

编译器使用 [models.ts](../src/shared/models.ts)、[ports.ts](../src/shared/ports.ts) 和 [result.ts](../src/shared/result.ts)。模块从 `src/shared` 的类型入口导入。下列表格规定调用时序、持久化和失败语义。公共签名和本文由主控同步修改。

## 数据模型

| 类型 | 产生方 → 消费方 | 约束 |
| --- | --- | --- |
| `ConversationMessage` | A → B、C | 复合身份 `conversationId + messageId`，角色为 user 或 assistant，正文为纯文本。流状态为 streaming、final 或 unknown。 |
| `ConversationMetadata` | A → B、D | 稳定会话 ID、规范会话 URL、可为空的标题。URL 去掉查询串和片段。标题未知时为 null。 |
| `ConversationSnapshot` | A → C → B | 一次 DOM 观测。含 metadata、观测时间、按旧到新排列的消息、窗口锚点与开头证据。可多次交付。 |
| `NavigationItem` | B → D | 消息复合身份、角色、纯文本预览和 `Bookmark \| null`。预览合并连续空白，最多取前 120 个 Unicode 码点。 |
| `IndexStatus` | C → D | 单次向前补全的状态流。携带会话 ID、已完成步数和最近读取或提交的索引摘要。终态详见下表。 |
| `Bookmark` | B → D | 每个消息复合键对应一条收藏。备注允许空字符串，数据库负责创建和更新时间。 |
| `TopicGroup` | 后续分组模块 ↔ B | 组 ID 在会话内唯一。成员是该会话中不重复的有序消息 ID。 |
| `PromptTemplate` | 后续模板模块 ↔ B | 模板 ID 在当前扩展 profile 内唯一。标题与正文为纯文本，包含创建和更新时间。 |

所有时间均为 Unix 毫秒。ID 为非空稳定字符串。禁止使用 DOM 数组下标、消息文本或随机数生成跨重载消息 ID。尚无稳定 ID 的流式节点留待后续观测。DOM 顺序只在本次窗口内有效。索引是本机观察到的会话消息集合，编辑分支或虚拟化都可能使已收藏的消息暂时无法定位。

## 异步、取消与错误

- 单次操作返回 `Promise<Result<T>>`。成功值为 `value`，预期错误返回 `error.code` 与供人阅读的 `message`。调用方按 code 分支，消息中不含会话正文。对无记录的可选读取，`ok(null)` 是正常值。
- `observe`、`watchIndex` 和 `backfill` 都是冷的异步迭代器，开始迭代后才启动工作。前两者首次交付当前值，之后交付变化。预期错误发出一次失败结果后关闭。AbortSignal 已中止或随后中止时，前两者发出 `ABORTED` 后关闭，补全发出 `cancelled`。消费者提前 break 时，迭代器清理 observer、端口或定时器并停止工作。
- 单次调用和 capture 接受 AbortSignal。写事务在可撤销阶段应回滚并返回 `ABORTED`。已知提交成功时返回提交结果。若传输中断导致结果未知，返回 `UNAVAILABLE`，先重读再决定是否重放。中止不会撤销已经提交的历史页。

| 错误码 | 调用方可观察的含义 |
| --- | --- |
| `INVALID_INPUT` | ID、分页参数、范围、查询或边界载荷无效。 |
| `UNSUPPORTED_PAGE` / `CONVERSATION_CHANGED` | 平台不受支持，或绑定的会话在本次操作中发生切换。后者触发主控为当前路由重新绑定。 |
| `ADAPTER_UNAVAILABLE` | 所需 DOM 结构无法识别，当前操作无法可靠完成。 |
| `NOT_FOUND` / `NOT_RENDERED` | 所需会话或消息尚未入库，或已知目标当前不在可定位 DOM 中。 |
| `ORDER_CONFLICT` / `STALE_CURSOR` | 窗口缺少可靠锚点或顺序矛盾，或分页所依据的修订已改变。分别重新获取有锚点的窗口、从第一页重查。 |
| `BUSY` / `ABORTED` | 同一内容脚本中已有同类的会话任务运行，或调用方已中止。 |
| `UNAVAILABLE` | 扩展上下文失效、端口断开且无法恢复，或请求未得到确认。 |
| `STORAGE_BLOCKED` / `QUOTA_EXCEEDED` / `STORAGE_FAILED` | 数据库升级被连接阻塞、空间不足或其他存储失败。失败事务保留原索引。 |

## DOM 适配与采集

| 方法 | 输入与成功输出 | 时序与边界 |
| --- | --- | --- |
| `ChatGPTAdapter.currentConversation` | 可选 signal → metadata 或 null | ChatGPT 首页、新建但尚无 ID 的对话返回 null。其他来源返回 UNSUPPORTED_PAGE。 |
| `ChatGPTAdapter.observe` | 会话 ID、signal → 快照结果流 | 先采集当前窗口，再合并连续 DOM 变化。只处理绑定会话的可识别消息。路由切换终止旧流。 |
| `ChatGPTAdapter.readOlder` | 会话 ID、signal → 一个 HistoryStep | 每次最多尝试加载一个更早窗口。返回 snapshot 或 stalled。单次等待新 DOM 的上限为 5 秒。只有站点明确的开头标志或可核对的首条消息证据才允许标记 historyStartReached。单独出现 scrollTop 为零或超时，均不足以确认开头。 |
| `ChatGPTAdapter.reveal` | MessageRef、可选 signal → void | 只在当前会话中按稳定 ID 寻址，滚动后确认相同目标已进入可视滚动区域才返回成功，目标未渲染时返回 NOT_RENDERED。 |
| `NavigationService.capture` | 会话 ID、signal → 长生命周期的完成结果 | C 顺序消费 observe，并等待 B 的 applySnapshot 完成。取消、换页或不可恢复的采集、写入错误会结束此调用。同页重复启动返回 BUSY。 |

首个非空窗口可用 `placement.kind = overlap` 建立顺序。后续窗口用共同消息 ID 对齐，已有消息的相对顺序须相容。不重叠的窗口须提供 `before` 或 `after` 及紧邻窗口的已知外部 anchorId。数据层无法确定插入位置时返回 ORDER_CONFLICT，整个事务保持原样。空窗口可更新元数据，窗口里未出现的消息和它的收藏继续保留。

同键消息重复观测时合并。较旧观测不得覆盖较新的正文或标题，相同时刻优先 final，再保留已提交值。未知标题保留已知值。对已确认 final 的消息，迟到的 streaming 观测不得回滚状态。同一快照重放只产生一次有效更新。开头证据只在可连接的已知窗口内单调累积。

## 数据仓库与索引订阅

| `MessageRepository` 方法 | 输入 → 成功输出 | 提交、缺失和重试 |
| --- | --- | --- |
| `applySnapshot` | 快照 → IndexSummary | 校验消息归属、唯一性和顺序。在一个事务内合并元数据、正文、顺序和开头证据。 |
| `getIndex` | 会话 ID → ConversationIndex 或 null | 返回同一修订的元数据、摘要和按旧到新排列的 NavigationItem。未知会话为 null。 |
| `watchIndex` | 会话 ID、signal → 与 getIndex 同形的结果流 | 初值也可能为 null。B 先注册变更监听再读取已提交版本，避免读与订阅之间的空档。 |
| `getMessage` | MessageRef → 完整消息或 null | 未收录的键返回 null。 |
| `readMessages` | 会话 ID、limit、可选 cursor → MessagePage | 按索引顺序读正文。未知会话返回 NOT_FOUND。 |
| `putBookmark` | MessageRef、note → Bookmark | 对已收录消息执行 upsert。首次设置创建时间，编辑保留创建时间。重复设置相同备注返回原记录，目标缺失返回 NOT_FOUND。 |
| `removeBookmark` | MessageRef → void | 显式移除收藏。重复删除或键不存在均成功。 |

持久化修订号按会话递增，从 1 开始。可观察数据的有效改动才产生新修订。B 在 IDB 事务的 complete 事件后回复并通知所有订阅该会话的标签页。并发写在事务内读取、合并和更新修订，避免相互覆盖。索引与收藏属于同一修订，UI 收到仓库确认后显示收藏状态。订阅可以合并多个更新，但必须按严格递增修订交付完整最新投影。Worker 重启后客户端用当前持久化修订补读。无法恢复时交付 UNAVAILABLE 并结束订阅。

## 搜索与定位

- `SearchService.search(query, signal?) → Result<SearchPage>`。C 在指定会话的已提交消息上分页扫描。对去首尾空白的非空查询做区分大小写的字面子串匹配，可按角色过滤。每条消息最多一个命中，按索引顺序返回。
- 每个 `SearchHit` 包含 MessageRef、角色、含首个匹配的纯文本 excerpt，以及 excerpt 内高亮区间。区间使用 UTF-16、左闭右开、升序且互不重叠，可直接用 `excerpt.slice(start, end)`。UI 将文本作为文本节点渲染。
- readMessages 和 search 的 limit 均为 1–100 的整数。返回的 nextCursor 为不透明字符串或 null，绑定操作、会话与修订，搜索游标额外绑定查询和角色。参数不匹配或游标损坏返回 INVALID_INPUT，修订过期返回 STALE_CURSOR。零命中返回空 hits 与 null 游标。未知会话返回 NOT_FOUND。响应的 messageCount 表示当时已收录的消息总数。
- 面板点击目录、收藏或命中项时调用 `NavigationService.locate(target, signal?)`。C 核对活跃会话和仓库记录，再调用 A 的 reveal。跨会话、未收录、尚未渲染分别返回 CONVERSATION_CHANGED、NOT_FOUND、NOT_RENDERED。UI 可以让用户发起补全，再用原目标重试。

## 历史补全

`NavigationService.backfill({conversationId, maxSteps}, signal)` 返回 `AsyncIterable<IndexStatus>`。maxSteps 为 1–100 的整数，同一标签页和会话同时只能运行一次。C 先读已知索引，然后按需交替执行一次 readOlder 与一次 applySnapshot。每步均检查取消和路由。

| phase | 交付条件 |
| --- | --- |
| `running` | 有效运行开始时 steps 为 0，之后在每次取得新页并提交后报告。steps 统计已完成的 readOlder 调用，index 给出最近已知摘要，尚无索引时为 null。 |
| `complete` | 仓库已确认 historyStartReached。可在 0 步完成。含义限定为本次向前补全已到达可验证的开头。 |
| `partial` | 达到 maxSteps 时 reason 为 step-limit。适配器返回 stalled 或已交付的页没有推进历史边界时为 stalled。保留已提交的进度。 |
| `cancelled` | 调用方取消，停止后续滚动和抓取。 |
| `failed` | 参数错误、会话切换、冲突、忙或存储等错误，携带结构化 error。 |

同一次运行用已观察到的更早窗口首条稳定 ID 判定翻页进展。第一次经过已缓存的旧窗口时可以继续，即使 capture 已抢先提交同一页。重复的窗口边界按 stalled 停止。达到可验证开头并成功提交时优先报告 complete，即使该步也是最后允许的一步。

每次完整消费恰好产生一个终态。参数无效、启动前取消或已有任务占用时可以直接给出终态。索引消息数来自实际仓库。未知历史总量时 UI 展示步数与已收录数。面板的 index 订阅独立于单次补全进度。

## 组合入口

四个工作分支交付下列具名导出，由主控在 M2 接线。面板始终接收已绑定会话与可取消的生命周期。

| 文件 | 预期导出 |
| --- | --- |
| `src/adapter/index.ts` | `createChatGPTAdapter(doc: Document): ChatGPTAdapter` |
| `src/data/client.ts` | `createRepositoryClient(): MessageRepository` |
| `src/data/worker.ts` | `registerRepositoryHandlers(): void`，在 Worker 顶层调用一次 |
| `src/services/index.ts` | `createSearchService(repository: MessageRepository): SearchService` 与 `createNavigationService(adapter: ChatGPTAdapter, repository: MessageRepository): NavigationService` |
| `src/ui/panel.ts` | `mountPanel: MountPanel`，参数为 root、conversationId、PanelServices、signal |

mountPanel 同步安装面板，异步数据和操作结果通过注入的端口返回。signal 中止时关闭订阅、解除事件绑定并清理该次挂载的内容。搜索或会话发生变化后丢弃旧请求的迟到结果。模块错误转为可见状态，提前中止的挂载直接结束。

`TopicGroup` 与 `PromptTemplate` 在此阶段冻结记录形状和存储键。分组和模板的交互、读写 API 在相应里程碑由主控另行评审。
