# 工作流评分验收（#47）

2026-12-14 在 macOS 使用 [#46 的双成员合成运行](workflow-import-validation.md)。真实 Context Insight 1.0.10 返回 `insight-score-export@2` 和 `workflow-scorecard@3`。运行和卡片主体均为 `e57e5103215a`。首次 GET 生成规则分 0.35，Studio 两次读取均为 35 分，计算时间同为 08:21:05.032 UTC。完成度为「无法判定」，行为可信、效率各 100 分，其余维度不适用。使用验收成员的原生会话 ID 调用该运行的 turns 接口，首轮内容为 `test check`。该样本没有实际测试命令。

Electron 工作台用例使用 HTTP 夹具和模拟验收报告。由默认界面进入运行，验证单会话入口、导入错误重试、整次运行评分卡、验收失败、规则分、返回后读取模型评审卡和测试成员轮次链接。模型评审结果由夹具模拟，未调用真实模型。此次未验证 SSH 或 Docker。

运行 `node --test --import tsx tests/workflowScore.test.ts` 检查真实导出的精简样本以及错误版本、运行不符、成员数不符、中止和空卡。工作台用例在 `npm run test:e2e -- tests/e2e/insight.spec.ts` 中。
