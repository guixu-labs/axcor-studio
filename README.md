# Axcor Studio

![Axcor Studio 工作流桌面工作台](assets/axcor-studio-hero.png)

Axcor Studio 是用于编写、运行和观察工作流的桌面工作台。你可以打开本地、SSH 远程目录或远程 Docker 容器中的目录，编辑 Graph YAML，启动工作流或单次 Agent 会话，并查看运行结果。

## 快速开始

### 安装桌面应用

发布包面向搭载 Apple 芯片的 Mac（macOS arm64）。版本发布后，从 [Releases](https://github.com/guixu-labs/axcor-studio/releases) 下载 ZIP，解压并打开 `axcor-studio.app`。

### 准备环境

在本地运行时，需要在桌面应用所在的机器上安装以下服务。使用远程工作区时，在服务器上准备运行环境，详见[远程工作区](#远程工作区)。

- **Workflow Controller** 用于执行 Graph 和 Agent 会话。Studio 通过 `workflow-controller serve` 启动 Axcor 内核的 HTTP API。
- **Context Insight** 用于查看会话轨迹。运行 `npm install -g context-insight` 安装。详见 [Context Insight npm 包](https://www.npmjs.com/package/context-insight)。

自动启动 Context Insight 时，应用会检查当前 PATH、可用 npm 的全局安装目录以及 NVM 的 Node.js 安装目录。本地、SSH 主机和远程 Docker 容器都按服务实际运行的环境查找。

使用 uv 从 [Axcor v0.4.0 发布页](https://github.com/guixu-labs/axcor/releases/tag/v0.4.0) 安装 Workflow Controller 内核和 Graph 插件。此命令使用 Python 3.12。

```bash
axcor_release_url=https://github.com/guixu-labs/axcor/releases/download/v0.4.0
uv tool install --python 3.12 "$axcor_release_url/workflow_controller_kernel-1.0.0-py3-none-any.whl" \
  --with "$axcor_release_url/workflow_controller_plugin_graph-0.1.0-py3-none-any.whl"
```

升级由 uv 管理的旧工具时，可在安装命令中加 `--force` 替换旧的命令入口。确认运行服务的用户能在 `PATH` 找到新命令，并能执行 `workflow-controller serve --help`。如果旧 Controller 仍在运行，先停止它，再连接 Studio。

Studio 自动启动本地 Workflow Controller 时，首次会创建并使用 `~/Axcor Studio` 作为服务工作目录。Controller 从该目录读取可选的 `workflow-controller-config.yaml`，并将日志和运行记录写入该目录下的 `.workflow-controller/`。用户主目录里的旧配置和运行记录保留在原处，需要继续使用时可按当前 Controller 版本单独迁移。

### 运行第一个 Agent 会话

1. 在启动页点击「打开本地工作区」，选择一个本地目录。在「设置 → 模型供应商」配置一个可用模型。
2. 打开「运行 → 运行配置」，选择「Workflow Controller Session」，选定 Agent 运行时和模型。
3. 输入提示词「只回复 OK」，点击「运行工作流」。在运行列表中打开刚创建的记录，查看状态和事件日志。会话已被 Context Insight 采集或导入后，可以在运行详情点击「在 Insight 中查看」。

Axcor v0.4.0 的 HTTP API 未提供会话转录路径。如果点击后提示 Context Insight 还没有该会话，请先在 Insight 中导入对应工作区的转录文件，再回到 Studio 打开。

会话的「高级设置」可以配置系统提示词、评估器、最大迭代，以及 Reviewer 的启用状态、模型、目标、思考模式和 token 预算。Reviewer 模型和思考模式来自当前服务端的供应商验证结果。选择「启用」思考模式后可设置 token 预算。留空的参数由服务端按项目配置解析。

使用 Claude CLI、OpenCode 或 Codex CLI 时，可以在「通过 cpx 捕获」中选择启用、关闭或沿用项目配置。启用前需在运行 Workflow Controller 的环境（本机、远端主机或容器）中安装 `cpx`，并确保服务进程能从 `PATH` 找到它。

模型供应商测试最多等待 30 秒。测试通过时，结果显示在操作按钮旁。测试失败时，弹窗显示完整报错。

保存供应商时，Controller 会先校验需要重新检测的条目。校验可能需要几分钟，请等待保存结果。

### 检出工作流版本

工作流版本由仓库、工作流路径和完整 Git 提交 SHA 定位。版本页先显示版本分支，再显示当前版本。当前版本优先显示版本名称，未命名时显示提交 SHA 的前 12 位。将鼠标停在当前版本上可查看完整 SHA。同一提交被多个分支或标签引用时，对应的工作流版本相同。

在左侧选择「版本」，查看当前版本、本地分支、版本和最近提交。在终端修改版本后，可以点击「刷新版本」。在「检出版本」分区选择一条记录后，点击列表下方的「检出到编辑区」，Studio 会打开目标 worktree 并刷新编辑器和文件树。按分支检出时复用已经签出该分支的 worktree。按版本或提交检出时复用指向同一提交的 worktree，否则创建新的 detached worktree。请先保存编辑器内容，原 worktree 的暂存和未提交改动会留在原处。切换后启动的运行使用新打开的 worktree。

如果当前目录尚未纳入 Git，在「版本」中点击「初始化 Git」。Studio 会在当前工作区创建仓库并显示首次提交表单。如果当前目录已经属于上级目录的 Git 仓库，版本页会继续使用该仓库。

在「版本 → 提交版本」可查看仓库文件的暂存状态。保存编辑器内容后，点击「暂存当前工作区」，填写「提交说明」，再点击「提交版本」。提交包含列表中标记为已暂存的所有仓库文件，包括此前在终端暂存的文件。如果当前 worktree 处于 detached HEAD，提交时还需填写新分支名称。提交完成后版本列表自动刷新。

提交时可勾选「创建版本」并填写版本名称，例如 `v1.0.0`。Studio 会用指向本次提交的 Git 标签保存该版本。版本页优先显示版本名称，同时可查看完整 SHA。版本名称已存在时，提交表单会提示更换名称。

暂存文件后，点击「提交版本」会检查提交说明、新分支名称和版本名称等当前表单的必填项。缺少信息时会弹窗提示，关闭后焦点回到对应的输入框。

在「运行 → 运行配置」选择工作文件即可启动 Graph。Graph 和 Session 始终以当前工作区为起点，由当前文件和改动决定实际输入。Controller 接口无需升级。版本列表使用本地仓库已有的 Git 引用，适用于本地、SSH 和 Docker 工作区。

本地、SSH 和 Docker 工作区的文件树采用 VS Code 1.149 桌面版的默认名称过滤规则，隐藏各层级中名为 `.git`、`.svn`、`.hg`、`.jj`、`.DS_Store` 或 `Thumbs.db` 的文件和目录。`.github`、`.claude`、`.venv` 和 `node_modules` 等目录可直接展开，子项在展开时加载。

## 远程工作区

### 连接服务器

1. 运行环境：在服务器上使用对应用户按[准备环境](#准备环境)安装 Python 3.12+、Workflow Controller、Context Insight 和所需的 Agent 框架。为 Controller 和 Insight 分别选定端口，共享服务器上应为每位用户分配独立端口。目前只支持从服务器的 `127.0.0.1` 访问。
2. 首次连接前，在终端核验服务器主机密钥，确认可用密钥或密码登录，并确认 SSH 服务端允许本地端口转发。桌面应用使用本机的 `known_hosts` 和 SSH 配置，包括跳板机设置，并默认使用 SSH 配置或密钥认证。
3. 在启动页选择「打开远程工作区」，从本机 `~/.ssh/config` 选择主机，或手动输入 `user@hostname` 和可选的 SSH 端口。手动添加的主机可通过「保存到 SSH 配置」并设置别名。填写服务器上的工作区绝对路径，以及 Controller 和 Insight 的远端端口，然后连接。
4. 连接后，在「设置 → 模型供应商」为远端 Workflow Controller 配置所需的模型、API 密钥和端点。

连接时，应用会通过 SSH 自动安装随应用分发的文件助手，并在升级后的首次连接中使用新版助手。文件助手会复用健康服务，或以 SSH 用户身份在服务器后台启动缺失的服务。关闭桌面应用会关闭 SSH 转发，非应用启动的远端服务可供下次连接复用。

如果自行启动 Controller，请使用 `workflow-controller serve --host 127.0.0.1 --port <Controller 端口>`，并在 Studio 填写该端口。Docker 工作区使用容器内的端口。

### 使用 SSH 密码

在 macOS 和 Linux 上，可将「认证方式」切换为「密码」，然后输入宿主机的 SSH 密码。Docker 模式也使用这个密码来查询容器和建立转发。密码仅在当前应用会话中用于连接和重连，重新打开应用时需要再次输入。首次连接前仍需核验并记录服务器的主机密钥。此模式使用 SSH 的密码认证，跳板机请配置可用的密钥。

### 连接 Docker 容器

在「打开远程工作区」中将连接类型切换为「Docker 容器」。填写 SSH 宿主机后，点击「加载容器」并选择运行中的 Linux 容器，再填写容器内的工作区绝对路径和两个服务端口。

SSH 用户需要能在宿主机上执行 Docker 命令。容器内需要 Python 3.12+、Workflow Controller、Context Insight 和所需的 Agent 框架，容器的默认用户需要有权访问工作区。应用会在容器内自动部署文件助手，并复用或分别启动两个服务。两个服务可继续监听容器内的 `127.0.0.1`，无需发布 Docker 端口或在容器内配置 SSH。

如果容器被删除或替换，重新打开「打开远程工作区」并选择新的容器。排查服务启动失败时，在容器内查看服务日志。

### 编辑和运行

- 文件树支持打开和保存 UTF-8 文本文件，每个文件最多 2 MiB。展开文件夹时会加载其直接子项。文件树和没有未保存改动的文件会随服务器上的变更自动更新，也可点击「同步」手动检查。
- Graph 的「运行文件」填写工作区内的相对路径，留空时运行当前文件。没有当前文件时，「运行工作流」会弹窗提示打开工作流文件或填写路径。其他启动失败也会在弹窗中显示原因。Agent 会话使用远端工作区作为项目目录。

### 处理连接和保存问题

- **SSH 断线**。关闭断线提示后，点击「重新连接」。运行列表和文件刷新结束后，状态栏会显示已连接。未保存的草稿保留在当前窗口。如果断线时无法确定运行是否已提交，先查看刷新后的运行列表，再决定是否重试。
- **保存冲突**。应用会保留草稿。先复制草稿，再关闭文件并选择放弃修改，重新打开文件即可查看服务器版本。
- **服务启动失败**。先看启动页的服务名称和错误详情，再按[日志排查指南](docs/axcor-studio-log-troubleshooting.md)定位日志。可在启动页重试失败的服务，或点击右上角「×」退出应用。

## 查看运行产物

在本地工作区打开「运行」，选择 Graph 或 Session，勾选「隔离工作区运行」。点击右侧的「？」可打开说明弹窗，查看检出来源、执行目录和路径边界。可以填写一条可在独立工作树中执行的验收测试命令，例如 `npm ci && npm test`。

- 本地工作区须位于有提交的 Git 仓库中。每次运行创建一个独立的 detached worktree。Graph 和 Session 都从当前工作区的 `HEAD` 创建工作树。开始隔离运行前请提交或暂存工作区改动。Graph 的工作流文件须位于工作区内，大小不超过 2 MiB，且 `work_dir` 须留空或设为 `.`。绝对路径和指向工作树外的依赖仍可能访问原工作区或其他目录。
- 如果编辑器有未保存内容，或 Git 有未提交改动，点击运行时会弹出对应提示。处理改动后可重新启动隔离运行。
- 在 Graph 运行详情右侧的「概览」查看工作流版本、工作流目录、运行源文件和运行目录。工作流版本优先显示本次运行所用提交的 Git 标签，无标签时显示短 SHA，可直接复制完整 SHA。长路径在概览的值列中完整换行。
- 「概览」中可查看运行 ID、创建时间和已采集的运行结果。需要区分源工作区时，概览也会显示其路径。详情底部的「运行产物」显示快照时间、验收测试及新增／修改／删除文件。点击文件可在大窗口查看运行前后的内容对照，修改行分色显示。快照总量上限为 10,000 项和 128 MiB，单文件文本 diff 按 64 KiB 文件大小限制，总 diff 上限 4 MiB；二进制和超限文件仍可在变更清单中看到。
- Graph 在进入终态后采集运行产物。Session 可以自然停下后继续回复，只有在详情中确认「结束会话」才冻结快照并生成一份最终报告。应用确认停止请求完成后再扫描工作树。
- Graph 或 Session 已成功完成，且后置快照采集成功时，应用在工作树中执行已配置的验收测试。显式结束一个尚未完成的 Session 时，报告保留变更并将验收命令记为未执行。状态按命令退出情况区分成功、失败、中断和未执行，面板显示退出码或信号及最多 64 KiB 的输出。测试超时为 5 分钟。文件对比不包含验收命令随后产生的变更。
- 采集在主进程进行，切换运行标签页后会继续。完成后运行产物保存在本机应用数据目录，可在同一源工作区重开对应运行查看。应用在采集和验收后保留最终 Git 文件树，再移除独立工作树。应用在采集过程中退出后，此次运行产物可能显示为采集未完成。

- 在「运行产物」中点击「提交实验记录」，填写说明并确认。Studio 以运行所用的 Git 提交为父提交，将验收结束时整个工作树的已跟踪文件、删除项和未被 Git 忽略的新文件存到本地 `experiments/` 分支，包含验收命令写入的可跟踪文件。可以在「版本」中检出该分支。提交说明关联运行 ID 和创建时间。已清理工作树且未保留 Git 文件树的旧记录无法补提交。

## 日志排查

遇到本地或远程启动失败、连接超时或运行异常时，参见[日志排查指南](docs/axcor-studio-log-troubleshooting.md)。

## 后续规划

计划支持评测和工作流（自）进化，见[方案设计](docs/axcor-studio-design.md)。

## 技术栈

| 用途           | 技术                                        |
| -------------- | ------------------------------------------- |
| 桌面应用       | Electron、Node.js、TypeScript               |
| 用户界面       | React、CSS                                  |
| 文件编辑       | Monaco Editor                               |
| 服务集成       | Electron IPC、HTTP API、WebContentsView     |
| 构建与分发     | Vite、Electron Forge、npm                   |
| 测试与代码检查 | Node.js 测试运行器、tsx、Playwright、ESLint |

## 许可证

[MIT](LICENSE)
