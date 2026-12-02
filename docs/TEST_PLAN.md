# 测试计划

## 基线验证

在当前 Worktree 根目录执行。浏览器下载由同一用户的各 Worktree 共用，浏览器 profile 按 Worktree 和 worker 隔离。

```powershell
npm ci
npm run typecheck
npm test
npm run build
npx playwright install --no-shell chromium
npm run test:e2e
```

| 层次 | 基线实际断言 | 验证范围 |
| --- | --- | --- |
| TypeScript | 生产代码与测试分别通过 strict 配置。类型断言锁定快照输入、索引订阅、搜索和补全返回类型。 | 跨模块签名兼容。 |
| Vitest | manifest 声明 MV3、版本和脚本正确，注入范围限定，宿主重复挂载复用同一 Shadow Root，数据库重开保留记录且打开失败返回结构化错误。 | Node 单测使用 happy-dom 和 fake-indexeddb 夹具。 |
| 构建 | esbuild 打包内容脚本、后台 Worker 和独立设置页。dist 包含 manifest.json、content.js、background.js、options.html、options.js、options.css 及 ZIP 依赖的许可证。 | 产物可供 Chromium 加载。 |
| Playwright | 在浏览器版本页核对实际启动参数，加载真实 dist，在拦截的 ChatGPT URL 上触发正常注入。确认一个 open Shadow Root、真实扩展 Worker、当前数据库版本、消息与标题收藏的复合主键。检查网站来源没有 TurnMap 库，另一个来源没有扩展宿主。 | 浏览器、扩展和 IndexedDB 真实运行，站点 HTML 是本地合成页。 |

在 `tests/e2e/<模块>/` 中使用 `tests/support/extension.ts` 导出的 test/expect 和 page/context 夹具。HTTP(S) 默认拦截，测试通过 page.route 提供自己的 HTML。浏览器以专用持久目录、强制安全参数、单 worker 和零重试运行。出现浏览器启动或登录错误时停止并报告。详见[项目规则](../AGENTS.md)。

## M1 模块验收

| 负责人 | 必测用例 |
| --- | --- |
| A | 在 DOM 夹具中区分用户/助手与同文不同 ID，处理流式变化、虚拟化窗口和重新挂载。切换路由和中止时移除监听。单步加载须在时限内返回，定位须核对真实目标和可见位置。 |
| B | IndexedDB 重开可读，旧版本迁移保留数据，两标签并发无丢失更新。重放快照和收藏、旧观测、无锚点、事务中止均有断言。索引首值与随后更新之间无空档，修订过期可识别。 |
| C | 验证 10、100、500、1000 条消息的刻度渲染、可见窗口、预览与键盘跳转。滚动时核对实际阅读位置与高亮。 |
| D | 注入 PanelServices，在 Shadow Root 验证键盘、焦点、空索引、过期结果、无匹配及错误提示。收藏等待提交，补全显示真实计数，路由切换或卸载后不再渲染旧数据。 |

模块自己的测试目录见[文件所有权](FILE_OWNERSHIP.md)。Vitest 收集 tests 下的 `*.test.ts`，跳过 e2e 子目录。dom、ui-panel、ui-rail 和基线 unit/ui 目录使用 happy-dom，其余目录使用 Node。Playwright 收集 `*.spec.ts`、`*.e2e.ts` 及 e2e 子目录中的 `*.test.ts`。例如用 `npm test -- tests/ui-panel` 运行面板单测，用 `npm run test:e2e -- ui-panel` 运行面板浏览器用例。

## M2 跨模块验收

运行 `npm run test:e2e -- tests/e2e/integration` 可以单独验收打包扩展。测试在专用持久 profile 中重载已解压扩展，使同版本重新构建的 Worker 生效，并保留已有 IndexedDB。站点页面由本地 HTML 提供。目录、阅读位置、搜索、收藏和主题变更经过正式内容脚本、MV3 Worker 和扩展来源的 IndexedDB。主题测试通过 B 的数据服务准备两个已有的分组，改名和排序均从抽屉操作。

1. 主控从构建产物走完快照采集、事务提交、索引订阅、点击定位。以相同文本不同 ID 验证实际跳到选中项。
2. 先收藏，再重载页面并重启 Worker，重新订阅应显示同一收藏。两个标签页同时写入同一会话并核对最终修订。
3. 补入历史页后核对索引总数、顺序与搜索命中。中途取消或存储写入失败时，已提交页可读，失败页无部分写入。
4. 切换两个会话，检查旧订阅、搜索和补全的迟到结果无法写入新面板。保存 manifest、构建版本、浏览器版本和测试结果。
5. 真实 ChatGPT DOM 的兼容验收单独记录站点日期、浏览器版本、可复现操作和观察结果。M0 的本地夹具测试只覆盖工程链路。

### 2026-12-02 面板集成结果

`integration/panel` 的依赖安装、严格类型检查、构建、79 项 Vitest 和 36 项 Playwright 全部通过。6 项整包用例覆盖同名标题的精确跳转与阅读高亮、带标签的独立收藏、主题改名排序、SPA 换页隔离、历史补入后检索，以及同一打开页面在 Worker 重启后继续接收写入与索引更新。面板在 320×568、568×320、768×1024 和 1440×900 四种尺寸下通过布局检查。登录态 ChatGPT 页面兼容性待单独实测。

## 设置与工具验收

