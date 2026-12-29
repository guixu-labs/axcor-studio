# 让两个 Agent 检查 Python 接口变更

在仓库根目录启动示例。默认只使用 Python 语法分析，无需模型账号。实际跨设备部署请按[身份配对和授权指南](../../docs/axcor-agent-collaboration-v2.md)各自生成身份。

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
