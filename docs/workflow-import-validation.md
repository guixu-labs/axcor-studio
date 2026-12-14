# 本地 Graph 整次运行导入验收（#46）

2026-12-14 在 macOS 验证了两条路径。

- Electron 使用 HTTP 夹具，从启动页打开本地工作区。测试成员排在 executor 前面，「在 Insight 中查看」仍打开 executor。点击「工作流评测」后，运行包创建时间不符会阻止跳转。关闭弹窗后重试，确认导出与导入进度、导入期间可读的转录和整次运行页面。运行 `npm run test:e2e -- tests/e2e/insight.spec.ts`，7 个用例通过。
- 在隔离目录启动真实 Workflow Controller 1.1.0 和 Context Insight 1.0.10。通过 Controller 的 RunStore、EventStore 构造一个已完成的 graph-yaml@1 运行，包含冻结程序、驱动快照、执行和验收两个成员及两份合成 Claude JSONL。调用 Studio 主进程的导入函数，实测异步导出、下载 ZIP、解包、目录导入和运行详情读取。首次导入 2 个会话，失败 0 个。补齐驱动快照后再次导出，`exportDataComplete` 为真。运行 ID `e57e5103215a` 一致，Insight 的 execute 和 verify 分别关联 `s_main` 和 `s_test`，两个原生会话 ID 均与转录一致。Controller 详情返回的 `member_count` 为 0，但 `sessions` 列表有两个成员，因此校验以列表为准。

以上联调使用合成数据，未调用真实模型，未覆盖 SSH 和 Docker。
