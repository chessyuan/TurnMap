# 共享接口 v1.1

## 完整对话与账号目录

`FeatureDataService.history` 由选项页注入。其 `list(signal)` 枚举可访问的普通与归档对话，成功值代表已读完分页。`read(id, signal)` 返回所选分支从根到当前节点的公开用户及助手消息、来源和未能转为正文的附件数量。分页停滞、登录失效或分支缺失返回失败。已收录的本地索引仍可单独选择导出，完整导出需从账号历史或用户提供的官方导出 JSON 确认分支。`searchButtonVisible` 控制浮动搜索按钮，缺省值为 true，独立于轨道和键盘快捷键。

## 设置与工具增补

从 0.2.2 起，选项页可调用可选的 `ConversationHistorySource.listCatalog(signal)`。其成功结果 `HistoryCatalog` 包含同一次读取中已识别的 `conversations` 及 `warnings`。各类账号目录均已读到终点时，提示数组为空。只读到部分页面、项目不可访问或通过打开的聊天页面补充可见会话时，列出覆盖范围。部分结果仍可选择和导出，每段正文继续单独验证。旧 `list()` 的完整目录成功语义和中止行为保持兼容。

扩展选项页通过 `FeatureDataService` 访问现有扩展来源的 TurnMap IndexedDB。设置按字段在事务内合并，`watchSettings` 交付初值和已提交变更。清空索引以会话 ID 限定范围，传入 null 表示全部会话。收藏、主题归属、模板与偏好独立保留。清空收藏只影响收藏记录。MyPrompts 使用既有 profile 模板库，编辑和删除必须提供上次读取的 updatedAt。旧模板默认未分类。导出分页复用仓库和 SearchService，每批绑定同一代次与修订，报告历史起点证据、索引覆盖和无法解析的目标。[增补类型](../src/shared/features.ts)

编译器使用 [models.ts](../src/shared/models.ts)、[ports.ts](../src/shared/ports.ts) 和 [result.ts](../src/shared/result.ts)。模块从 `src/shared` 的类型入口导入。下列表格规定调用时序、持久化和失败语义。公共签名和本文由主控同步修改。

## 同一会话内的分支切换

主采集可以给 `ChatGPTAdapter.observe(id, signal, onObserved?)` 传入同步回调。同一观察器在获得新的真实 DOM 窗口时先通知本页目录，再按原顺序向异步消费者交付快照。回调不代表仓库已提交。索引、搜索和收藏仍以事务结果为准。未传回调的历史读取与分支核对沿用原行为，取消后停止交付。

从 0.2.8 起，`ConversationSnapshot.branchSwitch` 可选。它记录同一分叉位置上，原来显示的 `previousMessageId` 与当前显示的 `nextMessageId`。两者属于同一会话、ID 不同，新 ID 必须出现在本次窗口里。有直接前驱证据时带上 `predecessorId`，已确认替换首条时传 null。普通滚动、节点临时卸载、回答流式更新仍按原窗口规则处理。

适配器交付分支证据时，内容脚本同步通知本页目录，再交由仓库事务更新活动顺序。目录淘汰旧分支上正在读取的分页。仓库按活动分支交付目录、搜索、消息分页与索引覆盖，保留切走分支的消息和批注，以便切回恢复。快照重放须幂等，切换前未完成的旧观测不能重新激活旧后缀。

若点击站点版本控件后整个虚拟窗口被替换，旧目标消失且没有可确认的兄弟 ID，适配器只交付 `branchCheck.previousMessageId`。这个提示要求组合层重新核对账号分支。只有完整路径已排除旧目标，且仍挂载的消息与该路径一致，才能据此改变目录和持久索引。

修复旧索引时，若缓存已混入两个版本，组合层可附 `branchSwitch.verifiedPath`。这必须是完整的站点当前分支公开消息 ID 顺序，并已与本次仍挂载的消息核对。此时 `previousMessageId` 指旧索引中已证实脱离活动链的消息，`nextMessageId` 可以是新分支后缀中实际挂载的消息，适用于分叉处已滚出视野的情况。仓库仅投影其中有真实消息正文的条目，并保留其他分支的数据。单个虚拟窗口或未翻完的账号分页不能作为完整顺序。

