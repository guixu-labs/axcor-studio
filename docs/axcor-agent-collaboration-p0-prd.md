# Axcor Studio P0 PRD：协作任务与证据闭环

> 关联文档：[协作式工作流开发产品文档](axcor-agent-collaboration-capabilities.md)  
> 文档状态：P0 产品需求与实现设计讨论稿  
> 目标：降低工作流开发中的上下文搬运、重复确认、等待响应和交接返工

## 1. P0 决策摘要

P0 交付一条可回放、可衡量、可人工接管的协作闭环：

1. 用户从当前工作流、运行记录或 Agent 侧栏发起协作任务
2. Axcor 自动带入项目、工作流、分支、Commit、运行和相关路径
3. 用户选择协作 Agent 和期望交付物
4. Axcor 发送最小研发上下文包
5. 协作 Agent 返回带证据的事实、推断、建议或冲突
6. Axcor 将结果展示在任务详情中
7. 用户确认后生成影响清单、测试任务或 Review 检查项
8. 任务记录沟通耗时、追问轮次、证据和最终结果

P0 首选场景是“接口变更影响分析”。需求澄清、测试失败归因和发布检查在 P1 使用同一任务模型扩展。

### 已确认的 P0 约束

- 使用独立的第二个 Agent 配置
- 优先通过远程 HTTP Adapter 在不同 Docker 容器中模拟协作
- 任务范围采用一次发送前确认，范围扩大时重新确认
- 允许保存受控证据快照
- 任务主记录保存在发起者工作区本地

## 2. 用户和使用场景

| 用户         | 触发时机               | 期望结果                         |
| ------------ | ---------------------- | -------------------------------- |
| 工作流开发者 | 修改接口、节点或参数后 | 获得受影响模块和测试的清单       |
| 架构师       | 收到跨项目设计问题     | 只处理经过整理的问题和最小上下文 |
| 测试工程师   | 需要判断回归范围       | 获得版本、输入和复现条件         |
| 项目负责人   | 出现冲突或高风险变更   | 只处理需要人工决定的事项         |

### 用户故事

- 作为工作流开发者，我可以从当前工作流直接发起接口影响分析，不需要复制项目、分支和 Commit 信息
- 作为 Agent 所有者，我可以看到对方请求了哪些项目事实和数据分类，再决定是否允许处理
- 作为接收 Agent，我可以按结构化问题回答，并引用文件、Commit、运行或测试证据
- 作为开发者，我可以区分已确认事实、模型推断、冲突和待确认事项
- 作为项目负责人，我可以在一个决策卡片中批准、拒绝、转派或要求补充上下文
- 作为团队负责人，我可以比较协作前后的沟通时间、追问次数和返工率

## 3. 当前 Axcor 资产和复用边界

| 当前资产             | 位置                                           | P0 复用方式                        |
| -------------------- | ---------------------------------------------- | ---------------------------------- |
| Agent 会话和流式事件 | AgentSidebar、agentContext、shared/ideAgent.ts | 作为任务发起、状态订阅和结果流入口 |
| Agent 工具调用反馈   | AgentSidebar 的工具事件处理                    | 显示协作请求、响应、失败和重试     |
| 工作流、运行、版本   | shared/protocol.ts、RunDetail、RunHistory      | 自动填充任务上下文和证据引用       |
| 运行证据             | shared/runEvidence.ts、EvidencePanel           | 作为协作结论的证据来源             |
| 工作流版本和输入快照 | docs/design/domain.md、RunDetail               | 绑定结论的新鲜度和可复现范围       |
| 统一错误反馈         | WorkbenchErrorDialog                           | 复用权限、连接、超时和协议错误展示 |

P0 不新建独立的工作流、运行或实验存储模型。协作任务引用现有对象，并增加任务、参与者、结论和证据关系。

## 4. P0 端到端流程

