# 跨用户 Agent 配对与异步任务

两位同事可以让各自的 Agent 代表一个用户、一个项目协作。示例中 Alice 从订单工作流发起接口变更分析，Bob 只开放结账项目中指定的 Python 文件。身份由双方核对的公开身份卡和 TLS 私钥共同确定。用户 ID 是双方确认的名称，没有接入企业账号目录。

只用一台电脑体验完整流程时，先看[双容器配对演示](../examples/collaboration/README.md#v2-双向配对演示)。以下步骤用于两台独立设备。

## 配对

在两台机器上分别安装 Python 3.10+ 和 OpenSSL 命令行工具。在仓库根目录执行命令。每个身份使用独立的、尚不存在的目录，放在工作区和同步盘之外。使用独立的系统账户或隔离的运行环境，避免同一用户下其他程序读取密钥。

Alice 只需要发起任务。

```sh
python3 -IB remote/collaboration_identity.py --home "$HOME/.axcor-alice" init \
  --user alice --agent author --project orders
```

Bob 需要接收任务。将 `bob.example.org` 换成 Alice 可直连的域名或 IP。单机联调可以换成 `127.0.0.1`。证书包含该主机名，端口也是身份卡的一部分。

```sh
python3 -IB remote/collaboration_identity.py --home "$HOME/.axcor-bob" init \
  --user bob --agent reviewer --project checkout --endpoint https://bob.example.org:8710
```

每条命令会输出一个 64 位十六进制指纹。双方**只交换各自的 `identity.json`**，通过已核验的独立渠道核对用户、Agent、项目、地址和完整指纹。指纹覆盖以上字段和证书。可用 `python3 -IB remote/collaboration_identity.py --home "$HOME/.axcor-bob" show` 重新查看。私钥 `identity.key` 和本地授权校验密钥 `approval.key` 不得交给对方。不要分享整个目录。

Alice 将 Bob 的公开文件另存为 `bob.json`，把下面的 `BOB_PIN` 换成从 Bob 处核对的指纹。

```sh
python3 -IB remote/collaboration_identity.py --home "$HOME/.axcor-alice" connect bob.json --pin BOB_PIN
```

Bob 将 Alice 的公开文件另存为 `alice.json`，用 Alice 的指纹批准她检索本项目。

```sh
python3 -IB remote/collaboration_identity.py --home "$HOME/.axcor-bob" allow alice.json --pin ALICE_PIN
```

- `connect` 只添加出站联系人。`allow` 只授予入站检索权限。允许读取匹配行的参数摘要时，在 `allow` 后增加 `--read`。重新执行不带 `--read` 的命令可收回读取权限。
- Bob 用 `revoke --pin ALICE_PIN` 撤销入站授权。Alice 用 `forget --pin BOB_PIN` 移除联系人。两个命令均需使用各自的 `--home`。
- 每个身份独立生成签发证书，签发私钥仅在初始化期间使用，完成后自动移除。身份卡包含公开证书链，无需向系统证书库导入证书。
- 终端证书有效期为 365 天。更换身份、密钥或服务地址时，先撤销旧授权，在新目录生成新身份并重新配对。旧任务不能自动迁移到新身份。
- 只向可信同事开放最小范围。授权针对整个指定项目文件白名单，不能把同一个身份目录或队列跨项目复用。私钥丢失时应通知已配对方立即撤销。

认证使用 [Python TLS 客户端证书验证](https://docs.python.org/3/library/ssl.html#ssl.CERT_REQUIRED)和 [Node TLS 主机名校验](https://nodejs.org/api/tls.html#tlscheckserveridentityhostname-cert)，并额外核对联系人证书。部署时保留端到端双向 TLS，反向代理只能透传 TCP。

## 在 Bob 的项目侧运行接收服务

接收服务需要 macOS 或 Linux、Python 3.10+、SQLite 和可写的独立状态目录。以下示例使用仓库内的只读样例。换成实际项目时，逐个列出允许检索的文件，按需设置 `COLLABORATOR_ALLOW_READ=1`。Bob 的授权文件和服务配置都允许读取时，Alice 才能请求参数摘要。

```sh
AXCOR_COLLABORATION_HOME="$HOME/.axcor-bob" \
AXCOR_COLLABORATION_STATE="$HOME/.axcor-bob-queue" \
COLLABORATOR_BIND=0.0.0.0 COLLABORATOR_AGENT_PORT=8710 \
COLLABORATOR_PROJECT_ID=checkout \
COLLABORATOR_PROJECT_ROOT="$PWD/examples/collaboration/example" \
COLLABORATOR_FILES='["src/checkout.py","tests/test_checkout.py"]' \
python3 -IB remote/collaboration_agent.py
```

跨机器部署时，限制防火墙来源，在私有网络内提供直连服务。仅本机使用时把 `COLLABORATOR_BIND` 设为 `127.0.0.1`。设置身份或状态变量后，只提供 v2 双向 TLS 入口，配置缺失时启动失败。v1 的 `COLLABORATOR_LOCAL_DEMO=1` 只用于隔离的演示网络。

## 在 Bob 的工作台处理项目待办

保持接收服务运行，确保 Bob 的本机也能访问自己身份卡中的 HTTPS 地址。在 Bob 的电脑使用同一身份目录启动 Studio。

```sh
AXCOR_COLLABORATION_HOME="$HOME/.axcor-bob" npm start
```

1. 打开本地工作区。顶栏「Agent」显示待确认数量，点击「Agent 协作」进入「待我确认」。收件箱属于当前身份卡绑定的项目，无需打开文件或配置反向联系人。同一身份在不同本地工作区看到同一个收件箱。
2. 核对收件项目、发起身份、接口名、变更类别和相关调用位置。变更类别从提问中的关键词推断，仅供参考。信息不足时选择「暂不确认」。
3. 选择「保留兼容」或「协同迁移」时可补充一句要求，例如「旧参数保留到下次发布」。点击「发送决定」后发起人可见这条回复，不会自动修改代码或批准上线。不要填写凭据、私有路径或与任务无关的信息。
4. 收件箱约每十秒刷新一次，也可手动刷新。决定只对这个任务版本有效。对方已取消、任务到期或另一台设备已回复时，刷新待办核对最新状态。断线时不会自动代替你做决定。

## 在 Alice 的工作台发起任务

按[开发环境说明](../README.md)准备工作台，再从仓库根目录启动。环境变量使用绝对路径。每个进程使用一个身份，支持添加多位协作方。

```sh
AXCOR_COLLABORATION_HOME="$HOME/.axcor-alice" npm start
```

1. 打开独立的本地工作区和一个已保存的 YAML 工作流。按 Cmd/Ctrl + L，点击顶部的「Agent 协作」。
2. 选择 Bob 的 `reviewer / checkout`，先保持默认检索权限。普通问题默认「按需追问」。输入「我要修改 submit_task 接口，帮我和 bob 确认兼容性」时，界面会根据关键词预选「负责人确认」。预选可以手动覆盖，任务只发给已选联系人。只需原版 v2 行为时，选择「只分析」。
3. 创建协作任务并生成受控证据快照。展开「核对身份指纹」和「查看清单」，确认双方身份、项目、范围、期限和待自动补充的接口名。问题会原样发送，请勿输入凭据或敏感数据。若候选不符合预期，重新创建任务并在问题里写明 `submit_task()` 这样的调用名。
4. 点击「一次确认并发送」。受理后可以关闭协作面板。工作台在分析时每两秒、等待回复时约每八秒检查任务，连接中断时逐步延长到最多一分钟。切换工作区会停止原工作区的刷新，返回后恢复。关闭工作台不影响已受理的远程任务。发起方的自动补充在工作台运行并打开相应工作区时进行。
5. 从「最近任务」查看结果，也可以手动刷新、取消任务。示例预期返回 `src/checkout.py:5` 和 `tests/test_checkout.py:5`。对方仅授权检索时，勾选读取会被拒绝。新建仅检索的任务可恢复操作。

双方均需发起任务时，Alice 也要在初始化时指定自己的 HTTPS 地址并单独启动接收服务。交换另一方向的授权时，由 Bob 执行 `connect`、Alice 执行 `allow`。每个方向都能独立撤销。

### 试用时可核对的结果

| 发起方式                                                               | 接力过程                                                                | 完成条件                                                                   |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 「按需追问」提问「修改 submit_task() 会影响哪些调用？」                | Bob 的 Agent 直接查到调用                                               | Alice 收到调用位置和建议。Bob 没有待办。                                   |
| 「负责人确认」提问「我要修改 submit_task 接口，帮我和 bob 确认兼容性」 | Alice 的 Agent 使用预览过的名称回答追问，Bob 在「待我确认」处理一个决定 | 结果分别显示自动补充的名称、Bob 的选择和原话、下一步建议以及原始调用证据。 |
| 未指定接口且快照没有有效候选                                           | Alice 看见「待我补充」，可填写 `submit_task`，也可选「无法补充」        | 一次补充后重新检索。放弃或再次未命中时任务受阻，Bob 不会收到无证据的待办。 |
| Bob 选择「暂不确认」或 Alice 取消                                      | 双方无需重复回复                                                        | 暂不确认时保留证据并标为受阻，取消后不再接收新决定。两者都不表示同意。     |

这条路径仅覆盖 Python 接口变更。提问类型和自动补充由固定规则判断，模型只可选地参与测试建议生成。回复是项目身份给出的兼容要求，不能授权代码执行、代码合并或发布。确认期间保存的是分析当时的调用位置和文件哈希，若代码已变更，应重新分析。

试用时可从本地 `.axcor/collaboration/tasks/<任务 ID>/task.json` 查看 `followUps`。按问题 ID 计数，区分 `suggest` 自动补充、`provide` 人工补充和接收方决定。用同一个问题的 `askedAt` 到 `answer.at` 估算等待时间。补记双方实际操作分钟数和额外沟通次数，与同类接口变更的原流程比较。未回复、拒绝、取消和失败单列，等待时长不能直接算作节省的人力。

## v2 任务资源

一次授权对应一个固定任务 ID。以 `/v2/collaboration/tasks` 为根路径，使用 UTF-8 JSON，提交请求最多 64 KiB。采用 [HTTP 202 受理语义](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.3.3)和[异步状态查询](https://learn.microsoft.com/en-us/azure/architecture/patterns/asynchronous-request-reply)。

| 操作                                      | 约定                                                                                                                                          |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /v2/collaboration/tasks`            | 首次写入返回 `202 queued`、相对 `Location` 和 `Retry-After: 2`。同一发送者、同一 ID 和相同请求字节返回 `200` 及当前状态。更换内容返回 `409`。 |
| `GET /v2/collaboration/tasks/{taskId}`    | 查询自己的任务。未找到或属于其他身份时返回 `404`。                                                                                            |
| `DELETE /v2/collaboration/tasks/{taskId}` | 取消排队、执行或等待回复的任务。重复取消和已结束的任务都返回最终状态。已发出的模型调用可能继续执行，迟到的结果不会发布。                      |

请求由 `protocolVersion: 2`、`task` 和 `snapshot` 组成。`task` 只接受 ID、双方身份、接口影响分析类型、问题、交付物、工具范围和可选的 `interaction`。`snapshot` 只含 `manifestHash` 和 `expiresAt`。响应绑定双方身份、`taskId`、原始请求体的 SHA-256 `requestHash` 和单调递增的 `revision`。状态由 `queued` 进入 `running`，最终为 `completed`、`blocked`、`failed` 或 `cancelled`。完成后可读取结论和证据。可运行的请求示例见[协议集成测试](../tests/collaboration-server.test.ts)。

- 身份未授权时 TLS 握手失败。身份声明、工具或可见范围不符返回 `403`，过期或有效期超过 14 天返回 `410`，队列已满返回 `429`。重复提交不会扩展授权期限。
- 任务完整记录和受控快照仍在发起方工作区。接收端 SQLite 保留身份指纹、请求哈希、必要的检索参数、执行状态及结果，按快照到期时间清理。接收端不保存问题原文和发起方文件。过期清理最迟在下次队列维护时执行，空闲时每分钟检查一次。
- 每个身份独占一个状态目录。一个工作线程按顺序处理，最多同时受理 64 个待办、保留 4096 条记录。重启恢复队列，被中断的分析最多自动重跑一次，可能产生第二次模型调用。每次执行和返回结果前都会核对授权。服务或密钥丢失时不要把旧队列直接交给其他身份。

## 接口追问与负责人确认

先升级接收服务再启用追问。服务启动时为原 v2 队列添加可空的 `dialogue` 列。省略 `task.interaction` 沿用原流程。旧服务会拒绝新增字段，需要用原模式重新发起。

- `clarify` 在缺少接口名或授权文件中未命中调用时，向发起方询问一次接口名。只能回复 Python 标识符或点分名称，最多 128 个字符。重新检索仍无证据就停止。
- `confirm_compatibility` 包含上述追问。分析成功并找到调用位置后，再向接收项目的负责人询问一次兼容策略。等待时保留分析和证据，确认时直接返回原有证据及独立的决定，无需重新调用模型。没有证据不会请求确认。
- 等待回复为 `waiting_human`，不占用分析线程，仍占一个待办名额。`followUps` 按序记录问题 ID、版本、种类、原因、可选接口名、提问时间及已提交的答案。接收端保存这些结构化字段和负责人主动填写的说明，随任务到期清理。取消时清除待办。双方都可以选择 `decline`，此时任务为 `blocked`。

接收方使用自己身份卡对应的客户端证书访问自己的接收服务。该证书只能处理收件箱。发起方证书只能操作本人的任务。接收服务每次读取和回复时重新核对发起方的项目授权。

| 操作                                            | 规则                                                                                                       |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `POST /v2/collaboration/tasks/{taskId}/answers` | 发起方用 `suggest` 自动补充或 `provide` 手动填写。                                                         |
| `GET /v2/collaboration/inbox`                   | 接收方查看待确认的接口变更、发起身份、过期时间、证据数和最多三个调用位置。                                 |
| `POST /v2/collaboration/inbox/{taskId}/answers` | 接收方用 `keep` 要求保留兼容，或 `migrate` 表示可以协调迁移。可附一行最多 500 字的说明，回复对发起方可见。 |

回复携带 `requestHash`、提问时的 `revision`、`questionId`、`choice` 和 `text`。接收方还需附发起方指纹 `requester`，拒绝时 `text` 为空。相同回复幂等，过期或找不到返回 `404`，冲突和已取消返回 `409`。回复不能改变项目、文件、工具或有效期。可运行的示例见[双向认证追问测试](../tests/collaboration-followup.test.ts)。

## 发起方的恢复规则

Studio 主进程使用 `AXCOR_COLLABORATION_HOME` 下的身份和联系人，按指纹查找固定地址。工作区中的地址和任务文件不能指定私钥或覆盖联系人的服务地址。配置身份后不再允许无认证发送。完整本地任务和事件仍保存在 `.axcor/collaboration/`。工作区文件未加密，使用不同系统账户时也应隔离工作区权限。

- 确认前不发送。确认后用独立本地密钥对原始请求、工作区、快照、状态版本和取消意图生成校验值。修改已批准的问题或工具后无法沿用旧授权。
- 开启追问时，预览中可以出现一个待自动补充的接口名，例如问题中的「修改 submit_task 接口」，或受控快照 YAML 顶层单值 `interface: submit_task`。仅在收到匹配的追问后发送预览过的名称。已有调用语法、多个候选、嵌套字段或解析失败时不从快照猜测。文件正文和路径不会随回答发送。
- 追问方式、候选、已收到的问题与待发送的回复也绑定本次授权。回复前重新核实快照。重启后只会重试已保存的同一答案，取消请求优先。等待负责人期间仍可关闭面板，结果返回后保留同一份证据。
- 发起方重看带追问的记录时，会用自己的 `approval.key` 校验已保存的任务、回复、证据和结论。对方离线或联系人已移除时仍可读取。某条记录不匹配时，该任务显示为失败并隐藏回复和证据，原始文件不变。此校验用于发现本地记录变化，不提供文件加密，也不能证明某个自然人亲自签署了回复。
- 收不到提交回执时，先按原 ID 查询。仅在从未收到受理回执且接收方返回 `404` 时，重新核对快照并补发完全相同的请求。已收到回执的任务丢失时标为过期，需要重新创建。
- 离线时请求取消会在本地记录取消意图。下次连接时只尝试取消，收到接收方结果后再显示最终状态。若任务已先完成，展示已完成结果。
- 仅接收匹配双方身份、任务 ID、请求摘要、状态版本和证据项目的结果。使用其他身份打开工作区时，Studio 不显示原身份的 v2 任务。