## 数据模型

| 类型 | 产生方 → 消费方 | 约束 |
| --- | --- | --- |
| `ConversationMessage` | A → B、C | 复合身份 `conversationId + messageId`，角色为 user 或 assistant，正文为纯文本。流状态为 streaming、final 或 unknown。 |
| `ConversationMetadata` | A → B、D | 稳定会话 ID、规范会话 URL、可为空的标题。URL 去掉查询串和片段。标题未知时为 null。 |
| `ConversationSnapshot` | A → C → B | 一次 DOM 观测。含 metadata、观测时间、按旧到新排列的消息、窗口锚点与开头证据。可多次交付。 |
| `NavigationItem` | B → D | 消息复合身份、角色、纯文本预览和 `Bookmark \| null`。预览合并连续空白，最多取前 120 个 Unicode 码点。 |
| `IndexStatus` | C → D | 单次向前补全的状态流。携带会话 ID、已完成步数和最近读取或提交的索引摘要。终态详见下表。 |
| `Bookmark` | B → D | 每个消息或标题目标各自对应一条收藏。备注允许空字符串，数据库负责创建和更新时间。 |
| `TopicGroup` | B → D | 组 ID 在会话内唯一。成员是该会话中不重复的有序消息 ID，组顺序见 index.topics。 |
| `PromptTemplate` | 后续模板模块 ↔ B | 模板 ID 在当前扩展 profile 内唯一。标题与正文为纯文本，包含创建和更新时间。 |

所有时间均为 Unix 毫秒。ID 为非空稳定字符串。禁止使用 DOM 数组下标、消息文本或随机数生成跨重载消息 ID。尚无稳定 ID 的流式节点留待后续观测。DOM 顺序只在本次窗口内有效。索引是本机观察到的会话消息集合，编辑分支或虚拟化都可能使已收藏的消息暂时无法定位。

## 异步、取消与错误

- 单次操作返回 `Promise<Result<T>>`。成功值为 `value`，预期错误返回 `error.code` 与供人阅读的 `message`。调用方按 code 分支，消息中不含会话正文。对无记录的可选读取，`ok(null)` 是正常值。
- `observe`、`watchIndex` 和 `backfill` 都是冷的异步迭代器，开始迭代后才启动工作。前两者首次交付当前值，之后交付变化。预期错误发出一次失败结果后关闭。AbortSignal 已中止或随后中止时，前两者发出 `ABORTED` 后关闭，补全发出 `cancelled`。消费者提前 break 时，迭代器清理 observer、端口或定时器并停止工作。
- 单次调用和 capture 接受 AbortSignal。写事务在可撤销阶段回滚并返回 `ABORTED`，已确认提交时返回提交结果。快照回执丢失时，客户端可在重连后交付同一份快照及原观测时间，仓库在事务中重读消息顺序、时间戳和分支证据，再决定是否写入。收藏、主题等操作的回执丢失时返回 `UNAVAILABLE`，调用方先重读再决定是否重放。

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
| `ChatGPTAdapter.reveal` | MessageRef、可选 signal → void | 在当前会话按稳定 ID 寻址。支持消息直达的页面使用 ChatGPT 自身的消息路由。旧布局可按已观察的占位或索引顺序寻找目标。只有重新核实原消息或标题进入可视滚动区域才返回成功。 |
| `NavigationService.capture` | 会话 ID、signal → 长生命周期的完成结果 | 导航服务顺序消费 observe，并等待 B 的 applySnapshot 完成。取消、换页或不可恢复的采集、写入错误会结束此调用。同页重复启动返回 BUSY。 |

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

