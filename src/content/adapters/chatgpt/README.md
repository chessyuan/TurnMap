# ChatGPT 页面适配器

`createChatGPTAdapter(document)` 从本目录的 [index.ts](index.ts) 导出，满足工程已有的 `ChatGPTAdapter`。模块读取当前标签页公开渲染的 DOM。组合入口可从本目录导入工厂。业务服务、面板和扩展入口由其所有者接线。

## 采集和历史补全

- `currentConversation` 支持 `https://chatgpt.com/c/<id>` 和 `/g/<项目>/c/<id>`。新建会话获得稳定路由前返回 null。
- `observe` 首次迭代时捕获当前窗口。MutationObserver 批量处理变化，仅重读变脏的消息正文。稳定 ID 相同的编辑更新同一条记录。消费者较慢时保留经过的不同窗口，同一待交付窗口的连续编辑可合并。
- [captureToRepository](../../extraction/capture.ts) 接收适配器、仓库、会话 ID、AbortSignal 和进度回调。它按顺序等待 `MessageRepository.applySnapshot`，提交成功后将仓库返回的 `IndexSummary` 交给回调，数据层错误会终止订阅。调用方可直接使用其中的 revision、messageCount 和 historyStartReached 展示已提交进度。
- 导航服务可以先启动 captureToRepository 并等待首批确认，再按自身步数预算调用 `readOlder`。每次通过实际滚动容器向前加载，观察器在滚动前就位，最迟 5 秒返回一批快照或 stalled。已挂载的长窗口可先移到其已采集的头部。不同标签页独立，同一文档和会话的并行翻页返回 BUSY。
- 看到更早窗口时先冻结普通消息值，随后卸载的节点不会影响已排队的批次。优先用共有 ID 对齐窗口。无重叠时要求 DOM 变更记录中的紧邻节点或同一列表的相邻 ARIA 全局位置。缺少证据返回 ORDER_CONFLICT。
- 开头证据可以是语义列表首项的 `aria-posinset=1` 配合有效 `aria-setsize`、指向当前首条消息的明确 ID，或紧邻首个消息容器的可见起始标记。滚动偏移为零、窗口序号和加载超时都不足以确认开头。
- `reveal` 在切回标签页、恢复冻结或原生路由闲置 60 秒后，优先查找已挂载的准确 ID。刚发送或已可见的提问也可直接核对。需要网页加载目标时使用 ChatGPT 的 `messageId` 路由，检查目标首行和固定顶栏，首次命中后再次核对 ID 和实际可见性。
- 网页未命中时，目标已挂载则等候约 320 毫秒。网页已移至长回答中间时，最多给它 1.2 秒对齐开头。目标缺失则根据网页是否消费链接等候约 1 或 1.6 秒。无关滚动不延长等待。转到本地定位后仍使用原来的 15 秒总时限。网页冻结、隐藏或切换会话都会中止旧定位。
- 阅读观察器按滚动容器、会话和尺寸保留消息 ID 与纵坐标。标签页可见性变化或缓存达到 60 秒时丢弃旧坐标。优先复用方向合理、与当前列表边界相符的实测位置，其次用间隔一致的相邻行推算。其余情况按已知消息范围逐步缩小距离。坐标只用于寻找目标，最终须回到当前页面核对原消息或标题。没有可验证的参照时保留失败提示和可用的消息链接。
- 网页消费 `messageId` 时可能在 `history.state.usr.chatGptSearchNavigation` 里保留跳转指令。只处理由本次点击发起、路径、历史索引、来源键和消息 ID 均匹配的指令。读取历史项替换时的状态，同步清理隔离世界缓存、当前历史项和网页路由，防止列表重新连接或取消下一次点击时重放。保留其余状态、查询参数与片段。
- 首次命中后只在初始排版期间按实测位移补偿滚动。原生页面上限 1.5 秒，旧布局上限 4 秒，重新挂载和再次查找共用原截止时间。原生页面不会再次启动索引搜索。用户手动滚动、查找文字、改选目标、隐藏页面或切换历史记录时提前退出。
- 旧版布局可以通过正文、已观测的占位或索引顺序寻找目标。适配器限制重新寻找和补偿的次数，在页面重复拉回同一位置时退出。用户滚动、选择其他目标或切换会话也会释放定位。

## 文本与身份

支持明确标记 user / assistant 的消息节点与轮次包装。身份取自站点提供的消息级 `data-message-id` 或无歧义的单个公开搜索消息 ID。同文不同 ID 保留，只有轮次序号、整轮 ID 或多个候选 ID 时等待可确认的消息身份。

