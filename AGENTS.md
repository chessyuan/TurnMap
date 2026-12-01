# TurnMap 项目规则

开始前依次阅读本文件、[总体架构](docs/ARCHITECTURE.md)、[共享接口](docs/INTERFACES.md) 和[文件所有权](docs/FILE_OWNERSHIP.md)。任务卡与验收条件见[路线图](docs/ROADMAP.md)和[测试计划](docs/TEST_PLAN.md)。

## 协作

1. 每位 Agent 从主控指定的同一个稳定提交创建独立分支和 Git Worktree。先核对工作目录、分支和已有改动。
2. 仅开发任务卡指定的模块，只写所有权表列出的目录及本模块测试。保留他人的文件、暂存区和本地工作。
3. 共享类型统一从 `src/shared` 导入。禁止另造消息、索引、错误、收藏或服务契约。
4. 公共接口、manifest、包清单、锁文件、构建配置、测试基础设施和组合入口由主控维护。需要变更时，向主控提交使用场景、建议签名、受影响方及兼容方案，待主控发布契约提交后再接入。
5. 每个模块必须提供自己的测试。测试替身和合成页面仅用于测试，生产代码不得返回演示消息、伪造搜索结果、进度或定位成功。尊重取消、事务和会话边界。
6. 完成后在自己的分支提交代码，并报告提交 SHA、修改文件、契约实现、实际执行的测试及结果、未验证事项。只有主控负责集成和合并，各 Agent 不得擅自合并其他 Agent 的代码。

## Windows 浏览器自动化

- 启动任何 Chrome、Edge 或 Playwright Chromium 时必须传入 `--disable-features=AutofillAiWalletPrivatePasses`。修改既有浏览器自动化时保留原有行为，应用必要的启动参数并执行原 QA。
- E2E 从 `tests/support/extension.ts` 导入测试夹具。按 Worktree 和 worker 复用专用持久 profile，禁止使用日常登录 profile。同一 Worktree 的浏览器套件一次只运行一份。
- 启动、密码管理器或登录报错时停止并报告。禁止以新 profile 循环重试。项目 Playwright 配置为单 worker、零重试。
- 禁止改动 Windows PIN、Ngc、TPM、账户登录设置或锁定阈值。Windows 密码和 PIN 不得进入文件、日志、测试参数、提交或提示词。

## 本地验证

```powershell
npm ci
npm run typecheck
npm test
npm run build
npm run test:e2e
```

首次准备测试浏览器、模块验证范围与交付门槛详见[测试计划](docs/TEST_PLAN.md)。生成的扩展、依赖、浏览器 profile 和测试运行产物均已加入 Git 忽略列表。
