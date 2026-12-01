# Worker 数据服务

在扩展 Service Worker 中从本目录的 `index.ts` 导入 `openDataService`。它打开 `turnmap` v3，升级 v1 或 v2 数据库，并按批恢复上次中断的 pending 工作。取得的实例实现 MessageRepository 和 SearchService，包括 v1.1 的收藏与主题操作。调用返回项目的 `Result`，订阅使用异步迭代器。实例结束时调用 `close()`。

```ts
const opened = await openDataService(signal);
if (!opened.ok) return opened;
const data = opened.value;
const indexed = await data.ingestAndIndex(snapshot, signal);
if (!indexed.ok) return indexed;
return data.searchFullText(
  { conversationId: snapshot.metadata.conversationId, text: 'retry cache', limit: 20 },
  { field: 'code', fuzzy: true, sort: 'relevance' },
  signal,
);
```

**集成位置。** 基线 Worker 的健康检查显式请求 v1。主控接线时需要同步切换健康检查与数据请求到本模块的 opener。对已升级的库请求旧版本会产生 VersionError。在内容脚本使用扩展的消息桥传送可序列化结果，数据库连接和 AbortSignal 留在 Worker 内。多个标签页的写入由 IDB 事务串行协调，索引订阅在提交后接收通知。

## 索引与持久化

| 操作 | 输入与结果 |
| --- | --- |
| `applySnapshot` | 一次观测窗口原子更新元数据、消息顺序和待索引队列。相同 ID 的有效更新会立即撤下过期倒排记录，相同快照重放不写库。相同内容的更新观测时间只推进时间水位。 |
| `runIndexBatch(id, limit, signal?)` | 每次读取 1–256 条待处理消息，默认 64 条。消息状态、倒排记录和计数在同一事务提交。 |
| `resumeIndex` / `recoverIndexes` / `retryFailed` | 分别处理单会话待办、恢复各会话持久待办、重新尝试指定会话的失败记录。解析失败仅标记对应消息。事务中断时工作保留为 pending。 |
| `getCoverage` / `getMessageIndexState` | 在同一修订读取实际状态。已加载数等于成功索引、待处理、失败三者之和。每条消息区分 loaded、indexed、failed，未知 ID 返回 null。会话索引可为 incomplete、failed、indexed，历史另以 unloaded 或 start-reached 表示。 |
| `setMessageFields(target, expectedText, fields)` | 当 DOM 提供标题或代码结构时，传入与当前正文完全一致的文本及 heading、code 的 UTF-16 半开区间。重新索引后可按字段查询。正文改变时旧区间失效。默认从 Markdown 的 ATX/Setext 标题、围栏、缩进和行内代码提取字段。 |
| `deleteMessages(id, ids, asOf)` | 明确删除指定稳定 ID，清理正文、倒排记录、收藏和主题成员，并保存删除时间防止迟到快照复活。 |
| `reconcileMessageIds(id, authoritativeIds, asOf)` | 只接受调用方已确认完整的 ID 清单。清理缺失项并记录清单时间。普通窗口缺少消息不会触发删除。 |
| `deleteConversation` | 原子清理该会话的全部消息、索引、元数据、墓碑、收藏、主题与会话模板。 |

v2 沿用 v1 的消息及收藏复合主键。迁移在 versionchange 事务中保留内容和已有消息顺序。若旧记录完全缺少顺序资料，其余消息以旧主键遍历次序追加，无法从这些记录恢复原页面顺序。倒排记录在恢复任务中按批重建。v1 个人模板保留在 profile 范围，含明确会话归属的模板迁入复合主键存储区。

从 v2 升到 v3 时只新增 `headingBookmarks` 存储区，主键为 `[conversationId, messageId, headingId]`。整条消息收藏继续用原 `bookmarks` 存储区与两段主键。已提交的修订、搜索记录和待索引队列沿用原数据。

## 搜索

`search` 按原契约执行区分大小写的字面子串匹配并保持会话顺序。`searchFullText(query, options?, signal?)` 使用 NFKC、按字素小写化和空白折叠，以 AND 匹配多个关键词。支持 user/assistant 角色及 body/heading/code 字段。relevance 排序优先精确匹配，并对标题和代码加权，同分按消息顺序排列。oldest、newest 可显式指定。模糊模式对至少三个 Unicode 字符的单词允许一次插入、删除或替换。`searchConversationTitle` 在指定会话的标题索引上单独查询。

倒排键包含 conversationId 和字符片段。引擎按键频率选择候选，短词支持前缀范围检索，再按批读取候选正文并核对原文。每个命中对应一条消息。`search` 返回的 ordinal 和 `searchFullText` 返回的 messageNumber 都是本次查询修订下从 1 开始的消息序号。ranges 相对于 excerpt，messageRanges 相对于整条原文，两者均为 UTF-16 左闭右开区间。

- `messageCount` 和 `coverage.loadedCount` 是已收录数。
- `coverage.isComplete` 要求已掌握历史开头且所有已加载消息均成功索引。
- `searchedMessageCount` 是该查询角色范围内可检索的已索引数。pending 与 failed 均排除。
- `candidateCount` 是倒排筛选得到的候选 ID 数。角色和原文核验可以进一步缩小命中集。

## 收藏、主题与模板

`getIndex` 与 `watchIndex` 在同一事务中读取消息、标题、完整收藏与有序主题。`items[].bookmark` 只关联整条消息的收藏。快照提供的 `headings` 按文档顺序保存，缺省时沿用已观察的标题，显式空数组表示该条消息已无标题。已存的标题收藏仍可通过原目标修改或删除。

`putBookmarkDetails(target, update)` 原子更新 note、tags 或二者。新记录默认为空备注和空标签。省略字段保留已提交值，标签按首次出现顺序去重、去首尾空白和空项。`putBookmark` 写备注时保留现有标签。`removeBookmark` 按完整目标删除，可安全重放。`updateBookmarkNote` 和 `setBookmarkTags` 用于编辑已有记录。`listTags`、`renameTag`、`removeTag` 与 `listBookmarks` 同时涵盖两种收藏目标。

`createTopic` 将新主题追加到展示顺序末尾。旧主题沿用原主键遍历次序。`renameTopic` 和 `reorderTopics` 在提交后返回 IndexSummary。重排传入该会话全部主题 ID 及 UI 看到的 revision。排列无效返回 INVALID_INPUT，修订过期返回 ORDER_CONFLICT。`listTopics`、`deleteTopic` 与 `setMessageTopics(target, topicIds)` 使用同一组数据。未知主题会使归属更新回滚。`putTemplate`、`listTemplates`、`deleteTemplate` 按会话管理提示词，`listProfileTemplates` 读取旧版个人模板。

## 独立验证

以下命令在此 Worktree 的根目录执行。数据测试配置位于获配目录，浏览器套件复用项目的专用持久 profile 和启动参数。真实 Worker 测试向隔离的 QA 数据库装入数据模块并验证迁移、重开和搜索。

```powershell
npm ci
npm run typecheck
npm test
npx vitest run --config tests/data/vitest.config.ts
npm run build
npx playwright test --config tests/data/playwright.config.ts
```