右侧刻度可使用会话内的 `TurnDirectory`。它从当前会话分支读取有序消息 ID 和最多 120 个 Unicode 码点的预览，首次和每次主动加载按用户提问数计量。`directoryBatchSize` 是 1–100 的整数，旧设置补入默认值 15。目录经验证的消息可交给同一定位服务，标题仍按原索引验证。会话切换会取消读取和订阅，读取失败保留已到达的窗口。

`TurnMapSettings.silentDirectoryRefresh` 是布尔开关，旧设置默认补入 true。打开时，显示轨道的前台会话可静默核对最近一页。后台核对不改变阅读位置，不触发向前补全，不用未验证的顺序写入本地索引。关闭此开关仍保留实时 DOM 采集、用户主动加载和分支切换验证。

- `SearchService.search(query, signal?) → Result<SearchPage>`。B 在指定会话的已索引记录上查询。v1 默认对去首尾空白的非空查询做区分大小写的字面子串匹配，可按角色过滤。每条消息最多一个命中，按索引顺序返回。
- 每个 `SearchHit` 包含 MessageRef、角色、含首个匹配的纯文本 excerpt，以及 excerpt 内高亮区间。区间使用 UTF-16、左闭右开、升序且互不重叠，可直接用 `excerpt.slice(start, end)`。UI 将文本作为文本节点渲染。
- readMessages 和 search 的 limit 均为 1–100 的整数。返回的 nextCursor 为不透明字符串或 null，绑定操作、会话与修订，搜索游标额外绑定查询和角色。参数不匹配或游标损坏返回 INVALID_INPUT，修订过期返回 STALE_CURSOR。零命中返回空 hits 与 null 游标。未知会话返回 NOT_FOUND。响应的 messageCount 表示当时已收录的消息总数。
- 刻度、目录、收藏和搜索共用 `NavigationService.locate(target, signal?)`。导航服务核对活跃会话和当前目录或已提交索引中的目标，新请求取消前一次定位。标题需要索引中的同一消息和标题 ID。已知目标可直接使用本页收到的顺序，切换会话时清空。缺少本地证据才向后台确认，消息确认和顺序读取各自等待最多约 2 秒，超时返回 UNAVAILABLE。
- 当前 ChatGPT 页面按消息 ID 加载对应轮次。原生定位停滞时可使用已渲染消息、占位或有序索引寻找目标，两个阶段共用 15 秒时限。原生定位及其恢复都要核实目标开头可见。用户滚动、切换目标或换页时停止。跨会话、未收录、最终未能显示原目标分别返回 CONVERSATION_CHANGED、NOT_FOUND、NOT_RENDERED。
- 可选的 `navigation.messageLink(target)` 返回当前会话中该条消息的网页直达链接，无法生成时返回 null。对于标题目标，直达链接打开包含它的消息，`locate` 另行验证具体标题。

## 历史补全

`NavigationService.backfill({conversationId, maxSteps}, signal)` 返回 `AsyncIterable<IndexStatus>`。maxSteps 为 1–100 的整数，同一标签页和会话同时只能运行一次。导航服务先读已知索引，然后按需交替执行一次 readOlder 与一次 applySnapshot。每步均检查取消和路由。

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

主控在 M2 接线时使用下列契约。M0 预留的仓库、导航和适配器组合入口可转接到[各模块实际开发目录](FILE_OWNERSHIP.md)。面板始终接收已绑定会话与可取消的生命周期。

| 文件 | 预期导出 |
| --- | --- |
| `src/adapter/index.ts` | `createChatGPTAdapter(doc: Document): ChatGPTAdapter` |
| `src/data/client.ts` | `createRepositoryClient(): MessageRepository` |
| `src/data/worker.ts` | `registerRepositoryHandlers(): void`，在 Worker 顶层调用一次 |
| `src/services/index.ts` | `createSearchService(repository: MessageRepository): SearchService` 与 `createNavigationService(adapter: ChatGPTAdapter, repository: MessageRepository): NavigationService` |
| `src/content/ui/panel/index.ts` | `mountPanel: MountPanel`，参数为 root、conversationId、PanelServices、signal |

