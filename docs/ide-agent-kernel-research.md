# Axcor Studio IDE Agent 内核路线调研

## 推荐路线

在 Electron 主进程手写一个小型 TypeScript Agent 循环。模型经一个可注入的适配器流式返回文本和结构化工具调用。循环将工具调用交给执行器，把与调用 ID 配对的结果写回模型历史。工具由 Studio 显式注册，Axcor 是工作流工具的后端。渲染层提供当前工作流目标和确认界面，显示文本、工具状态和运行结果。

首版工具为 `list_workflow_runs`、`get_workflow_run` 和 `start_current_workflow`。首版采用串行调用、单一模型适配器、有界轮数、工具超时和取消信号。按需增加工具即可扩展操作范围，工具很少时可直接把模型可见的定义发送给模型。自动上下文压缩、工具并行、插件生命周期和跨重启恢复可在出现相应需求后设计。

## 源码对照

### Codex

`run_turn` 驱动模型采样，并根据后续调用和排队输入决定是否继续。工具路由将模型输出转换为工具调用，注册表查找处理器并执行。工具编排层集中处理特定工具的审批和执行策略。Studio 借鉴模型输出、工具查找、宿主执行三者的边界，用统一执行器校验参数和确认请求。 [回合循环](https://github.com/openai/codex/blob/3130843a53d1543cc67bbd98d971d15552303fe6/codex-rs/core/src/session/turn.rs#L650-L755) · [路由](https://github.com/openai/codex/blob/3130843a53d1543cc67bbd98d971d15552303fe6/codex-rs/core/src/tools/router.rs#L296-L325) · [分发](https://github.com/openai/codex/blob/3130843a53d1543cc67bbd98d971d15552303fe6/codex-rs/core/src/tools/registry.rs#L782-L842) · [审批编排](https://github.com/openai/codex/blob/3130843a53d1543cc67bbd98d971d15552303fe6/codex-rs/core/src/tools/orchestrator.rs#L112-L186)

### Pi

循环可以注入模型流函数和上下文转换。工具按名称查找，执行前校验参数，执行事件和回传给模型的结果均关联同一调用。Pi 也支持多种调度方式。Studio 可采用相近的 TypeScript 接口，从串行执行和单一模型适配器起步。 [循环](https://github.com/badlogic/pi-mono/blob/700b8a2f8e17fdda622fa49325bb8d870eb0aab4/packages/agent/src/agent-loop.ts#L172-L295) · [上下文转换](https://github.com/badlogic/pi-mono/blob/700b8a2f8e17fdda622fa49325bb8d870eb0aab4/packages/agent/src/agent-loop.ts#L385-L417) · [查找与校验](https://github.com/badlogic/pi-mono/blob/700b8a2f8e17fdda622fa49325bb8d870eb0aab4/packages/agent/src/agent-loop.ts#L708-L755) · [工具类型](https://github.com/badlogic/pi-mono/blob/700b8a2f8e17fdda622fa49325bb8d870eb0aab4/packages/agent/src/types.ts#L475-L506)

### OpenCode

在 v1.2.27 中，会话循环组装工具和上下文，处理器消费模型流并记录工具调用及结果。工具注册表提供工具，`resolveTools` 将输入 schema 转成模型所需格式，同时在宿主侧提供会话、调用标识、取消信号和权限请求。工具定义包装器校验输入并限制输出。Studio 可借鉴可注入的宿主上下文，以及从同一份 schema 生成模型描述和运行时校验。 [会话循环与工具绑定](https://github.com/anomalyco/opencode/blob/4ee426ba549131c4903a71dfb6259200467aca81/packages/opencode/src/session/prompt.ts#L606-L834) · [模型流处理器](https://github.com/anomalyco/opencode/blob/4ee426ba549131c4903a71dfb6259200467aca81/packages/opencode/src/session/processor.ts#L45-L204) · [工具包装](https://github.com/anomalyco/opencode/blob/4ee426ba549131c4903a71dfb6259200467aca81/packages/opencode/src/tool/tool.ts#L48-L86)

### 教程

用户提供的 lite-code 教程第 16 课展示了工具调用和结果要成对进入历史，以及工具执行前的统一检查。首版可以保留成对写入和预算上限，对不完整或无法校验的调用给出结构化失败。 [AgentLoop 主循环与增强集成](https://laynepeng.gitbook.io/ai-code-agent-shou-ba-shou/16-di-16-ke-agentloop-zhu-xun-huan-yu-zeng-qiang-ji-cheng-litecode-shi-zhan-di-san-pian)

## 工具扩展契约草案

以下是用于讨论的边界，类型名仅作示意。

```ts
interface ModelAdapter {
  stream(request: ModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent>;
}

type StudioTool<Input, Action = never> = {
  name: string;
  description: string;
  inputSchema: Schema<Input>;
} & (
  | {
      effect: 'read';
      execute(input: Input, context: ToolContext): Promise<ToolResult>;
    }
  | {
      effect: 'mutation';
      prepare(input: Input, context: ToolContext): Promise<Reviewable<Action>>;
      execute(action: Approved<Action>, context: ToolContext): Promise<ToolResult>;
    }
);
```

- `ModelAdapter` 将 SDK 流事件归一化。模型请求只获得工具名称、描述和 JSON Schema。模型事件中只有完整的调用才进入执行器。测试可以注入预设事件的适配器。
- 注册工具时声明输入、影响范围和实现。统一执行器负责查找、验证、工作空间约束、审批、取消和输出限制。新增普通工具通常只增加工具模块及一条注册记录。需要新增某项 Studio 能力时，由应用层补充对应接口。
- 对改状态的操作，准备阶段将已校验的输入和可信上下文绑定到待执行请求，交给 Studio 展示。执行阶段只接收与本次确认匹配的请求，并重新核对工作空间和目标版本。类型定稿时应让执行器在接口层强制这一路径。工具调用 ID 用来关联历史和 UI，确认凭据由宿主生成。
- 循环发布少量事件，例如文本增量、调用开始、等待确认、调用结束、回合终止。工具异常映射为结构化结果，便于模型给出正确反馈。工具结果只回传任务相关字段，宿主事件可附上 UI 所需的运行链接或结构化失败原因。

## Studio 需要先确定的边界

- **运行归属。** Axcor 工作流记录带 `work_dir`，会话记录可带 `project_dir`，共享 `Run` 映射当前省略这两个字段。独占执行还可能把实际执行目录替换为临时副本。首版工具需要按执行目标和原工作空间核验归属，查询指定 ID 同样校验。建议从可信归属记录或可证明的目录映射取得作用域，无法证明归属时不把该记录发给模型。 [Axcor 数据映射](../src/executionBackend/api.ts#L8) · [隔离工作空间](../src/executionBackend/runEvidence.ts#L102)
- **确认目标。** 建议将确认绑定到工作空间、工作流路径、定义版本、执行目标与参数。当前手动启动路径会尝试保存文件。首版可要求先保存待运行定义，后续再评估“保存并运行”的合并确认。切换工作空间或目标变更时让待确认请求失效。 [Studio 启动路径](../src/renderer/App.tsx#L751)
- **启动结果。** 复用 Studio 的工作流启动服务和现有远端异常语义。若远端请求已送达但回执丢失，返回结果不确定并提示核对运行列表，禁止自动重发。用户取消 IDE Agent 回合只结束本次对话操作，已提交的 Axcor 运行继续由工作流控制管理。 [执行服务入口](../src/executionBackend/ipc.ts#L48)
- **模型数据。** 首版自动上下文可从工作空间标识和选中的工作流引用起步。运行工具返回标识、状态和时间等字段。工作流源码、编辑器选区、日志、凭据和完整运行参数按明确需求通过受控接口提供。

## 最小验收场景

1. 假模型先请求运行列表，再根据返回记录请求详情，最后给出文字。校验工具结果与两次调用 ID 一一对应。
2. 模型发出未知工具或非法参数时，执行器给出结果，底层服务调用次数为零。
3. 用户拒绝启动、切换工作空间或确认期间目标版本变化时，Axcor 启动次数为零。
4. 用户确认启动后，Axcor 只收到一次请求。远端响应不确定时，工具返回该状态且不重试。
5. 新增一个简单的只读工具时，循环和模型适配器的代码无需修改。
