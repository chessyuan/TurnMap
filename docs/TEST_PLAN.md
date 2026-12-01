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
| 构建 | esbuild 打包两个入口，dist 包含 manifest.json、content.js、background.js。 | 产物可供 Chromium 加载。 |
| Playwright | 在浏览器版本页核对实际启动参数，加载真实 dist，在拦截的 ChatGPT URL 上触发正常注入。确认一个 open Shadow Root、真实扩展 Worker、五个 IDB store 和主键。检查网站来源没有 TurnMap 库，另一个来源没有扩展宿主。 | 浏览器、扩展和 IndexedDB 真实运行，站点 HTML 是本地合成页。 |

在 `tests/e2e/<模块>/` 中使用 `tests/support/extension.ts` 导出的 test/expect 和 page/context 夹具。HTTP(S) 默认拦截，测试通过 page.route 提供自己的 HTML。浏览器以专用持久目录、强制安全参数、单 worker 和零重试运行。出现浏览器启动或登录错误时停止并报告。详见[项目规则](../AGENTS.md)。

## M1 模块验收

| 负责人 | 必测用例 |
| --- | --- |
| A | 在 DOM 夹具中区分用户/助手与同文不同 ID，处理流式变化、虚拟化窗口和重新挂载。切换路由和中止时移除监听。单步加载须在时限内返回，定位须核对真实目标和可见位置。 |
| B | IndexedDB 重开可读，旧版本迁移保留数据，两标签并发无丢失更新。重放快照和收藏、旧观测、无锚点、事务中止均有断言。索引首值与随后更新之间无空档，修订过期可识别。 |
| C | 测试替身只能放在本模块测试目录。验证搜索无匹配、Unicode 区间、角色过滤与跨页一致性。定位区分未知消息、未渲染和已切换会话。补全验证步数上限、停滞、BUSY、取消、存储错误及唯一终态。 |
| D | 注入 PanelServices，在 Shadow Root 验证键盘、焦点、空索引、过期结果、无匹配及错误提示。收藏等待提交，补全显示真实计数，路由切换或卸载后不再渲染旧数据。 |

Vitest 默认收集 `tests/unit/**/*.test.ts`。DOM 用例可在文件顶部使用 `// @vitest-environment happy-dom`。例如可用 `npm test -- tests/unit/data` 运行数据模块单测。需要浏览器布局或滚动证据时，使用 Playwright。

## M2 跨模块验收

1. 主控从构建产物走完快照采集、事务提交、索引订阅、点击定位。以相同文本不同 ID 验证实际跳到选中项。
2. 先收藏，再重载页面并重启 Worker，重新订阅应显示同一收藏。两个标签页同时写入同一会话并核对最终修订。
3. 补入历史页后核对索引总数、顺序与搜索命中。中途取消或存储写入失败时，已提交页可读，失败页无部分写入。
4. 切换两个会话，检查旧订阅、搜索和补全的迟到结果无法写入新面板。保存 manifest、构建版本、浏览器版本和测试结果。
5. 真实 ChatGPT DOM 的兼容验收单独记录站点日期、浏览器版本、可复现操作和观察结果。M0 的本地夹具测试只覆盖工程链路。
