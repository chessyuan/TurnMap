# 五个参考扩展的技术调研

2026-12-01 核对各默认分支的提交、源码及许可证。链接固定到本次审阅的 Git 快照。下表记录源码观察和 TurnMap 的工程取舍。

| 项目与提交 | 架构及实现观察 | 许可证与借鉴范围 |
| --- | --- | --- |
| GPT-Navigator · `ed0f265` | MV3 按顺序加载 DOM 核心、历史模块和界面。历史模块沿父节点恢复选中分支，并校验分页是否推进。TurnMap 借鉴稳定 ID 和停滞检测，历史输入限定为当前页面可观察到的窗口。[manifest](https://github.com/skullboneslayer-sys/GPT-Navigator/blob/ed0f265f73e0b36789226d08870c3192560143e7/extension/manifest.json) · [DOM](https://github.com/skullboneslayer-sys/GPT-Navigator/blob/ed0f265f73e0b36789226d08870c3192560143e7/extension/core.js) · [历史模块](https://github.com/skullboneslayer-sys/GPT-Navigator/blob/ed0f265f73e0b36789226d08870c3192560143e7/extension/history.js) | 该树及 README 未发现项目级许可证。仅作行为研究，TurnMap 独立编写实现。[仓库树](https://github.com/skullboneslayer-sys/GPT-Navigator/tree/ed0f265f73e0b36789226d08870c3192560143e7) |
| chatgpt-turn-rail · `4f2d10d` | 单一内容脚本创建 Shadow Root，目录处理 hover、焦点和方向键。smoke 测试拦截站点 URL 提供 HTML。TurnMap 借鉴键盘测试场景，扩展加载另用真实解压包验证。[内容脚本](https://github.com/hello-dys/chatgpt-turn-rail/blob/4f2d10d5fa937687bacb21ad3faf84b2ba691a57/extension/content.js) · [smoke](https://github.com/hello-dys/chatgpt-turn-rail/blob/4f2d10d5fa937687bacb21ad3faf84b2ba691a57/tests/smoke.cjs) | MIT。复用实质性代码需随附版权及许可声明。[LICENSE](https://github.com/hello-dys/chatgpt-turn-rail/blob/4f2d10d5fa937687bacb21ad3faf84b2ba691a57/LICENSE) |
| luna-toc · `81e3072` | TypeScript 应用壳组合侧栏与导航，虚拟定位单独建模。提示词存储模块校验输入记录。TurnMap 借鉴组合根与存储边界，把目标是否可见交由适配器确认。[应用壳](https://github.com/Leo7805/luna-toc/blob/81e3072b20b4d34496ca0694a08adaacf93cc920/src/app/applicationShell.ts) · [存储](https://github.com/Leo7805/luna-toc/blob/81e3072b20b4d34496ca0694a08adaacf93cc920/src/features/myPrompts/promptStore.ts) · [架构](https://github.com/Leo7805/luna-toc/blob/81e3072b20b4d34496ca0694a08adaacf93cc920/docs/ARCHITECTURE.md) | MIT。项目代码许可见根文件。[LICENSE](https://github.com/Leo7805/luna-toc/blob/81e3072b20b4d34496ca0694a08adaacf93cc920/LICENSE) |
| GPT-Navigator-Helper · `2ac38de` | 页面主世界 hook 与隔离世界内容脚本协作，恢复预算限制尝试次数、页数和时长。TurnMap 将单步等待、总步数、取消和停止原因写进补全契约。[入口](https://github.com/sssstf0rest/GPT-Navigator-Helper/blob/2ac38de536dacb0ed1ad25c31396fd62a1c49022/manifest.config.ts) · [恢复预算](https://github.com/sssstf0rest/GPT-Navigator-Helper/blob/2ac38de536dacb0ed1ad25c31396fd62a1c49022/src/native/recovery.ts) | README 明确项目许可证尚未指定。Geist 字体单独采用 SIL OFL 1.1。仅研究策略。[许可说明](https://github.com/sssstf0rest/GPT-Navigator-Helper/blob/2ac38de536dacb0ed1ad25c31396fd62a1c49022/README.md#license) · [字体许可](https://github.com/sssstf0rest/GPT-Navigator-Helper/blob/2ac38de536dacb0ed1ad25c31396fd62a1c49022/public/licenses/Geist-OFL.txt) |
| scroll · `155bb0d` | React hook 选择 ChatGPT、Claude 或 Gemini provider 并管理 DOM 观察器。ChatGPT provider 从 turn/message 属性取 ID，React 根挂在 Shadow DOM 内。TurnMap 保留单平台端口，把观察器清理纳入取消契约。[provider](https://github.com/asker-kurtelli/scroll/blob/155bb0ddf83d14b7dfdc9e90d3158bc6dddbbd0f/src/providers/chatgpt.ts) · [生命周期](https://github.com/asker-kurtelli/scroll/blob/155bb0ddf83d14b7dfdc9e90d3158bc6dddbbd0f/src/hooks/useChatTurns.ts) · [宿主](https://github.com/asker-kurtelli/scroll/blob/155bb0ddf83d14b7dfdc9e90d3158bc6dddbbd0f/src/main.tsx) | MIT。复用时保留许可声明。[LICENSE](https://github.com/asker-kurtelli/scroll/blob/155bb0ddf83d14b7dfdc9e90d3158bc6dddbbd0f/LICENSE) |

本次基线使用独立编写的代码与测试夹具。站点选择器集中在 A，持久化与版本通知归 B，搜索和历史预算归 C，焦点与面板展示归 D。上游代码体现的是各仓库在所列提交时的实现，TurnMap 对真实站点的兼容性需要单独验收。

## 页面闲置后的定位

2026-12-14 针对点击后长时间等待和跳到首条的现象，重新核对了项目原先参考的源码快照。

| 参考实现 | 点击后如何确认目标 | TurnMap 的处理 |
| --- | --- | --- |
| [chatgpt-turn-rail](https://github.com/hello-dys/chatgpt-turn-rail/blob/4f2d10d5fa937687bacb21ad3faf84b2ba691a57/extension/content.js#L159-L172) | 检查节点是否仍在页面。节点还在就直接滚动，失效则安排重扫并结束这次点击。 | 恢复页面后先按消息 ID 重新查找已挂载的正文。目标卸载时继续查找，保留同一次点击。 |
| [GPT-Navigator](https://github.com/skullboneslayer-sys/GPT-Navigator/blob/ed0f265f73e0b36789226d08870c3192560143e7/extension/content.js#L1572-L1599) | 点击时扫描，核对会话和当前 ID。缺失时才搜索虚拟窗口，滚动后重新解析消息并检查位置。 | 用当前会话的目录和已提交索引提供顺序，跳转后在当前页面验证目标，区分文本相同的提问。 |
| [luna-toc](https://github.com/Leo7805/luna-toc/blob/81e3072b20b4d34496ca0694a08adaacf93cc920/src/platforms/chatgpt/virtualSearchAdapter.ts#L40-L73) | 过滤脱离文档的列表。多个列表共存时优先查找可见、较新且带有消息或表单的容器。 | 重新选取当前会话中可见的时间线，排除隐藏的旧容器。复用的占位如果已显示另一条同角色消息，就放弃这个位置。 |

0.2.13 的本地测试能单独触发三条故障路径。网页把滚动位置重置到开头时，旧版仍然等待网页完成跳转。扩展数据库正忙时，旧版会等待重读导航条已经持有的顺序。页面总高度不变时，旧坐标和复用的占位还可能指向另一条提问。0.2.14 分别对这三条路径设置了回归测试。上游覆盖范围不同，以上对照只涉及实现方式。

## 账号目录和官方导入案例

2026-12-02，在修改 0.2.1 前对照了两种公开的账号历史导出实现。c4nc 分别翻普通和归档目录，项目从数字游标起读。Olyno 对普通目录按 offset 翻页，对项目跟随 `has_more` 和 `next_cursor`，单段正文可按会话 ID 单独读取。两者均未要求翻页期间总数恒定。TurnMap 在旧版上重现了总数变化、重复项和数字游标导致整份目录丢失，再分别加入回归用例。[c4nc 的目录实现](https://gist.github.com/c4nc/c7f2e79adc5c9d70adf10af9cdd1f8c6) · [Olyno 的目录和单段读取](https://gist.github.com/Olyno/caf964facacbd4ae5524da56de1d7637)

官方数据导出以 ZIP 交付。`openai_export_parser` 记录了直接存放 `conversations.json`、编号 JSON 分卷和外层封装 Conversations 子包等结构。TurnMap 在用户选取的文件中查找会话分卷，读取和校验均在本机完成。[OpenAI 数据导出说明](https://help.openai.com/en/articles/7260999-exporting-your-chatgpt-history-and-data) · [openai_export_parser 的格式说明](https://github.com/temnoon/openai_export_parser#supported-formats)
