# P0 Docker 协作 Agent 夹具

该夹具启动两个隔离容器，模拟两个用户的 Agent。桌面端作为请求方，远程地址配置为 `http://127.0.0.1:8710` 即可访问 `collaborator-agent`。

```bash
docker compose -f docker/collaboration/docker-compose.yml up --build
```

容器使用只读根文件系统、临时 `/tmp` 和 `no-new-privileges`。夹具只返回基于任务摘要和受控快照 manifest 的示例事实，不读取桌面端工作区，也不挂载 Docker socket。
