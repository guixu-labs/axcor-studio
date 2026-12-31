# 手动验证 Agent 会话回滚

在一次性工作区中先保存一份文件快照，再修改原文件。回滚后，原工作区应保留修改，新会话应能从临时目录读到旧内容。

## 准备

需要可用的 Claude CLI、模型和安装了 Agent Traceback 的 Workflow Controller。请确认 Controller 所在环境能运行 `git` 和 `tar`。原会话和回滚后的会话都会调用模型，可能产生费用。首次从源码运行或升级旧环境时，在仓库根目录执行 `bash scripts/prepare-runtime.sh`，再运行 `npm start`。

在仓库根目录另开终端，保留这个终端供后续验收。

```bash
workdir="$(mktemp -d)"
cp examples/session-rollback/workflow-controller.yaml "$workdir/"
printf '%s\n' at-checkpoint > "$workdir/marker.txt"
echo "$workdir"
```

## 操作

1. 在 Studio 中打开输出的目录。进入「运行配置 → 会话 → 配置会话回滚」。记下开关原来的状态，若尚未启用，点击「启用插件」。该开关影响同一 Controller 的所有会话。
2. 关闭弹窗，确认运行时为 Claude CLI，选择模型和「当前工作区调试」。保留自动填入的提示词，点击「核对运行配置 → 确认启动」。
3. 等会话自然完成，在详情右侧「运行概览」旁点击「会话回滚」。选择「会话完成」检查点，点击 `marker.txt`，确认预览显示 `at-checkpoint`。如果看到子 Agent 启动前的检查点，也可以选择它来重放派发前的对话。
4. 在原终端执行以下命令。回到弹窗点击「刷新」，重新选择检查点并打开 `marker.txt`，预览应仍显示旧内容。

   ```bash
   printf '%s\n' later-edit > "$workdir/marker.txt"
   ```

5. 点击「确认回滚并启动新会话」。确认新会话 ID 不同，右侧「回滚来源」展示所选检查点和临时目录。

## 验收

将「回滚来源」里的临时目录填入下列命令。两行输出应依次是 `later-edit` 和 `at-checkpoint`。

```bash
fork_dir='替换为新会话的临时目录'
cat "$workdir/marker.txt"
cat "$fork_dir/marker.txt"
```

点击来源会话 ID 应能返回原记录。演练后将插件恢复到原来的开关状态。临时目录可能包含运行时配置和凭据，请勿整体分享。

本示例使用 Claude CLI。Agent Traceback 0.1.0 无法从 OpenCode 2.2.5 的新格式恢复对话。

如果没有检查点，确认在启动会话前就已启用插件，并等待本轮正常完成后刷新。插件不会补录过去的检查点。如果回滚时缺少原生对话记录，检查原会话使用的 CLI 是否保留了转录文件。
