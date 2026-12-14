# 远程实验验收（#53）

2026-12-14 在 macOS 上验证。合入实验快照检出与共享功能后，`npm run format:check`、`npm run lint`、`npm run typecheck` 均通过，`npm test` 的 87 项测试全部通过。

- `tests/remote-experiment.test.ts` 通过远程助手协议和真实 Git 仓库验证登记中断后恢复、环境与项目标识隔离、同一实验去重、隔离 Session 显式结束、阻止写入 Git 引用后重试且不重复验收。清理临时工作树并执行垃圾回收后，快照仍包含验收文件，父提交与原版本一致。
- `npm run test:e2e -- tests/e2e/ssh-workspace.spec.ts` 的 SSH 和 Docker 两个 Electron 用例都通过。两者均从运行配置启动隔离 Graph，检查验收前差异、验收结果、验收后的文件树与临时工作树清理，断线后重连，手动保存普通 Graph 和 Session，重启后从运行详情打开实验快照并读取验收文件。

SSH 和 Docker 命令、Controller 和 Insight 使用测试夹具，Electron、Python 工作区助手和 Git 真实运行。当前机器没有 Docker 命令，也没有指定可供验收的真实 SSH 目标。真实 SSH 主机和容器的传输、执行与服务联调仍待验证。