```mermaid
sequenceDiagram
  participant D as Developer Agent
  participant A as Axcor
  participant C as Collaborator Agent
  participant H as Human owner
  participant R as Run and evidence

  D->>A: Create interface impact task
  A->>A: Fill workflow, branch, commit and run context
  A->>H: Show scope and requested data classes
  H-->>A: Approve or narrow scope
  A->>C: Send structured context package
  C-->>A: Return conclusions and evidence references
  A->>A: Classify facts, inferences, conflicts and pending items
  A->>D: Show task summary and next actions
  D->>A: Create compatibility validation
  A->>R: Run in isolated workspace
  R-->>A: Return run status and evidence
  A->>D: Link result to task and workflow change
```

### 主路径

1. 用户打开工作流或运行详情
2. 选择“请求协作”
3. 选择“接口影响分析”
4. Axcor 展示自动收集的项目、工作流、分支、Commit、运行和路径
5. 用户补充问题和期望交付物
6. 用户选择协作 Agent，查看数据分类和工具范围
7. 用户确认发送
8. 任务进入运行状态，用户可以离开页面
9. 结果回来后显示事实、推断、冲突、证据和下一步
10. 用户选择创建测试、创建 Review 检查项、补充上下文或结束任务

### P0 连接策略

P0 提供独立的第二个 Agent 配置，作为 Collaborator Agent。请求方和协作方使用不同的 Agent 配置、模型配置和运行环境。协作方优先运行在独立 Docker 容器中，使用受控的 HTTP Adapter 暴露结构化协作协议。

Docker 模拟环境至少包含两个服务。

- requester-agent，模拟发起者的本地 Agent
- collaborator-agent，模拟另一位用户的 Agent，只挂载自己的测试项目

两个容器通过私有网络通信，不共享宿主机目录，不使用 privileged 模式，不挂载 Docker socket。协作方默认只读，需要执行测试时使用容器内隔离目录。P0 使用固定配置和测试项目验证请求、响应、拒绝、补充上下文、冲突、超时和重试。真实跨用户发现和身份联邦留到 P1。

任务存储位于发起者工作区根目录的 .axcor/collaboration/，协作方容器只接收任务允许的上下文和受控快照。任务数据不依赖协作方容器的生命周期。

可运行的 Docker 夹具见 [examples/collaboration](../examples/collaboration/README.md)。

## 5. 功能需求

### FR-01 发起协作任务

用户可以从 Agent 侧栏、工作流编辑器、运行详情、运行记录列表和版本详情发起任务。

入口自动绑定当前可识别的工作空间、工作流、版本、分支、Commit、运行 ID 和路径。缺失信息要明确显示，不能用当前目录补写历史上下文。

### FR-02 任务模板

P0 提供接口影响分析模板，字段包括问题标题、变更对象、具体问题、期望交付物、相关项目、相关路径、分支、Commit、允许的数据分类、允许使用的工具、截止时间和预算。

用户可以编辑自动生成的上下文。系统显示哪些内容来自当前工作区，哪些内容是用户新增。

### FR-03 协作 Agent 选择

协作 Agent 条目显示名称、所有者、任务类型、项目和代码范围、数据分类、工具、在线状态、最近响应时间和可信等级。

P0 支持手动选择和固定配置。自动路由和组织级发现留到 P1。

### FR-04 最小上下文授权

发送前显示工作流和版本、代码路径、分支和 Commit、运行记录、数据分类、工具范围、结果可见范围和截止时间。

用户可以移除路径、缩小数据分类、禁止工具或改为只返回摘要。原始文件、图片和敏感字段默认不随任务发送。

P0 采用一次确认。用户在发送前确认完整的任务范围、数据分类、工具范围、结果可见范围和快照清单。确认后任务可以在该范围内持续运行，不对每个只读步骤重复弹窗。任何扩大范围、增加数据分类、增加工具、改变结果可见范围或新增快照路径的操作都必须创建新的授权确认。