`npm run test:e2e -- tests/features` 从打包扩展验证四个设置分区。使用同一专用 profile 中的真实 IndexedDB 和本地 ChatGPT 页面夹具。清理数据用例仅操作此测试 profile。

- 从聊天抽屉打开扩展设置，切换轨道显示、位置、主题、角色、密度和预览，核对当前聊天的即时变化。更改快捷键、重载设置页并实际触发搜索。分别检查桌面与窄屏布局。
- 在聊天页收藏一条消息并完成搜索，从「导出搜索结果」打开导出页面，核对下载文件里的会话、角色、正文、范围和历史起点。在单测中覆盖独立标题收藏、分页和读取期间修订变化。
- 保存、编辑、分类筛选、搜索和复制提示词。分别取消、确认清理当前索引，检查另一个会话；再清理全部索引、清理收藏，逐步核对收藏和提示词。独立验证旧库升级、并发编辑和跨选项页同步。

2026-12-02，0.2.0 从锁文件安装、严格类型检查和 MV3 构建通过。97 项 Vitest 和 48 项 Chromium Playwright 测试全部通过。实际下载的收藏文件中，同名标题只导出所选的小节。从 Chrome 注册的选项页直接进入数据管理时，需要先选定会话才能清理该会话的索引。已检查 1280 和 360 像素宽的设置页截图，四个分区也通过 320 像素宽度检查。本轮沿用本地页面夹具，登录态 ChatGPT 兼容性另行验收。

## 完整问答与全量目录

运行 `npm run test:e2e -- tests/features/history.spec.ts`，在真实打包扩展中核对尚未本地收录的对话、普通与归档分页、项目、跨分卷文件、六问六答的实际下载，以及读取失败时的行为。账号分页和登录响应用测试路由提供。

从设置页跨筛选勾选两段同名对话并下载 ZIP，解包后逐条核对角色、原文和清单。再保留只匹配一项的筛选，点击全选，检查超过 100 段的目录全部进入清单，损坏的对话有独立的失败原因，所有成功文件通过 CRC 校验。

真实文件验收使用作者发布的 [Seoul Weather Early October 样本](https://github.com/sanand0/openai-conversations/blob/e97c74113ee8b5c650efd8a158d6cbab8abfe4c9/samples/seoul-weather-early-october.json)。把该文件的本机路径放入 `TURNMAP_QA_SEOUL`，同一套件会从设置页选取原始文件，下载并逐条比对公开提问和最终回答的 ID、角色及全文。SHA-256 为 `811bf0956926e0596bc31b06380954f88bcbefdb7fa202de8d0ef22f74f5b9e6`。样本保存在仓库外或忽略目录，用例不会联网抓取个人对话。

将上述固定提交下 `samples/` 目录的六份 JSON 放在同一目录，用 `TURNMAP_QA_ARCHIVES` 指向该目录。批量验收从设置页选择这六份文件，实际下载 ZIP，再用独立确认过的消息 ID 逐条核对 13 问 13 答。其中最长一段连续七轮。[公开样本目录](https://github.com/sanand0/openai-conversations/tree/e97c74113ee8b5c650efd8a158d6cbab8abfe4c9/samples)

2026-12-02，0.2.1 在锁文件安装后通过类型检查、构建、134 项 Vitest 和 56 项 Chromium 端到端测试，两项公开样本验收均已启用。实际下载的六份原档批量包逐条比对通过，Windows 的 ZIP 读取器也独立读出了相同的文件数和问答数。账号目录试验覆盖 129 段普通对话以及归档和项目。测试使用隔离账号响应和公开原档，未接入个人登录会话。

## 独立小窗与目录恢复

运行 `npm run test:e2e -- tests/features/catalog-recovery.spec.ts tests/features/history.spec.ts`。从另一窗口的无 opener 选项页，核对能发现 ChatGPT。打开两个有不同对话的窗口，检查工具小窗连接到发起方，重新加载后仍连接原来源，关闭来源后提示重新连接。核对 Chrome 创建的窗口类型、宽度和实际可用高度。

网页应用用例在专用 Chromium profile 中通过本机回环地址安装一个测试 PWA，设为独立窗口模式并启动。在该窗口打开受控的 ChatGPT 页面，从聊天抽屉打开工具小窗并读取账号目录。用例结束时卸载测试 PWA。普通窗口与应用窗口均使用真实扩展和通信端口，站点目录及认证响应来自测试夹具。

验证普通与归档共用总数、跨页重复、数字游标、受限项目和限流时的选择结果。目录缺少目标时，粘贴对话链接、核对会话身份，再下载六轮问答。启用 `TURNMAP_QA_ARCHIVES` 后，将六份公开原始记录封入具有 Conversations 子包的 ZIP，实际导入、选中、再导出，逐条核对 26 条公开消息。

2026-12-02，0.2.2 从锁文件安装后通过严格类型检查、生产构建、152 项 Vitest 和 61 项 Chromium 端到端测试。公开原档验收和独立网页应用用例均已运行。

## 长对话跳转

2026-12-02，0.2.3 通过严格类型检查、生产构建、161 项 Vitest 和 65 项 Chromium 端到端测试。长对话用例在 1000 个提问中跨过高 50,000 像素的消息，验证普通和反向滚动布局中的双向跳转。导出用例逐条比对六份公开样本的 13 问 13 答，账号目录与历史读取使用受控测试响应。
