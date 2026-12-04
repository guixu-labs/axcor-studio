# Issue 跟踪

需求规格和待办事项记录在 `guixu-labs/axcor-studio` 的 GitHub Issues 中。使用 `gh` 命令操作。

## 操作约定

- **创建 Issue。** 使用 `gh issue create --title "..." --body "..."`。正文有多行时可用 heredoc。
- **读取 Issue。** 使用 `gh issue view <number> --json number,title,body,labels,comments`。
- **列出 Issue。** 使用 `gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'`，按需用 `--label` 和 `--state` 筛选。
- **添加子 Issue。** 使用 `gh issue create --parent <parent> ...` 创建，或用 `gh issue edit <parent> --add-sub-issue <child>` 关联已有 Issue，需要 `gh` 2.94 或以上版本。旧版 `gh` 可用 `gh api --method POST repos/<owner>/<repo>/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>`，其中子 Issue 的 ID 使用数字数据库 ID。无法使用子 Issue 时，在正文顶部写 `Part of #<parent>`。
- **记录阻塞关系。** 优先使用 GitHub 原生 Issue 依赖，以便在界面中查看。可用 `gh issue create --blocked-by <n>,<n> ...` 或 `gh issue edit <child> --add-blocked-by <blocker>`，需要 `gh` 2.94 或以上版本。旧版 `gh` 可用 `gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`。其中 `<blocker-db-id>` 使用阻塞项的数字数据库 ID，可用 `gh api repos/<owner>/<repo>/issues/<n> --jq .id` 查询。`#number` 和 `node_id` 对应不同的字段。无法使用原生依赖时，在正文顶部写 `Blocked by: #<n>, #<n>`。所有阻塞项关闭后，该任务即可开始。
- **统计未关闭的阻塞项。** 使用 `gh api repos/<owner>/<repo>/issues/<n> --jq .issue_dependencies_summary.blocked_by`，结果为 0 时即可开始。`gh issue view <n> --json blockedBy` 也会列出已关闭的阻塞项，可用 `--jq '[.blockedBy.nodes[] | select(.state == "OPEN")] | length'` 只统计未关闭的项。
- **添加评论。** 使用 `gh issue comment <number> --body "..."`。
- **添加或移除标签。** 使用 `gh issue edit <number> --add-label "..."` 或 `--remove-label "..."`。
- **关闭 Issue。** 先用 `gh issue comment <number> --body "..."` 说明原因，再执行 `gh issue close <number>`。对已关闭的 Issue 执行 `gh issue close --comment` 会返回成功，评论不会写入。

可用 `git remote -v` 查看远端。在克隆目录中运行 `gh` 时会自动识别仓库。

只在用户自己的仓库创建 Issue。除非用户拥有 `mattpocock/skills`，否则不得向该仓库创建 Issue。在 Fork 中，`gh` 可能默认使用上游仓库。每次会话首次执行 `gh issue create` 前，先用 `gh repo view --json nameWithOwner` 检查目标。目标仓库不属于用户时，先与用户确认。

## PR 分诊

**PRs as a request surface: no.** 如果仓库将外部 PR 纳入需求分诊，可改为 `yes`。`/triage` 会读取此配置。

设为 `yes` 后，PR 使用与 Issue 相同的标签和状态，并采用对应的 `gh pr` 命令。

- **读取 PR。** 使用 `gh pr view <number>` 查看正文，用 `gh pr view <number> --comments` 查看评论。非交互终端中，`--comments` 只输出评论。用 `gh pr diff <number>` 查看差异。
- **列出待分诊的外部 PR。** 使用 `gh api --paginate 'repos/{owner}/{repo}/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`。
- **评论、设置标签或关闭 PR。** 使用 `gh pr comment`、`gh pr edit --add-label` 或 `--remove-label`、`gh pr close`。

GitHub 的 Issue 和 PR 共用编号。遇到 `#42` 这样的引用时，先用 `gh pr view 42` 查询 PR。查询不到时，再用 `gh issue view 42` 查询 Issue。

## 发布到跟踪系统

创建 GitHub Issue。

## 获取相关工单

按「读取 Issue」的约定查询。

## Wayfinding 操作

`/wayfinder` 使用一条 Issue 作为任务地图，其子 Issue 对应各项任务。

- **任务地图。** 创建一条带 `wayfinder:map` 标签的 Issue，在正文中记录备注、已作决定和待澄清问题。使用 `gh issue create --label wayfinder:map`。
- **子任务。** 按「添加子 Issue」的约定关联到任务地图。无法使用子 Issue 时，将子任务加入地图正文的任务列表，并在子任务正文顶部写 `Part of #<map>`。用 `wayfinder:<type>` 标记类型，可选 `research`、`prototype`、`grilling` 或 `task`。认领后，将任务分配给负责推进的开发者。
- **阻塞关系。** 按上文「记录阻塞关系」的约定处理。
- **查找下一项可做的任务。** 按地图顺序选取第一条开放、无人认领且没有未关闭阻塞项的子 Issue。使用 `gh api --paginate repos/{owner}/{repo}/issues/<map>/sub_issues --jq '.[] | select(.state == "open" and (.assignees | length) == 0 and .issue_dependencies_summary.blocked_by == 0) | "#\(.number) \(.title)"'`。无法使用子 Issue 时，从地图任务列表读取任务，排除已有负责人或 `Blocked by` 行仍有未关闭阻塞项的任务。
- **认领。** 本次会话首次写入时，用 `gh issue edit <n> --add-assignee @me` 将任务分配给自己。
- **完成。** 用 `gh issue comment <n> --body "<answer>"` 写下结论，再用 `gh issue close <n>` 关闭任务。最后在地图的已作决定中补充摘要及链接。