mountPanel 同步安装面板，异步数据和操作结果通过注入的端口返回。signal 中止时关闭订阅、解除事件绑定并清理该次挂载的内容。搜索或会话发生变化后丢弃旧请求的迟到结果。模块错误转为可见状态，提前中止的挂载直接结束。

## 目录、阅读位置、收藏与主题

本轮分工由 A 提供可见消息和标题，B 提供索引、SearchService、收藏与主题数据，C 和 D 消费相同的阅读位置。D 的挂载入口位于 `src/content/ui/panel/index.ts`，具名导出 `mountPanel: MountPanel`。下列字段和新增方法均为可选，旧调用方可以继续使用 v1 的消息级操作。

| 用途 | 共享数据或调用 | 交付语义 |
| --- | --- | --- |
| 目录与标题定位 | `ConversationMessage.headings`、`NavigationItem.headings`、`MessageRef.headingId` | A 按可见 Markdown 标题的文档顺序交付 `MessageHeading { id, level, text }`，B 将其投影给 UI。同名标题必须有不同的键，键稳定于该条消息内的重绘。缺省表示尚无标题信息，空数组表示已观察且无标题。缺省字段不能擦掉已有证据。 |
| 当前阅读节点 | `navigation.watchReading(conversationId, signal)` | 冷流，交付初值及后续实际阅读位置的 `Result<MessageRef \| null>`。null 表示当前无可识别节点。可合并重复位置，换页、取消及关闭行为与 observe 一致。C、D 均从同一生产者取值。 |
| 精确跳转 | `navigation.locate({ conversationId, messageId, headingId }, signal)` | A 的 reveal 与上层 locate 只有实际验证标题才可声明 `supportsHeadingTargets: true`。UI 只向声明该能力的提供者发送标题目标。原消息或标题经过定位仍未显示时返回 NOT_RENDERED，阅读位置由独立观测更新。 |
| 搜索序号 | `SearchHit.ordinal` | B 可返回 SearchPage.revision 下从 1 开始的消息序号。缺省时，D 可用同一会话、同一修订 index.items 中的位置计算。摘要、高亮区间及结果顺序直接取自 SearchService。 |
| 收藏视图 | `ConversationIndex.bookmarks`、`Bookmark.tags` | bookmarks 是该修订的完整收藏投影，含整条消息及每个独立标题的目标。旧 index 缺少该字段时只读取 items 中的 bookmark。NavigationItem.bookmark 专指整条消息。旧 Bookmark 缺少 tags 时按空数组读取。 |
| 写收藏 | `repository.putBookmarkDetails(target, update, signal?)` | B 对目标原子 upsert。更新至少含 note 或 tags 之一，省略字段保留，首次创建默认空备注和空标签。标签去首尾空白、去空、按首次出现去重，空数组清空标签。旧 putBookmark 写备注时保留现有标签。 |
| 删收藏 | `repository.removeBookmark(target, signal?)` | 实现 putBookmarkDetails 即承诺删除按完整目标匹配。删除一个标题保留同消息其他标题及整条消息的收藏。消费旧仓库时，标题收藏的增删功能不可用。 |
| 主题视图与写入 | `ConversationIndex.topics`、`repository.renameTopic(id, topicId, title, signal?)`、`repository.reorderTopics(id, topicIds, expectedRevision, signal?)` | id 为会话 ID。组按数组顺序展示，消息计数、范围和组内目录取自同一修订的 items 与成员 ID。改名的标题须有非空文本，缺失组返回 NOT_FOUND。重排传入完整 ID 排列和 UI 所见修订，重复、遗漏或外来 ID 返回 INVALID_INPUT，过期修订返回 ORDER_CONFLICT。 |

收藏及主题写调用均在事务提交后返回。主题写入的成功值为 IndexSummary，两者的变化均由 watchIndex 发布。重要结论、最终方案、待处理事项可作为收藏标签。缺少增强端口时 UI 仍可使用可用的 v1 能力，并能说明未提供的操作。旧库的消息级收藏在 B 的迁移或读取映射中保留，旧复合主键继续表示整条消息。
