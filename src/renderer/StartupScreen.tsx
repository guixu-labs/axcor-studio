import { ArrowRight, Clock, FolderOpen, TerminalWindow } from '@phosphor-icons/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { EXECUTION_BACKEND_NAME } from '../shared/executionBackendConfig';
import {
  initialStartupState,
  type RecentWorkspace,
  type StartupChoice,
  type StartupService,
} from '../shared/startup';
import { remoteWorkspaceLabel, type RemoteWorkspaceConfig } from '../shared/workspace';
import { messages, type LocaleId } from './i18n';
import { REMOTE_WORKSPACE_KEY, RemoteWorkspaceForm, remoteWorkspaceCopy } from './components/RemoteWorkspaceForm';
import './remote-workspace.css';
import { loadWorkbenchState, saveWorkbenchState } from './workbench/storage';
import './startup.css';

export function StartupScreen(): JSX.Element {
  const [choice, setChoice] = useState<StartupChoice>();
  const [workspaceLabel, setWorkspaceLabel] = useState('');
  const [recent, setRecent] = useState<RecentWorkspace[]>([]);
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState(initialStartupState);
  const [requestError, setRequestError] = useState('');
  const locale = loadWorkbenchState<LocaleId>('workbench.locale', 'zh-CN');
  const english = locale === 'en-US';
  const remoteCopy = remoteWorkspaceCopy(english);
  const localLabel = messages[locale].openLocalWorkspace;
  const copy = english
    ? {
        choose: 'Open a workspace',
        hint: 'Continue in a local folder, on an SSH host, or in a Docker container.',
        connect: 'Connect to remote workspace',
        recent: 'Recently opened',
        local: 'Local',
        empty: 'Workspaces you open will appear here.',
        missing: 'Folder unavailable. Check the path or choose another folder.',
        title: 'Starting workbench',
        blockedTitle: 'Workbench startup blocked',
        loadingTitle: 'Loading workbench',
        checking: 'Checking',
        starting: 'Waiting for service',
        ready: 'Ready',
        failed: 'Failed',
        blocked: 'Waiting for Controller',
        reasons: {
          'missing-command': 'Command or interpreter not found. Check installation and PATH',
          'launch-error': 'Could not start the process',
          exited: 'Process exited during startup',
          timeout: 'Service did not become ready in time',
          unreachable: 'Configured service is unreachable',
          occupied: 'Port is already in use',
        },
        retry: 'Retry',
        close: 'Close startup window',
      }
    : {
        choose: '打开工作区',
        hint: '从本地目录、SSH 主机或 Docker 容器继续工作。',
        connect: '连接远程工作区',
        recent: '最近打开',
        local: '本地',
        empty: '打开过的工作区会显示在这里。',
        missing: '无法访问此目录，请检查路径或重新选择本地工作区。',
        title: '正在启动工作台',
        blockedTitle: '工作台启动失败',
        loadingTitle: '正在加载工作台',
        checking: '正在检查',
        starting: '等待服务就绪',
        ready: '已就绪',
        failed: '启动失败',
        blocked: '等待 Controller',
        reasons: {
          'missing-command': '找不到启动命令或解释器，请检查安装和 PATH',
          'launch-error': '无法启动进程',
          exited: '进程在启动时退出',
          timeout: '服务未在规定时间内就绪',
          unreachable: '无法连接已配置的服务',
          occupied: '端口已被占用',
        },
        retry: '重试',
        close: '关闭启动窗口',
      };

  const run = useCallback(async (selected: StartupChoice, retry?: StartupService): Promise<void> => {
    setChoice(selected);
    setBusy(true);
    setRequestError('');
    setState(previous => (retry ? { ...previous, [retry]: { phase: 'checking' } } : initialStartupState()));
    try {
      const result = await window.startup.run(selected, retry);
      setState(result);
    } catch (error) {
      setRequestError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }, []);
  const chooseLocal = async (recentRoot?: string): Promise<void> => {
    setBusy(true);
    setRequestError('');
    try {
      const root = await window.startup.chooseLocal(recentRoot);
      if (!root && recentRoot) setRequestError(copy.missing + ' ' + recentRoot);
      if (root) {
        setWorkspaceLabel(root);
        await run({ kind: 'local' });
      }
    } catch (error) {
      setRequestError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  const chooseRemote = async (recentConfig?: RemoteWorkspaceConfig): Promise<void> => {
    setBusy(true);
    setRequestError('');
    try {
      const previous = loadWorkbenchState<RemoteWorkspaceConfig | null>(REMOTE_WORKSPACE_KEY, null);
      if (recentConfig) saveWorkbenchState(REMOTE_WORKSPACE_KEY, recentConfig);
      const config = await window.startup.chooseRemote(english).finally(() => {
        if (recentConfig) saveWorkbenchState(REMOTE_WORKSPACE_KEY, previous);
      });
      if (config) {
        setWorkspaceLabel((config.container ? 'SSH · ' : '') + remoteWorkspaceLabel(config));
        saveWorkbenchState(REMOTE_WORKSPACE_KEY, config);
        await run({ kind: 'ssh', config });
      }
    } catch (error) {
      setRequestError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void window.startup
      .recentWorkspaces()
      .then(setRecent)
      .catch(() => {});
    void window.startup
      .initialWorkspace()
      .then(root => {
        if (!root) return;
        if (typeof root !== 'string') {
          setWorkspaceLabel(remoteWorkspaceLabel(root));
          saveWorkbenchState(REMOTE_WORKSPACE_KEY, root);
          return run({ kind: 'ssh', config: root });
        }
        setWorkspaceLabel(root);
        return run({ kind: 'local' });
      })
      .catch(error => setRequestError(String(error)));
    const unsubscribe = window.startup.onProgress(setState);
    const unsubscribeFailure = window.startup.onWorkbenchFailed(setRequestError);
    return () => {
      unsubscribe();
      unsubscribeFailure();
    };
  }, [run]);

  const services: [StartupService, string][] = [
    ['execution', EXECUTION_BACKEND_NAME],
    ['insight', 'Context Insight'],
  ];
  const readyCount = services.filter(([service]) => state[service].phase === 'ready').length;
  const ready = readyCount === services.length;
  const failed = Boolean(requestError) || services.some(([service]) => state[service].phase === 'failed');
  const title = !choice ? copy.choose : failed ? copy.blockedTitle : ready ? copy.loadingTitle : copy.title;
  return (
    <main className="startup-screen" aria-labelledby="startup-title">
      <div className="startup-brand">
        <h1 id="startup-title">Axcor Studio</h1>
        <button
          className="startup-close"
          type="button"
          aria-label={copy.close}
          onClick={() => window.startup.close()}
        >
          ×
        </button>
      </div>
      <div className={choice ? 'startup-body' : 'startup-body startup-chooser'}>
        <div className="startup-heading">
          <h2>{title}</h2>
          {choice && (
            <span>
              {readyCount} / {services.length}
            </span>
          )}
        </div>
        {workspaceLabel && (
          <div className="startup-workspace-summary">
            <p className="startup-workspace-path" title={workspaceLabel}>
              {workspaceLabel}
            </p>
            {failed &&
              choice?.kind === 'ssh' &&
              (choice.config.container || choice.config.authentication === 'password') && (
                <button className="startup-retry" type="button" disabled={busy} onClick={() => void chooseRemote()}>
                  {remoteCopy.open}
                </button>
              )}
          </div>
        )}
        {!choice && (
          <>
            <p className="startup-intro">{copy.hint}</p>
            <div className="startup-workspace-actions">
              <button type="button" disabled={busy} onClick={() => void chooseLocal()}>
                <FolderOpen size={18} aria-hidden="true" />
                {localLabel}
              </button>
              <button type="button" disabled={busy} onClick={() => void chooseRemote()}>
                <TerminalWindow size={18} aria-hidden="true" />
                {copy.connect}
              </button>
            </div>
            {requestError && (
              <p className="startup-error" role="alert">
                {requestError}
              </p>
            )}
            <section className="startup-recent" aria-labelledby="recent-heading">
              <h3 id="recent-heading">{copy.recent}</h3>
              {recent.length === 0 && <p>{copy.empty}</p>}
              <div className="startup-recent-list">
                {recent.map(entry => {
                  const config = entry.kind === 'ssh' ? entry.config : undefined;
                  const name = entry.kind === 'local' ? entry.name : entry.config.root.split('/').pop();
                  const label =
                    entry.kind === 'local'
                      ? entry.label
                      : remoteWorkspaceLabel({
                          ...entry.config,
                          host: entry.config.host + (entry.config.sshPort ? ':' + entry.config.sshPort : ''),
                        });
                  const kind = config ? (config.container ? 'Docker' : 'SSH') : copy.local;
                  return (
                    <button
                      key={entry.kind === 'local' ? entry.root : JSON.stringify(entry.config)}
                      type="button"
                      disabled={busy}
                      title={entry.kind === 'local' ? entry.root : label}
                      onClick={() =>
                        entry.kind === 'local' ? void chooseLocal(entry.root) : void chooseRemote(entry.config)
                      }
                    >
                      <Clock size={17} aria-hidden="true" />
                      <strong>{name}</strong>
                      <span>{label}</span>
                      <small>{kind}</small>
                      <ArrowRight size={16} aria-hidden="true" />
                    </button>
                  );
                })}
              </div>
            </section>
          </>
        )}
        {choice && (
          <ul className="startup-services" aria-live="polite">
            {services.map(([service, name]) => {
              const status = state[service];
              return (
                <li key={service} data-phase={status.phase}>
                  <span className="startup-indicator" aria-hidden="true" />
                  <span>{name}</span>
                  <span className="startup-service-actions">
                    <span className="startup-phase">{copy[status.phase]}</span>
                    {status.phase === 'failed' && (
                      <button
                        className="startup-retry"
                        type="button"
                        aria-label={`${copy.retry} ${name}`}
                        disabled={busy}
                        onClick={() => void run(choice, service)}
                      >
                        {copy.retry}
                      </button>
                    )}
                  </span>
                  {(status.reason || status.detail) && (
                    <small tabIndex={0}>
                      {[status.reason && copy.reasons[status.reason], status.detail].filter(Boolean).join(' · ')}
                      {status.phase === 'failed' &&
                        (english
                          ? '\nCheck the configuration and process owner. Retry after resolving the conflict.'
                          : '\n请检查配置和进程归属，解决冲突后点击「重试」。')}
                    </small>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {choice && requestError && (
          <div className="startup-request-error">
            <p className="startup-error" role="alert">
              {requestError}
            </p>
            <button className="startup-retry" type="button" disabled={busy} onClick={() => void run(choice)}>
              {copy.retry}
            </button>
          </div>
        )}
      </div>
      {choice && (
        <progress className="startup-progress" max={services.length} value={readyCount} aria-label={copy.title} />
      )}
    </main>
  );
}

export function RemoteWorkspaceScreen(): JSX.Element {
  const content = useRef<HTMLElement>(null);
  const english = loadWorkbenchState<LocaleId>('workbench.locale', 'zh-CN') === 'en-US';
  const { open } = remoteWorkspaceCopy(english);
  useEffect(() => {
    document.title = open;
    const element = content.current;
    if (!element) return;
    const observer = new ResizeObserver(() => window.startup.resizeRemote(element.getBoundingClientRect().height));
    observer.observe(element);
    const cancel = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') window.close();
    };
    window.addEventListener('keydown', cancel);
    return () => {
      observer.disconnect();
      window.removeEventListener('keydown', cancel);
    };
  }, [open]);
  return (
    <main ref={content} className="startup-remote-workspace" aria-label={open}>
      <RemoteWorkspaceForm
        english={english}
        onCancel={() => window.close()}
        onConnect={(config, password) => window.startup.submitRemote(config, password)}
      />
    </main>
  );
}