### FR-05 结构化请求和响应

请求和响应支持创建任务、接受、拒绝、请求补充上下文、返回部分结果、订阅状态、取消、重试、传递证据、传递冲突和请求人工确认。

自然语言用于问题描述和结果摘要。任务状态和证据使用结构化对象。

### FR-06 任务状态

任务状态包括 draft、awaiting_approval、queued、running、waiting_human、blocked、completed、failed、cancelled、stale。

每次状态变化记录时间、操作者、原因和关联事件。

### FR-07 结论分层

| 类型           | 必填信息           | 默认后续动作       |
| -------------- | ------------------ | ------------------ |
| fact           | 来源和版本         | 允许引用           |
| inference      | 推理依据和置信度   | 等待验证或继续分析 |
| recommendation | 适用范围和风险     | 创建待办或审批     |
| conflict       | 冲突来源和版本     | 创建冲突卡片       |
| pending_human  | 需要决定的问题     | 路由负责人         |
| blocked        | 阻塞原因和恢复条件 | 补充上下文或重试   |

没有来源、版本或运行依据的内容不能标记为已验证事实。

### FR-08 证据引用

证据可以指向文件路径和摘要哈希、Commit 和分支、工作流版本、运行 ID、测试命令和输出、Issue、Review 或 ADR。P0 允许保存受控快照，快照不是整个工作区的复制品。

受控快照规则如下。

- 用户在一次授权中确认快照路径、文件数量上限、总大小上限、保存期限和可见范围
- 快照只包含任务所需的路径，默认排除 .git、凭据目录、密钥文件、构建缓存和系统目录
- 发送前执行敏感字段检测和脱敏，无法确认的敏感文件不发送
- 快照保存 manifest、文件路径、大小、摘要哈希、采集时间和脱敏状态
- 快照内容保存在任务的本地证据目录，不直接覆盖工作区文件
- 协作方只读取快照，不获得发起者工作区的任意路径访问
- 快照过期或任务删除时，按任务保留策略删除内容并保留最小审计记录

用户可以从结论跳转到证据。证据失效、分支变化或版本落后时，任务显示 stale 状态并要求重新验证。

### FR-09 影响清单和验证动作

任务完成后，用户可以创建受影响模块清单、兼容性测试任务、Code Review 检查项、隔离运行或负责人确认。

P0 只自动创建任务和验证请求。代码修改、合并、发布和外部发送沿用现有人工确认流程。

### FR-10 任务回放

任务详情提供事件时间线，包含创建和编辑请求、授权决策、请求发送、协作 Agent 响应、工具调用、结论、证据、冲突、人工决策、验证运行和最终状态。

原始 Agent 对话作为可展开内容，默认展示任务和证据摘要。

## 6. 数据对象

### CollaborationTask

```yaml
id: collab_...
type: interface_impact_analysis
status: running
title: 'AgentTask.submit v2 兼容性检查'
project_id: project_...
workflow_id: workflow_...
workflow_version:
  kind: commit
  commit: abc123
source:
  workspace_id: workspace_...
  branch: feature/task-v2
  run_id: run_...
  paths: [src/task, tests/task]
requester:
  principal_id: user:...
  agent_id: agent:...
collaborator:
  principal_id: user:...
  agent_id: agent:...
scope:
  data_classes: [source, test_result, architecture_decision]
  tools: [search, read, test]
  approval: single_dispatch_confirmation
  result_visibility: task_participants
snapshot:
  mode: controlled
  paths: [src/task, tests/task]
  max_files: 200
  max_bytes: 52428800
  retention_days: 14
  redaction: required
deliverables:
  - affected_call_sites
  - relevant_commits
  - compatibility_tests
metrics:
  context_preparation_seconds: null
  follow_up_count: 0
  time_to_actionable_result_seconds: null
  human_minutes: null
```

### 其他对象

