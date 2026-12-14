# 普通调试实验与历史记录验收（#51）

2026-12-14 在 macOS 上使用真实 Electron、临时 Git 仓库和模拟 Controller。此次未连接实际 Controller、Insight、SSH 或 Docker。

- `npm run test:e2e -- tests/e2e/run-config.spec.ts -g 'saves ordinary'` 覆盖 Graph 和 Session。点击保存前列表为空，重复保存返回同一实验 ID。切换到另一个版本并重启应用后，从「实验」重新打开原记录，核对来源、缺失评分与文件快照。Session 所属目录不匹配时出现错误弹窗，关闭并恢复正确目录后可重试。
- `node --test --import tsx tests/run-evidence.test.ts` 的 4 项测试通过。历史夹具保留旧版报告、64 位实验分支和已提交文件，切换到另一个工作树后验证来源提交、文件变更、验收状态与原提交。旧记录缺失文件树引用时显示不可用。

合并集成分支后的 2 项 Electron 用例和 90 项单元测试均通过，ESLint、TypeScript 和改动文件格式检查通过。
