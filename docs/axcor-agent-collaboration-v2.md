# 跨用户 Agent 配对与异步任务

两位同事可以让各自的 Agent 代表一个用户、一个项目协作。示例中 Alice 从订单工作流发起接口变更分析，Bob 只开放结账项目中指定的 Python 文件。身份由双方核对的公开身份卡和 TLS 私钥共同确定。用户 ID 是双方确认的名称，没有接入企业账号目录。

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