- Conclusion。记录类型、陈述、置信度、来源 Agent、适用版本、证据引用、不确定性和下一步动作
- EvidenceRef。记录来源类型、来源 ID、项目、版本、定位、摘要、内容哈希、数据分类、采集时间和快照 ID
- EvidenceSnapshot。记录任务授权、路径清单、文件清单、大小上限、脱敏结果、保存期限和 manifest 哈希
- Decision。记录问题、选项、推荐、证据、审批人、决定和理由
- TaskEvent。记录状态变化、操作者、时间、事件类型和关联对象

### 本地任务存储

发起者工作区使用以下目录保存任务，目录由 Axcor 管理并按内部工作区内容处理，不作为普通工作流文件展示。

```text
.axcor/collaboration/
  tasks/<task-id>/task.json
  tasks/<task-id>/events.jsonl
  tasks/<task-id>/evidence/manifest.json
  tasks/<task-id>/evidence/snapshots/<snapshot-id>/...
  index.json
```

写入使用临时文件加原子替换。任务状态和事件先落盘，再更新索引。应用重启后从 task.json 和 events.jsonl 恢复任务。协作方容器不保存任务主记录，只保存执行期间的临时输入和输出。

## 7. 界面需求

### Agent 侧栏

复用现有 AgentSidebar，增加请求协作入口、任务数量、阻塞数量、最近完成任务和从当前工作流创建任务的快捷动作。现有聊天继续可用，协作任务显示为任务卡片。

### 协作任务创建面板

面板分为问题和交付物、上下文和授权范围、协作 Agent 和发送确认三步。确认页一次性展示将共享的数据范围、工具范围、快照清单、保存期限和预计成本。发送后，同一范围内的只读步骤不重复弹窗。范围扩大时重新进入确认页。

### 任务详情面板

面板显示目标和状态、参与者、上下文、任务进度、结论分层、证据、冲突、下一步动作、事件回放和效率指标。

### 运行详情集成

在 RunDetail 和 EvidencePanel 中提供从运行证据创建协作任务、将运行证据引用到任务、从任务打开相关运行，以及显示分支或运行变化导致的 stale 状态。

## 8. 状态和错误反馈

| 场景       | 用户看到的状态        | 可执行动作                       |
| ---------- | --------------------- | -------------------------------- |
| 缺少工作流 | 无法自动填充工作流    | 选择工作流或手动填写             |
| 连接不可用 | 协作 Agent 暂时不可用 | 重试、换 Agent 或保存草稿        |
| 权限不足   | 请求范围超过授权范围  | 缩小范围、请求授权或取消         |
| Agent 拒绝 | 对方拒绝任务          | 查看原因、转派或补充说明         |
| 响应超时   | 等待响应超时          | 继续等待、重试或换 Agent         |
| 证据过期   | 结论对应版本已变化    | 重新验证或保留历史参考           |
| 结论冲突   | 不同来源不一致        | 查看证据、发起验证或请求负责人   |
| 验证失败   | 运行或测试未通过      | 查看日志、调整任务或创建修复任务 |

用户可见错误复用 WorkbenchErrorDialog，区分连接失败、等待超时、权限拒绝、协议错误和验证失败。

## 9. 埋点和效率评估

### 事件

collaboration_task_created、collaboration_context_edited、collaboration_scope_reduced、collaboration_approval_decided、collaboration_request_sent、collaboration_request_accepted、collaboration_follow_up_sent、collaboration_conclusion_received、collaboration_evidence_opened、collaboration_conflict_created、collaboration_human_decision、collaboration_validation_started、collaboration_validation_completed、collaboration_task_completed、collaboration_task_failed、collaboration_task_cancelled。

### 关键字段

每个事件记录 task_id、task_type、project_id、workflow_id、workflow_version、requester_agent、collaborator_agent、status、data_classes、tool_scope、created_at、elapsed_seconds、follow_up_count、human_minutes、evidence_count、validation_run_id 和 failure_reason。

