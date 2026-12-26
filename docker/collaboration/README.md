# 让两个 Agent 检查 Python 接口变更

在仓库根目录启动示例。默认只使用 Python 语法分析，无需模型账号。

```bash
docker compose -f docker/collaboration/docker-compose.yml up --build -d
```

在 Studio 打开本地工作区中的 YAML 工作流，按 Cmd/Ctrl + L，点击「Agent 协作」。保留 ID `collaborator-agent` 和地址 `http://127.0.0.1:8710`，输入「修改 submit_task() 的参数会影响哪些调用方？」。勾选「允许检索后读取匹配行」，创建任务，生成快照并检查清单，最后点击「一次确认并发送」。

- `requester-agent` 模拟发起端，只向内部固定地址转发协作请求。它没有项目挂载或模型配置。Studio 负责用户授权与本地存储。
- `collaborator-agent` 从只读示例项目的白名单文件中查找调用。它应返回 `src/checkout.py:5` 和 `tests/test_checkout.py:5`。展开调用位置可核对文件内容哈希。一个调用使用关键字参数，另一个使用两个位置参数。仅授权检索时不返回参数数量。
- 试试提问「修改 unknown_api() 有什么影响？」。没有匹配项时任务显示阻塞。对方无法仅凭未检索到证据断定没有影响。

结束演示后在仓库根目录停止这两个容器。若更改了 Compose 项目名或配置文件，停止时请沿用相同参数。

```bash
docker compose -f docker/collaboration/docker-compose.yml down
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
docker compose -f docker/collaboration/docker-compose.yml -f docker/collaboration/docker-compose.model.yml up --build -d
```

模型仅接收接口标识和从授权调用点提取的摘要，用于建议一项兼容性测试。模型不能选择文件、调用工具或修改检索事实。服务不复用 Studio 的模型设置。若服务需要认证，请使用可信 HTTPS 地址和本地 Compose override，将只读密钥作为 secret 挂载到协作容器，并设置 `COLLABORATOR_API_KEY_FILE` 指向容器内文件。不得把密钥写入仓库、问题或 URL。使用外部模型前请确认这些摘要可以发送，并留意模型费用。模型调用失败时保留命中的证据并提示检查模型配置。

```bash
docker compose -f docker/collaboration/docker-compose.yml -f docker/collaboration/docker-compose.model.yml down
```

## 运行桌面验收

按[工程约定](../../docs/agents/engineering.md)安装并检查 Electron 后，可用以下命令在示例容器运行期间验收。省略 `AXCOR_E2E_COLLABORATION_PORT` 时，测试启动独立的本地 Python 进程，无需 Docker 或模型。端口冲突时设置 `AXCOR_COLLABORATION_PORT` 启动 Compose，测试时指定对应端口。

```bash
AXCOR_E2E_COLLABORATION_PORT=8710 npm run test:e2e -- tests/e2e/collaboration.spec.ts
```
