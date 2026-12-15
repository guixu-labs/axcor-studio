# Axcor Studio

Electron、TypeScript 和 React 桌面工作台。环境依赖和启动方式见 [README.md](README.md)。

- 主进程入口是 `src/main.ts`，渲染层在 `src/renderer/`。渲染层通过 `src/preload.ts` 暴露的 IPC 接口访问主进程，共享接口在 `src/shared/`。
- 每次测试前先在当前工作树的仓库根目录安装并检查 Electron。新工作树或依赖未安装时先运行 `npm ci`。即使已有 `node_modules`，也要运行 `env -u ELECTRON_SKIP_BINARY_DOWNLOAD -u ELECTRON_OVERRIDE_DIST_PATH node node_modules/electron/install.js`，再用 `test -x "$(env -u ELECTRON_OVERRIDE_DIST_PATH node -p 'require("electron")')"` 确认可执行文件已就绪，经检查后再跑测试。
- 在仓库根目录先跑受影响的测试。单个测试文件用 `node --test --import tsx tests/<name>.test.ts`。改动涉及界面或跨进程行为时，用 `npm run test:e2e -- tests/e2e/<name>.spec.ts` 跑相关用例。完整 E2E 入口为 `npm run test:e2e`。交付前运行 `npm run lint`、`npm run typecheck` 和 `npm test`。
- CI 运行 `npm run format:check` 检查 Prettier 格式。可用 `npm run format` 修复格式。ESLint 限制每行最多 120 个字符，含 URL 的行按配置豁免。编辑 `src/renderer/i18n.ts` 时，每个翻译条目单独一行。
- 启动页及其打开的远程工作区连接窗口可以在页面内显示错误。其他界面的用户可见错误统一使用模态弹窗提示，包括缺少必填输入、操作失败和需要用户处理的后台错误。弹窗应说明失败原因，可关闭，长错误可换行并滚动查看。从正常入口触发失败，验证弹窗出现且关闭后能继续操作。运行记录、状态栏和日志可保留错误详情供回看。
- 新增界面入口时，从用户首次打开的默认界面走一遍，检查入口是否容易发现、下一步是否明确，以及常用窗口尺寸下能否完成操作。同一行的控件要检查对齐和加载状态下的布局。修改表单错误反馈时，用较长的实际错误格式验证表单宽度和操作位置，确保能查看完整错误。
- 有独立职责的远程 Python 或 Shell 脚本放在 `remote/`，复用现有脚本打包方式。TypeScript 负责传参、启动进程和管理生命周期。
- 修改服务启动、重试或 SSH 重连时，同时核对正常启动、失败恢复和退出清理。优先复用现有测试夹具。报告跨进程测试结果时，注明覆盖了哪些测试夹具、真实 SSH 或 Docker 环境，以及实际服务联调。真实容器中运行模拟服务可以验证传输链路，实际服务需要单独验收。
- 排查远程请求超时时，先探测桌面端使用的转发地址，再在宿主机或容器内直连同一业务接口并记录耗时。需要看服务日志时，以当前监听进程实际打开的日志为准。根据业务接口的实测耗时设置该操作的超时，并在提示中区分等待响应超时和连接失败。
- 改动 SSH 认证时，验证正确凭据、错误凭据、未知主机密钥和重连。SSH 密码只保留在当前应用会话内，连接参数、日志和最近连接记录都不得包含密码。
- 修改 Forge 或 Vite 打包配置时，依次运行 `npm run package` 和 `npm run verify:package`。发版流程和平台范围见[开发与发布指南](docs/axcor-studio-development-and-release.md)。
- 改动启动方式、配置或用户可见行为时，在同一次变更中更新 `README.md` 对应章节。

## PR 规模与任务拆分

- 开工前估算实现文件数和增删行数。每个 PR 只解决一个问题，目标控制在 400 行、15 个实现文件以内。无关重构、格式化和依赖升级单独提交 PR。
- 预计超过 600 行时，先列出可独立评审、验证和回滚的子任务及依赖顺序。大型需求使用父 Issue 和子 Issue 跟踪，每个子任务独立建分支和 PR。涉及外部写入时遵循用户授权范围。
- 开发中和提 PR 前运行 `node scripts/check-pr-size.mjs <目标分支>`。超过 1000 行或 25 个实现文件时优先拆分，无法拆分时在 PR 中说明原因。单个新增实现文件超过 500 行时检查职责。
- 每个 PR 随附相关测试和必要文档，合入后主分支应保持可运行。不得通过压缩代码、删减测试或仅拆分 commit 规避评审。
- 当前 CI 只提醒，不阻止合入。统计口径和堆叠 PR 流程见 [PR 指南](docs/agents/pr-guidelines.md)。

## Git 提交信息与 PR 标题

Git 提交信息的首行和 PR 标题统一使用 `type: subject`。需要说明影响范围时，使用 `type(scope): subject`。`type` 使用下表中的小写类型，英文冒号后加一个空格，`subject` 简洁描述变更。提交类型按单次提交的主要目的选择，PR 类型按整个 PR 的主要目的选择。仅调整代码格式使用 `style`，仅修改文档使用 `docs`。

| 类型       | 适用场景                                 | 示例                                            |
| ---------- | ---------------------------------------- | ----------------------------------------------- |
| `feat`     | 新增功能                                 | `feat: 支持打开远程 Docker 工作区`              |
| `fix`      | 修复缺陷                                 | `fix: 修复启动页关闭按钮失效`                   |
| `docs`     | 仅修改文档                               | `docs: 补充日志排查指南`                        |
| `style`    | 调整代码格式、标点或空白，且保持行为     | `style: 删除多余的空行`                         |
| `refactor` | 调整代码结构，保持现有功能与行为         | `refactor: 整理工作区文件读取逻辑`              |
| `perf`     | 改善运行性能或资源使用                   | `perf: 减少文件树刷新时的重复请求`              |
| `test`     | 新增或修改测试                           | `test: 补充 SSH 重连测试`                       |
| `chore`    | 日常仓库维护、辅助工具或构建辅助脚本调整 | `chore: 清理过期的本地开发脚本`                 |
| `build`    | 修改构建系统或外部依赖                   | `build: 升级 Electron 依赖`                     |
| `ci`       | 修改持续集成配置或脚本                   | `ci: 更新 macOS 构建任务`                       |
| `revert`   | 回滚既有提交                             | `revert: 回滚 feat: 支持打开远程 Docker 工作区` |

带范围的示例为 `fix(ssh): 修复远程工作区重连失败`。

Git 提交信息不得包含 `Co-authored-by` 等 Agent 协作署名。

## Agent skills

### Issue tracker

使用 `guixu-labs/axcor-studio` 的 GitHub Issues 跟踪任务。详见 [Issue tracker](docs/agents/issue-tracker.md)。

### Triage labels

使用默认的五个分诊标签。详见[分诊标签](docs/agents/triage-labels.md)。

### Domain docs

采用单上下文布局。详见[领域文档](docs/agents/domain.md)。
