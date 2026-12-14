# 实验对比验收

- `tests/experimentComparison.test.ts` 通过。核对同口径的有符号分差，权重顺序不影响结果，缺失规则版本、定义摘要或权重以及不同配置均隐藏分差。
- `tests/e2e/experiment-comparison.spec.ts` 通过。Electron 从启动页进入本地工作区，在 1024 × 640 窗口勾选实验。磁盘夹具保存 78 和 84 分，核对输入不同、总分差 +6、六维展示、整次运行 Token 和毫秒、同路径不同文本差异、不同权重、缺失评分与清单。分别从 A、B 打开对应产物，表格不需要横向滚动。
- `tests/e2e/run-config.spec.ts` 的历史团队实验窗口用例通过，覆盖临时 Git 远端的旧记录、筛选、排序和详情。

以上用例使用模拟服务和本地文件，未通过真实 SSH、Docker 或生产 Insight 验证对比入口的回跳。
