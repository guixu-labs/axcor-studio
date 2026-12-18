import type { Workspace } from '../../shared/workspace';

export function agentContext(workspace: Workspace | undefined, workflow: string | undefined, english: boolean) {
  const remote = workspace?.kind === 'ssh';
  const disconnected = remote && !workspace.connected;
  const canStart = workspace?.kind === 'local' && !!workflow;
  const environment = remote ? (workspace.config.container ? 'Docker' : 'SSH') : english ? 'Local' : '本地';
  const suggestions = [english ? 'Show recent workflow runs' : '最近有哪些运行？'];
  if (canStart) suggestions.push(english ? 'Run the current workflow' : '运行我正在编辑的工作流');
  const guidance = () => {
    if (!workspace) return english ? 'Open a workspace from the startup page.' : '请从启动页打开工作空间。';
    if (disconnected)
      return english ? 'Reconnect to check runs in this workspace.' : '工作区连接已断开，重新连接后可查询运行记录。';
    if (remote)
      return english
        ? 'Agent can only check run records and status in this ' + environment + ' workspace.'
        : '在当前 ' + environment + ' 工作区，Agent 仅可查询运行记录和状态。';
    if (canStart)
      return english
        ? 'Check recent runs or review parameters for the current workflow. Local execution requires your approval.'
        : '可以查询最近运行，或设置当前工作流的运行参数。确认后才会在本地隔离运行。';
    return english
      ? 'Check recent runs or select a YAML file in Files to set run parameters.'
      : '可以查询最近运行，或在「文件」中打开 YAML 文件来设置运行参数。';
  };
  return {
    remote,
    disconnected,
    canStart,
    environment,
    guidance: guidance(),
    suggestions: !workspace || disconnected ? [] : suggestions,
  };
}
