# 让两个 Agent 检查 Python 接口变更

在仓库根目录启动示例。双桌面演示使用各自 Studio 中保存的模型生成建议。只想验证 Python 检索和投递时，可以运行下方无需模型账号的[双向配对演示](#v2-双向配对演示)。实际跨设备部署请按[身份配对和授权指南](../../docs/axcor-agent-collaboration-v2.md)各自生成身份。

## 双桌面演示

Alice 和 Bob 各使用一个 Debian 12 容器。每个容器内运行 XFCE 桌面、KasmVNC、Electron Studio 和协作接收服务。宿主机无需运行 Studio 或准备 Controller 和 Insight。此镜像用于接口协作，未安装完整的工作流执行和观测服务。

在 macOS 或 Linux 使用普通用户，准备 Node.js 22.14+、npm、Docker Compose v2、Python 3.10+、OpenSSL、curl 和 shasum。Docker 引擎支持 Linux arm64 或 amd64。在仓库根目录执行：

```sh
bash examples/collaboration/desktops.sh up
```

首次构建会下载并校验 Linux Electron、KasmVNC 1.5.2 和 OpenCode 1.19.6，再安装桌面依赖。若访问 GitHub 或 Debian 较慢，可指定镜像重试，示例版本按当前锁文件填写：

```sh
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ ELECTRON_CUSTOM_DIR=33.4.11 \
  OPENCODE_REGISTRY=https://registry.npmmirror.com DEBIAN_MIRROR=mirrors.tuna.tsinghua.edu.cn bash examples/collaboration/desktops.sh up
```

1. 运行 `bash examples/collaboration/desktops.sh open`，在本机并排打开两个独立窗口。也可使用[双桌面网页](http://127.0.0.1:16081/pair.html)，按终端输出分别登录 `alice` 和 `bob`。点「单独打开」在当前页放大选中的桌面，点「返回双桌面」恢复并排显示。切换时两边保持连接。
2. 工作台自动打开 Alice 的 `/workspace/orders` 和 Bob 的 `/workspace/checkout`。两边自动打开 `build.yaml` 和 Agent 面板。在两边的「设置 → Axcor Agent」填写各自的 OpenAI 兼容模型地址、模型名和可选密钥，点击「测试并保存」。建议用可从容器访问的 HTTPS 地址，容器里的 localhost 指向容器自身。测试和推理可能产生费用。
3. 在 Alice 的普通 Agent 输入框或顶栏 Magic Bar 输入「我准备修改 submit_task 接口，把 priority 改成必须使用关键字传参，帮我和 Bob 确认一下有没有影响。」按回车。检查预览中的 `bob · checkout / reviewer`、仅检索权限和可自动补充的接口名。输入「确认发送」并回车。
4. Bob 的接收服务检索调用，通过本容器私有 Unix 套接字请 Studio 调用刚保存的模型生成测试建议。等 Bob 的 Agent 对话出现 Alice 的待办，核对接口和调用位置，输入「让他先保留兼容，我们下个版本再迁移。」按回车，检查「保留兼容」和回复原文，再输入「确认发送」。收件箱约每十秒刷新一次。
5. Alice 的原对话会显示 Bob 的决定、建议和 `src/checkout.py:5`、`tests/test_checkout.py:5`。也可以问「Bob 回复了吗？」。从 Bob 反向输入「@alice 修改 submit_task() 影响哪些调用方？」并确认发送，预期使用 Alice 的模型生成建议，显示 `orders.py:1`。这种普通分析无需负责人确认。
6. 发起方在原工作流对话输入「生成评审摘要」或「生成兼容性测试清单」。摘要列出调用位置、版本和协作方建议，清单按负责人决定列出待测项。多条任务时加上卡片中的编号，例如「生成评审摘要 #1234abcd」。重启后先输入「查看协作结果」调出任务。

草稿仅从当前对话中已完成且有调用证据的任务生成，不调用模型、不执行测试，也不会自动发布。点击「复制草稿」会一并复制原问题、负责人原话（如有）和任务编号。向外分享前请核对权限和内容。

双桌面默认加宽 Agent 侧栏，配置模型后会显示可直接填入输入框的协作示例。全程可以使用对话框。每次确认前都可以输入「取消」。需要手动补充时，回复「接口是 submit_task」并确认发送。多条待办时按提示加入编号，例如「回复 #1234abcd 保留兼容」。需要选其他工具或查看完整历史时，仍可打开「Agent 协作」。

### 操作桌面

- **独立窗口**。运行 `bash examples/collaboration/desktops.sh open alice` 或 `bash examples/collaboration/desktops.sh open bob` 只打开其中一侧。首次运行 `open` 时如缺少本机 Electron 会自动安装，可在命令前加上前文的 `ELECTRON_MIRROR` 和 `ELECTRON_CUSTOM_DIR`。窗口只连接对应的本机回环端口，直接使用该桌面保存的密码。关闭本机窗口不会停止容器内的 Studio。
- **浏览器登录**。如果浏览器拦截了嵌入页面的登录提示，先分别打开 [Alice](http://127.0.0.1:16081/index.html?resize=scale) 和 [Bob](http://127.0.0.1:16082/index.html?resize=scale) 登录，再刷新双桌面。多次未登录的请求可能触发 KasmVNC 临时限制。遇到空白页时请稍后使用独立窗口打开。
- **窗口和终端**。点击 Studio 右上角「−」回到 XFCE 桌面，点击顶部任务栏恢复窗口。应用菜单中可以打开终端、Thunar 文件管理器和 OpenCode。直接关闭 Studio 会结束该示例容器，用 `desktops.sh start` 恢复。
- **中文输入**。在远程输入框按 `Ctrl + 空格` 切换 Fcitx5 拼音，输入 `nihao` 后按空格选词。若快捷键被 Mac 拦截，可从桌面输入法图标切换。
- **剪贴板**。独立窗口默认关闭自动同步。展开 KasmVNC 侧栏，在 Clipboard 中用 `⌘ + V` 粘贴中文，点回 Studio 后按 `Ctrl + V`。浏览器允许剪贴板访问后，也可以直接在远程窗口按 `Ctrl + V` 粘贴。只在可信会话中开启自动同步，避免复制敏感内容。升级后旧页面请用 `⌘ + Shift + R` 强制刷新。
- **传文件**。把文件拖入 Mac 上的 `.runtime/desktops/alice-files/` 或 `.runtime/desktops/bob-files/`。对应桌面的「交换文件」直接映射该目录，反向操作也生效。删除或覆盖文件也会同步。两个目录相互独立，不在协作检索范围中。
- **Agent CLI**。从应用菜单打开 OpenCode，或在终端进入 `/workspace/orders` 或 `/workspace/checkout` 后运行 `opencode`。OpenCode 使用自己的提供商配置，首次使用时按其提示登录。示例不将 Studio 的 API 密钥导出给 CLI。两者共享容器内的用户权限，只运行可信命令。

### 模型和生命周期

调用位置由 Python 语法树确定。生成测试建议时，接收方 Studio 当前保存的模型只收到接口名和获授权的调用摘要。缺少模型、超时或响应不完整时保留证据并阻塞，检查接收方设置后重新发起任务。

明确点名和常用回复可直接生成本地预览。其他说法走 Studio 的普通模型对话，例如「这次 submit_task() 变更需要征求 Bob 的意见」。模型可以建议协作和兼容决定，实际效果取决于其工具调用能力。收件人取自已配对的联系人，发送问题和回复都需本人确认。不要在对话中粘贴密钥。

```sh
bash examples/collaboration/desktops.sh build # 只构建镜像，保留当前会话
bash examples/collaboration/desktops.sh start # 使用已有镜像启动，不重新构建
bash examples/collaboration/desktops.sh info  # 重看地址和密码
bash examples/collaboration/desktops.sh ps    # 检查状态
bash examples/collaboration/desktops.sh logs  # 查看日志
bash examples/collaboration/desktops.sh down  # 关闭两边，保留数据
```

从旧版升级前保存未落盘的修改，执行 `up` 会重建容器并沿用原来的身份、密码和模型文件。构建后可运行 `sh tests/collaboration-clipboard.sh` 在无外部网络的临时容器里验证独立窗口登录、单屏与双屏切换、中文粘贴和未登录访问拦截。

双桌面单独使用 `.runtime/desktops/` 保存身份、项目、队列、KasmVNC 密码、文件交换目录及 Studio 配置（含可选明文 API 密钥）。再次 up 会复用它们。请勿分享或提交此目录。KasmVNC 在本机回环端口使用 HTTP Basic 认证，未加密桌面流量。只在可信单用户机器上使用，勿转发端口。容器内 Electron 使用 `--no-sandbox`，以非 root 用户运行，勿打开不可信项目或网页。

## v2 双向配对演示

准备 Docker Compose、Python 3.10+ 和 OpenSSL，在 macOS 或 Linux 上用普通用户执行。脚本只为本地联调生成两套临时身份，并在两个方向上授予检索权限。Alice 和 Bob 各有独立网络、只读项目、私钥和可写队列。两个接收服务只向宿主机回环地址发布端口，Studio 作为发起方连接对方的服务。

```sh
PEERS="$(sh examples/collaboration/prepare-peers.sh)"
printf '%s\n' "$PEERS"
docker compose -p axcor-peers --env-file "$PEERS/compose.env" \
  -f examples/collaboration/docker-compose.peers.yml up -d --build
AXCOR_COLLABORATION_HOME="$PEERS/alice" npm start
```

1. 打开上面输出的临时目录下的 `orders` 工作区，选中 `build.yaml`。按 Cmd/Ctrl + L，点击「Agent 协作」。不要把整个临时目录当成工作区。
2. 选择 `bob · reviewer / checkout`，提问「修改 submit_task() 会影响哪些调用方？」。保持默认检索权限，创建任务、生成快照、核对身份与范围、一次确认并发送。
3. 可以关闭协作面板，等协作图标出现结果提示再打开。预期收到 `src/checkout.py:5` 和 `tests/test_checkout.py:5`。试着申请读取匹配行，默认会收到拒绝提示。
4. 退出 Studio，使用 `AXCOR_COLLABORATION_HOME="$PEERS/bob" npm start` 启动 Bob 的工作台。打开 `$PEERS/checkout` 中的 `build.yaml`，向 Alice 的 `author / orders` 询问相同问题，应只收到 `orders.py:1`。

默认端口是 18711 和 18712。端口冲突时在运行准备脚本前设置 `AXCOR_ALICE_PORT` 和 `AXCOR_BOB_PORT`。保留本次输出的 `PEERS` 路径，重新运行脚本会生成新的身份。

### 单机体验自动追问与负责人确认

1. Alice 在 `orders/build.yaml` 选择 Bob，提问「我要修改 submit_task 接口，帮我和 bob 确认兼容性」。核对「负责人确认」和快照预览中的「可自动补充 · submit_task」。一次确认并发送，等到「待 bob 确认」后退出 Alice 的工作台。保持两个容器运行。
2. 用 `AXCOR_COLLABORATION_HOME="$PEERS/bob" npm start` 打开 Bob 的工作台和 `$PEERS/checkout` 工作区。在「Agent → Agent 协作 → 待我确认」核对两个调用位置，选「保留兼容」，填写「旧参数请保留到下一次发布」并发送决定。
3. 退出 Bob 的工作台，使用 `AXCOR_COLLABORATION_HOME="$PEERS/alice" npm start` 打开原来的 `orders` 工作区。回到「最近任务」，检查 Bob 的回复、下一步建议及两处调用证据。

也可以让两个隔离的 Electron 配置同时运行这条流程。以下自动化命令仅用于本节脚本创建的本机临时身份。每次运行测试前按[工程约定](../../docs/agents/engineering.md)安装并检查 Electron。

```sh
AXCOR_E2E_PEERS_ROOT="$PEERS" npm run test:e2e -- \
  tests/e2e/collaboration-peers.spec.ts --grep 'two workbenches' --workers=1
```

要验证待办能跨服务重启恢复，先让两个项目各发起一次负责人确认。重启后，测试分别用对方的临时身份提交保留兼容和协同迁移，并核对回复前后的证据。演示期间只运行一组此类测试。

```sh
node --import tsx tests/collaboration-containers.ts "$PEERS" --request-decisions
docker compose -p axcor-peers --env-file "$PEERS/compose.env" \
  -f examples/collaboration/docker-compose.peers.yml restart
node --import tsx tests/collaboration-containers.ts "$PEERS" --answer-decisions
```

### 验证双向收发和清理

要重复验证双向收发和持久化，按[工程约定](../../docs/agents/engineering.md)准备 Electron，在接收服务启动后运行以下命令。第二次仅查询原任务，不重新提交。

```sh
node --import tsx tests/collaboration-containers.ts "$PEERS"
docker compose -p axcor-peers --env-file "$PEERS/compose.env" \
  -f examples/collaboration/docker-compose.peers.yml restart
node --import tsx tests/collaboration-containers.ts "$PEERS" --verify-stored
```

结束演示后停止两套服务。临时目录包含本地密钥、任务和队列，不应分享或提交。确认已结束演示后可删除该目录。

```sh
docker compose -p axcor-peers --env-file "$PEERS/compose.env" \
  -f examples/collaboration/docker-compose.peers.yml down
```

## v1 本机转发演示

未设置 `AXCOR_COLLABORATION_HOME` 时，可在本机体验不带身份认证的同步演示。

```bash
docker compose -f examples/collaboration/docker-compose.yml up --build -d
```

在 Studio 打开本地工作区中的 YAML 工作流，按 Cmd/Ctrl + L，点击「Agent 协作」。保留 ID `collaborator-agent` 和地址 `http://127.0.0.1:8710`，输入「修改 submit_task() 的参数会影响哪些调用方？」。勾选「允许检索后读取匹配行」，创建任务，生成快照并检查清单，最后点击「一次确认并发送」。

- `requester-agent` 模拟发起端，只向内部固定地址转发协作请求。它没有项目挂载或模型配置。Studio 负责用户授权与本地存储。
- `collaborator-agent` 从只读示例项目的白名单文件中查找调用。它应返回 `src/checkout.py:5` 和 `tests/test_checkout.py:5`。展开调用位置可核对文件内容哈希。一个调用使用关键字参数，另一个使用两个位置参数。仅授权检索时不返回参数数量。
- 试试提问「修改 unknown_api() 有什么影响？」。没有匹配项时任务显示阻塞。对方无法仅凭未检索到证据断定没有影响。

结束演示后在仓库根目录停止这两个容器。若更改了 Compose 项目名或配置文件，停止时请沿用相同参数。

```bash
docker compose -f examples/collaboration/docker-compose.yml down
```

## 换成协作方自己的项目

仅在可信本机网络中使用。示例将请求端口绑定到回环地址。Agent ID 只做路由与范围核对，不能验证调用者身份。同机能访问端口的进程也能提交请求。不要将端口发布到公网或在未配置身份认证的多人环境处理私有代码。

1. 将协作方的 `./example:/project:ro` 替换为经授权的项目或其专用只读副本。只挂载必要目录，不要挂载个人主目录、Docker Socket 或凭据。
2. 指定 `COLLABORATOR_PROJECT_ID`、`COLLABORATOR_AGENT_ID` 和 `COLLABORATOR_ALLOWED_REQUESTER`。Studio 示例的请求方 ID 为 `requester-agent`。用 `COLLABORATOR_FILES` 配置最多 64 个精确的项目相对路径，例如 `["src/client.py","tests/test_client.py"]`。将 `COLLABORATOR_ALLOW_READ` 设为 `0` 可在接收端禁止返回参数数量。
3. 重新启动服务。问题中明确写一个接口名，例如 `submit_task()` 或 `client.submit_task()`，也可用一对反引号标记名字。请求不能指定协作方的文件列表。任务只发送问题、协作范围和快照清单，接收方不读取发起方的工作流正文。

检索支持有效的 UTF-8 Python 源文件，每个文件最多 256 KiB，拒绝链接与隐藏路径。程序解析语法树，不导入项目或执行测试。最多返回 20 条匹配。短名称可能跨模块重名，动态派发、别名和跨文件绑定需要人工确认。哈希标识检索时的文件字节。源文件、参数值与鉴权信息不作为证据返回。

## 选用协作方独立模型

显式加载第二个 Compose 文件后，协作容器会增加模型网络。示例使用 Docker Desktop 宿主机上运行的 OpenAI 兼容服务，按实际服务修改模型名和地址。默认配置的内部网络没有这个出站通道。

```bash
export COLLABORATOR_MODEL_BASE_URL=http://host.docker.internal:18711/v1
export COLLABORATOR_MODEL=default_model
docker compose -f examples/collaboration/docker-compose.yml -f examples/collaboration/docker-compose.model.yml up --build -d
```

模型仅接收接口标识和从授权调用点提取的摘要，用于建议一项兼容性测试。模型不能选择文件、调用工具或修改检索事实。服务不复用 Studio 的模型设置。若服务需要认证，请使用可信 HTTPS 地址和本地 Compose override，将只读密钥作为 secret 挂载到协作容器，并设置 `COLLABORATOR_API_KEY_FILE` 指向容器内文件。不得把密钥写入仓库、问题或 URL。使用外部模型前请确认这些摘要可以发送，并留意模型费用。模型调用失败时保留命中的证据并提示检查模型配置。

```bash
docker compose -f examples/collaboration/docker-compose.yml -f examples/collaboration/docker-compose.model.yml down
```

## 运行桌面验收

按[工程约定](../../docs/agents/engineering.md)安装并检查 Electron 后，可用以下命令在示例容器运行期间验收。省略 `AXCOR_E2E_COLLABORATION_PORT` 时，测试启动独立的本地 Python 进程，无需 Docker 或模型。端口冲突时设置 `AXCOR_COLLABORATION_PORT` 启动 Compose，测试时指定对应端口。

```bash
AXCOR_E2E_COLLABORATION_PORT=8710 npm run test:e2e -- tests/e2e/collaboration.spec.ts
```