不记录原始凭据、密钥和超出任务范围的文件内容。

### P0 成功标准

- 80% 的任务可以自动带入项目、工作流、版本和路径
- 80% 的完成任务包含至少一个可追溯证据
- 90% 的失败任务可以显示可操作的失败原因
- 用户可以在一个页面完成查看结论、证据和下一步动作
- 任务回放可以还原授权、请求、响应、验证和人工决定
- 与历史基线相比，上下文准备时间和追问轮次出现可测量下降
- 不发生未经授权的数据共享和外部副作用

具体效率提升幅度在影子运行和匹配对照后确定。

## 10. 实现拆分建议

### Slice 1：任务模型和协议

增加 CollaborationTask、Conclusion、EvidenceRef、Decision 和 TaskEvent 类型，定义任务状态、协议版本、序列化校验和基础事件记录。

### Slice 2：任务创建和详情界面

在 AgentSidebar 增加入口，新增任务创建面板和任务详情面板，覆盖加载、空状态、阻塞、失败、冲突和回放。

### Slice 3：远程第二 Agent Adapter

实现独立的第二个 Agent 配置和远程 HTTP Adapter，使用 requester-agent 和 collaborator-agent 两个 Docker 容器模拟跨用户协作。容器夹具需要覆盖接受、拒绝、补充上下文、部分结果、冲突、超时和重试，并将响应转换为结构化结论和证据。

### Slice 4：运行和证据集成

从任务创建验证运行，将 RunDetail、RunEvidence 和测试结果挂接到任务。按一次授权创建受控证据快照，并保存 manifest 和脱敏记录。处理分支变化、快照过期和任务删除。

### Slice 5：试点看板

展示任务耗时、追问次数、上下文准备时间、人工分钟数、证据完整率和返工结果，支持按项目和任务类型筛选。

每个 Slice 都应有独立的测试和回滚点。

## 11. 验证方案

### 测试层级

- 单元测试，覆盖状态转换、协议校验、证据新鲜度和指标计算
- 组件测试，覆盖创建面板、范围缩小、冲突卡片、错误和回放
- IPC 测试，覆盖创建、订阅、取消和重试
- E2E 测试，覆盖从工作流入口创建任务到运行证据回写
- 试点验证，覆盖真实研发任务的影子运行和匹配对照

### 关键场景

1. 从当前工作流创建接口影响分析
2. 移除敏感路径后发送任务
3. 协作 Agent 请求补充上下文
4. 协作 Agent 返回两个版本冲突的事实
5. 协作 Agent 超时后重试
6. 当前分支变化导致证据过期
7. 验证运行失败并显示日志入口
8. 用户拒绝高风险动作后不触发外部副作用
9. 关闭窗口后任务状态仍可恢复
10. 任务回放包含授权、证据和人工决定

## 12. P0 不做的事项

- 跨组织 Agent 自动发现
- 任意用户的本地文件浏览
- 无审批的 Shell、支付、发信或发布动作
- Agent 自主合并主分支
- 复杂的多租户身份联邦
- 全量同步个人长期记忆
- 以模型自由对话代替任务状态和证据
- 一次性建设所有 SDLC 模板

## 13. 待决策问题

- P0 试点采用接口影响分析还是测试失败归因作为第二个任务类型
- 任务数据和事件回放的保留期限如何定义
- 受控快照的默认文件大小上限和敏感字段规则是否需要按组织配置
- Docker 协作容器使用哪一套基础镜像和测试项目夹具

## 14. 交付边界

P0 设计完成后，工程实现应拆成可独立评审的 PR。优先完成任务模型、任务界面、远程第二 Agent Adapter 和证据集成，再进行真实跨用户发现和身份联邦开发。

本文档不代表实现已经开始，也不改变当前 Axcor 工作流、运行、实验和证据对象的兼容规则。