新版页面可在当前 `role="region"` 时间线中，通过 `data-response-body` 和 `data-user-message-bubble` 读取正文。部分回答会在 `data-chatgpt-search-message-ids` 中重复同一个 ID，可按同一条收录。多个不同 ID 仍需等待站点提供明确的消息身份。[公开 DOM 对照记录](https://github.com/JoonJ14/ai-conversation-navigator/blob/main/DOM-REFERENCE.md#chatgpt)

## 账号目录与完整导出

`createAccountHistory()` 在顶层 `chatgpt.com` 标签页内，按选项页请求读取当前登录工作区。普通和归档目录按偏移翻页，独立项目目录按游标翻页，全程按对话 ID 去重。站点返回 429 时报告 `BUSY`。中止、失效的登录和停滞的游标都有可区分的错误，调用方可以列出未能完成的读取。[账号目录格式](https://github.com/skillsynchq/txcript/blob/main/docs/formats/chatgpt.md) · [项目分页实例](https://github.com/netr0m/chatgpt-exporter/blob/main/chatgpt_client.py)

0.2.2 的 `listCatalog` 接受变化的 `total`、重叠的对话 ID、项目的数字或字符串游标，以及 `has_more` / `next_cursor` 返回形式。两个公开实现分别使用 `cursor` 和 `next_cursor` 遍历项目，普通目录均按偏移读取。测试夹具还覆盖了归档空页携带跨类别总数的情况。[c4nc 的实现](https://gist.github.com/c4nc/c7f2e79adc5c9d70adf10af9cdd1f8c6#file-chatgpt-archivist-mjs) · [Olyno 的实现](https://gist.github.com/Olyno/caf964facacbd4ae5524da56de1d7637#file-snatcher-js)

访问受限的项目及未能继续的分页会在 `warnings` 中注明。其余来源继续读取，站点限流或登录失效会停止余下的请求。可从当前聊天地址和侧栏中的同源会话链接补充已核实条目，并向调用方说明其覆盖范围。取消仍返回 `ABORTED`。原 `list` 调用方在目录不完整时收到错误。

项目侧栏也可能包含自定义 GPT。只对项目 ID 前缀 `g-p-` 或已明确标为项目的条目请求项目对话目录。站点的项目标识 `gizmo_type=snorlax`、对应的项目 ID 和嵌套预览可在公开响应结构中交叉核对。[项目目录响应结构](https://github.com/brianjlacy/export-chatgpt/blob/main/_docs/PROJECTS_FILES_RESEARCH.md) · [项目和自定义 GPT 的 ID 区别](https://github.com/ericblue/memspan/blob/main/export-chatgpt-conversations/README.md)

`parseHistoryTranscript` 也可独立解析本机官方导出。它从 `current_node` 沿父链到根，仅交付当前分支公开的用户和助手消息。已确认的可见进度提示随正文保留。图片、音频等附件记录占位及数量，正文仍在生成时保留流式状态。文件内容格式未知、分支断链和未得到正文的空回答均返回错误。网站返回分段会话时逐页读取并复核最新窗口。[分段会话读取实例](https://github.com/skullboneslayer-sys/GPT-Navigator/blob/ed0f265f73e0b36789226d08870c3192560143e7/extension/history.js) · [公开进度消息](https://developers.openai.com/cookbook/articles/openai-harmony#preambles)

[可见文本](../../extraction/text.ts) 保留 H1–H6 层级、代码块内容及缩进，并以占位文本表示附件或图片。调用 [extractMarkdownHeadings](../../extraction/headings.ts) 可从投影文本得到标题、层级和 UTF-16 起始偏移。文本遍历在接触后代文本前剪除隐藏、系统、工具、推理、编辑草稿及界面控件。附件仅使用可见标签或可访问名称。

## 标题目标与阅读位置

适配器使用共享 v1.1 契约。实际渲染的 H1–H6 按文档顺序进入 `ConversationMessage.headings`。每个标题键包含层级、可见标题、同层同名标题数量及其组内次序。相同结构重建、页面重载或插入不同标题都保留该键。重复组增删成员会使旧组的键失效，防止收藏悄然指向另一个同名标题。附件和代码块内的文字标题没有 DOM 标题目标。

`supportsHeadingTargets` 为 true。携带 headingId 的 reveal 同时匹配会话、消息和标题。滚动后重新定位 DOM，并验证标题自身处于实际裁剪区域中。歧义、目标已卸载或视口无法验证时返回 NOT_RENDERED。

[watchReading](../../observers/reading.ts) 是冷流。初值和后续结果均从布局取得。以滚动容器可见高度的四分之一处为参照线，选择覆盖该位置或距其最近的可见消息。若参照线已越过该消息内的某个已渲染标题，则返回所属章节的 headingId。无可见消息时返回 null。滚动和容器重绘按动画帧合并，重绘后重新使用当前节点，取消和换页均清理资源。

## 兼容边界

| 页面情况 | 可观察行为 |
| --- | --- |
| 站点布局缺少可识别正文、消息 ID 或可靠历史边界 | 等待可识别节点或返回未渲染、停滞、顺序冲突。未确认的开头继续标记为未知。 |
| 节点在同一个同步任务中创建并销毁，从未形成可观察的渲染窗口 | 跳过。节点移除后只能用先前观察到的身份作锚点，不能重新验证其 CSS 可见性。 |
| 路由先于 DOM 更新 | 旧订阅以 CONVERSATION_CHANGED 结束。同一文档已观察的旧节点和明确标示为其他会话的容器会被隔离。首次注入时，未标记来源且已残留的 DOM 无法独立核实归属。 |
| 图片、附件、Canvas、封闭 Shadow Root、iframe | 可识别附件和图片只采集占位。覆盖范围限于顶层会话文档的公开 DOM。 |
| 编辑使同层同名章节互换、且所有公开结构都相同 | 可区分的是新文档中的组内次序，页面缺乏证据还原编辑前的章节身份。 |

## 验证

从本 Worktree 根目录运行以下命令。发布基线 `f21e4bf` 的默认配置已经收集模块测试。模块也可用 `tests/dom/` 内的配置单独运行。Playwright 复用项目安全夹具。

```powershell
npm ci
npm run typecheck
npm test
npm run test:e2e
```

模块浏览器用例把本分支的适配器打包并载入本地合成 ChatGPT 页面，验证真实滚动、几何定位和 SPA 切换。仓库交付测试使用类型兼容的测试接收端。登录站点及跨模块 IndexedDB 写入需要单独集成验收。
