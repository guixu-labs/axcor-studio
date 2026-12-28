import { Cube, TerminalWindow } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { DEFAULT_EXECUTION_BACKEND_PORT } from '../../shared/localServicePorts';
import {
  DEFAULT_REMOTE_INSIGHT_PORT,
  type DockerContainer,
  type DockerDirectory,
  type RemoteWorkspaceConfig,
} from '../../shared/workspace';
import { loadWorkbenchState } from '../workbench/storage';

export const REMOTE_WORKSPACE_KEY = 'workbench.remoteWorkspace';

export function remoteWorkspaceCopy(english: boolean) {
  return english
    ? {
        open: 'Open remote workspace',
        target: 'Connection type',
        hostTarget: 'SSH host',
        authentication: 'Authentication',
        keyAuthentication: 'SSH config / key',
        passwordAuthentication: 'Password',
        sshPassword: 'SSH password',
        containerTarget: 'Docker container',
        containerDirectory: 'Directory in container',
        loadContainers: 'Load containers',
        loadingContainers: 'Loading…',
        chooseContainer: 'Choose a running container',
        noContainers: 'No running containers',
        host: 'SSH host',
        root: 'Remote directory',
        port: 'Controller port',
        hosts: 'Hosts from SSH config',
        chooseHost: 'Choose a configured host',
        noHosts: 'No configured hosts',
        readHostsFailed: 'Could not read SSH config',
        sshPort: 'SSH port',
        sshPortDefault: 'Use SSH configuration',
        saveHost: 'Save to SSH config',
        alias: 'SSH alias',
        hostSaved: 'Saved to SSH config',
        connect: 'Connect',
        connecting: 'Connecting…',
        reconnect: 'Reconnect',
        cancel: 'Cancel',
        disconnected: 'SSH disconnected',
        sync: 'Sync',
        reviewRuns: 'Refresh and review runs',
        insightPort: 'Remote Insight port',
        retryInsight: 'Retry Insight',
        checkRuns: 'The launch outcome is uncertain. Check the run list before submitting again.',
      }
    : {
        open: '打开远程工作区',
        target: '连接类型',
        hostTarget: 'SSH 主机',
        authentication: '认证方式',
        keyAuthentication: 'SSH 配置 / 密钥',
        passwordAuthentication: '密码',
        sshPassword: 'SSH 密码',
        containerTarget: 'Docker 容器',
        containerDirectory: '容器内目录',
        loadContainers: '加载容器',
        loadingContainers: '加载中…',
        chooseContainer: '选择正在运行的容器',
        noContainers: '没有正在运行的容器',
        host: 'SSH 主机',
        root: '远程目录',
        port: 'Controller 端口',
        hosts: 'SSH 配置中的主机',
        chooseHost: '选择已配置的主机',
        noHosts: '暂无已配置的主机',
        readHostsFailed: '无法读取 SSH 配置',
        sshPort: 'SSH 端口',
        sshPortDefault: '使用 SSH 配置',
        saveHost: '保存到 SSH 配置',
        alias: 'SSH 别名',
        hostSaved: '已保存到 SSH 配置',
        connect: '连接',
        connecting: '正在连接…',
        reconnect: '重新连接',
        cancel: '取消',
        disconnected: 'SSH 已断开',
        sync: '同步',
        reviewRuns: '刷新并检查运行列表',
        insightPort: '远程 Insight 端口',
        retryInsight: '重试 Insight',
        checkRuns: '运行提交结果未确认。请先检查运行列表，再决定是否重新提交。',
      };
}

interface Props {
  english: boolean;
  onConnect: (config: RemoteWorkspaceConfig, password?: string) => Promise<void>;
  onCancel: () => void;
}

export function RemoteWorkspaceForm({ english, onConnect, onCancel }: Props): JSX.Element {
  const [saved] = useState(() =>
    loadWorkbenchState<RemoteWorkspaceConfig | undefined>(REMOTE_WORKSPACE_KEY, undefined),
  );
  const supportsPassword = window.startup.supportsSshPassword;
  const [usePassword, setUsePassword] = useState(supportsPassword && saved?.authentication === 'password');
  const [password, setPassword] = useState('');
  const [docker, setDocker] = useState(Boolean(saved?.container));
  const [containers, setContainers] = useState<DockerContainer[]>();
  const [containerId, setContainerId] = useState(saved?.container?.id ?? '');
  const [loadingContainers, setLoadingContainers] = useState(false);
  const [directory, setDirectory] = useState<DockerDirectory>();
  const [reading, setReading] = useState(false);
  const directoryRequest = useRef(0);
  const containerRequest = useRef(0);
  const [manual, setManual] = useState(false);
  const [host, setHost] = useState('');
  const [preset, setPreset] = useState('');
  const [loadingHosts, setLoadingHosts] = useState(true);
  const advanced = useRef<HTMLDetailsElement>(null);
  const submitting = useRef(false);
  const [invalid, setInvalid] = useState('');
  const [hosts, setHosts] = useState<string[]>([]);
  const [hostsError, setHostsError] = useState('');
  const [sshPort, setSshPort] = useState(saved?.sshPort?.toString() ?? '');
  const [alias, setAlias] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedAlias, setSavedAlias] = useState('');
  const [root, setRoot] = useState(saved?.root ?? '');
  const [port, setPort] = useState(saved?.controllerPort?.toString() ?? DEFAULT_EXECUTION_BACKEND_PORT);
  const [insightPort, setInsightPort] = useState(String(saved?.insightPort ?? DEFAULT_REMOTE_INSIGHT_PORT));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const copy = remoteWorkspaceCopy(english);
  const disabled = busy || saving || loadingHosts;
  const changed = port !== DEFAULT_EXECUTION_BACKEND_PORT || insightPort !== String(DEFAULT_REMOTE_INSIGHT_PORT);
  const missingPassword = usePassword && !password;
  const selectedContainer = containers?.find(container => container.id === containerId);
  const target = {
    host: manual ? host.trim() : preset,
    ...(manual && sshPort ? { sshPort: Number(sshPort) } : {}),
  };

  const problem = (reason: unknown) => {
    const message = reason instanceof Error ? reason.message : String(reason);
    const detail = password ? message.replaceAll(password, '••••') : message;
    if (!english && message.includes('Cannot access Docker directory')) {
      return '无法访问容器内目录，请检查路径和权限，或点击“浏览”重新选择。' + detail;
    }
    return detail;
  };

  const checkPort = (name: string, value: string, label: string): boolean => {
    const conflict = name === 'insight' && Number(port) === Number(insightPort);
    if (!conflict && /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 65535) return true;
    if (name !== 'ssh' && advanced.current) advanced.current.open = true;
    setInvalid(name);
    document.getElementById('remote-' + name)?.focus();
    setError(
      conflict
        ? english
          ? 'Controller and Insight require different ports.'
          : 'Controller 和 Insight 需要使用不同的端口。'
        : english
          ? label + ' must be between 1 and 65535.'
          : label + ' 请输入 1 到 65535 之间的整数。',
    );
    return false;
  };
  const validHostPort = () => !manual || !sshPort || checkPort('ssh', sshPort, copy.sshPort);

  const resetDirectory = () => {
    directoryRequest.current += 1;
    setDirectory(undefined);
    setReading(false);
  };

  const resetContainers = (clearSelection = true): void => {
    resetDirectory();
    containerRequest.current += 1;
    setContainers(undefined);
    if (clearSelection) setContainerId('');
    setLoadingContainers(false);
    setError('');
  };

  const loadContainers = async (): Promise<void> => {
    if (!validHostPort()) return;
    resetDirectory();
    const request = ++containerRequest.current;
    setLoadingContainers(true);
    setContainers(undefined);
    setError('');
    try {
      const result = await window.workbench.listDockerContainers(target, usePassword ? password : undefined);
      if (request === containerRequest.current) setContainers(result);
    } catch (reason) {
      if (request === containerRequest.current) setError(problem(reason));
    } finally {
      if (request === containerRequest.current) setLoadingContainers(false);
    }
  };

  const browse = async (path: string) => {
    const request = ++directoryRequest.current;
    setReading(true);
    setError('');
    try {
      const result = await window.workbench.browseDockerDirectory(
        target,
        containerId,
        path,
        usePassword ? password : undefined,
      );
      if (request === directoryRequest.current) setDirectory(result);
    } catch (reason) {
      if (request === directoryRequest.current) setError(problem(reason));
    } finally {
      if (request === directoryRequest.current) setReading(false);
    }
  };

  useEffect(() => {
    let active = true;
    void window.workbench
      .listSshHosts()
      .then(result => {
        if (!active) return;
        setHosts(result);
        const match = !saved?.sshPort && result.find(name => name.toLowerCase() === saved?.host.toLowerCase());
        setManual(!result.length || Boolean(saved && !match));
        if (match) setPreset(match);
        else setHost(saved?.host ?? '');
      })
      .catch(reason => {
        if (!active) return;
        setManual(true);
        setHost(saved?.host ?? '');
        setHostsError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (active) setLoadingHosts(false);
      });
    return () => {
      active = false;
      directoryRequest.current += 1;
      containerRequest.current += 1;
    };
  }, [saved]);

  const clearHostState = (): void => {
    setPassword('');
    setInvalid('');
    setAlias('');
    setSavedAlias('');
    resetContainers();
  };

  const saveHost = async (): Promise<void> => {
    if (disabled || !validHostPort()) return;
    setSaving(true);
    setError('');
    try {
      const name = await window.workbench.saveSshHost({
        alias,
        destination: host,
        ...(sshPort ? { port: Number(sshPort) } : {}),
      });
      clearHostState();
      setManual(false);
      setPreset(name);
      setHost('');
      setSshPort('');
      setHosts(previous =>
        [...previous, name].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })),
      );
      setSavedAlias(name);
    } catch (reason) {
      setError(problem(reason));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="remote-workspace-form"
      autoComplete="off"
      noValidate
      onChange={() => {
        setInvalid('');
        setError('');
      }}
      onSubmit={event => {
        event.preventDefault();
        if (submitting.current || reading || disabled || missingPassword || (docker && !selectedContainer)) return;
        if (
          !event.currentTarget.reportValidity() ||
          !validHostPort() ||
          !checkPort('controller', port, copy.port) ||
          !checkPort('insight', insightPort, copy.insightPort)
        )
          return;
        submitting.current = true;
        setBusy(true);
        setError('');
        void onConnect(
          {
            ...target,
            ...(usePassword ? { authentication: 'password' as const } : {}),
            root,
            controllerPort: Number(port),
            insightPort: Number(insightPort),
            ...(docker && selectedContainer
              ? { container: { id: selectedContainer.id, name: selectedContainer.name } }
              : {}),
          },
          usePassword ? password : undefined,
        )
          .catch(reason => setError(problem(reason)))
          .finally(() => {
            submitting.current = false;
            setBusy(false);
          });
      }}
    >
      <div className="remote-types" role="group" aria-label={copy.target}>
        {[false, true].map(container => (
          <button
            key={String(container)}
            type="button"
            aria-pressed={docker === container}
            disabled={disabled}
            onClick={() => {
              if (docker === container) return;
              setDocker(container);
              resetContainers();
            }}
          >
            {container ? <Cube /> : <TerminalWindow />}
            {container ? copy.containerTarget : copy.hostTarget}
          </button>
        ))}
      </div>
      <div className="remote-host">
        <div className="remote-source">
          <label htmlFor="remote-host">{docker ? (english ? 'SSH server' : 'SSH 宿主机') : copy.host}</label>
          <div role="group" aria-label={english ? 'Host source' : '主机来源'}>
            {[false, true].map(input => (
              <button
                key={String(input)}
                type="button"
                aria-pressed={manual === input}
                disabled={disabled || (!input && !hosts.length)}
                onClick={() => {
                  if (manual === input) return;
                  setManual(input);
                  clearHostState();
                }}
              >
                {input ? (english ? 'Manual' : '手动输入') : english ? 'SSH config' : '已有配置'}
              </button>
            ))}
          </div>
        </div>
        {manual ? (
          <div className="remote-address">
            <input
              id="remote-host"
              required
              value={host}
              placeholder="user@server.example"
              spellCheck={false}
              disabled={disabled}
              onChange={event => {
                setHost(event.currentTarget.value);
                clearHostState();
              }}
            />
            <input
              aria-label={copy.sshPort}
              id="remote-ssh"
              aria-invalid={invalid === 'ssh'}
              inputMode="numeric"
              value={sshPort}
              title={copy.sshPortDefault}
              placeholder={copy.sshPort}
              disabled={disabled}
              onChange={event => {
                setSshPort(event.currentTarget.value);
                setPassword('');
                resetContainers();
              }}
            />
          </div>
        ) : (
          <select
            aria-label={copy.hosts}
            id="remote-host"
            required
            value={preset}
            disabled={disabled || !hosts.length}
            onChange={event => {
              setPreset(event.currentTarget.value);
              clearHostState();
            }}
          >
            <option value="">{loadingHosts ? copy.loadingContainers : copy.chooseHost}</option>
            {hosts.map(name => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        )}
      </div>
      {hostsError && (
        <p role="status">
          {copy.readHostsFailed} · {hostsError}
        </p>
      )}
      {manual && host.trim() && (
        <details className="ssh-save-host">
          <summary>{copy.saveHost}</summary>
          <div className="remote-container-select">
            <input
              aria-label={copy.alias}
              value={alias}
              placeholder={copy.alias}
              disabled={disabled}
              onChange={event => setAlias(event.currentTarget.value)}
            />
            <button type="button" disabled={disabled || !alias.trim()} onClick={() => void saveHost()}>
              {copy.saveHost}
            </button>
          </div>
        </details>
      )}
      {savedAlias && (
        <p role="status">
          {copy.hostSaved} · {savedAlias}
        </p>
      )}
      {supportsPassword && (
        <div className="remote-service-ports">
          <label>
            {copy.authentication}
            <select
              aria-label={copy.authentication}
              value={usePassword ? 'password' : 'key'}
              disabled={disabled}
              onChange={event => {
                setUsePassword(event.currentTarget.value === 'password');
                setPassword('');
                resetContainers();
              }}
            >
              <option value="key">{copy.keyAuthentication}</option>
              <option value="password">{copy.passwordAuthentication}</option>
            </select>
          </label>
          {usePassword && (
            <label>
              {copy.sshPassword}
              <input
                type="password"
                required
                autoComplete="off"
                disabled={disabled}
                value={password}
                onChange={event => {
                  setPassword(event.currentTarget.value);
                  resetContainers(false);
                }}
              />
            </label>
          )}
        </div>
      )}
      {docker && (
        <div className="remote-container-select">
          <label>
            {copy.containerTarget}
            <select
              aria-label={copy.containerTarget}
              value={selectedContainer?.id ?? ''}
              disabled={disabled || loadingContainers || !containers?.length}
              onChange={event => {
                resetDirectory();
                setContainerId(event.currentTarget.value);
              }}
            >
              <option value="">{containers?.length === 0 ? copy.noContainers : copy.chooseContainer}</option>
              {containers?.map(container => (
                <option key={container.id} value={container.id}>
                  {container.name} · {container.image} · {container.id.slice(0, 12)}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={disabled || loadingContainers || missingPassword || !target.host.trim()}
            aria-busy={loadingContainers}
            onClick={() => void loadContainers()}
          >
            {loadingContainers ? copy.loadingContainers : copy.loadContainers}
          </button>
        </div>
      )}
      <div className={docker ? 'remote-container-select' : undefined}>
        <label>
          {docker ? copy.containerDirectory : copy.root}
          <input
            required
            value={root}
            placeholder="/home/user/project"
            disabled={disabled}
            onChange={event => {
              resetDirectory();
              setRoot(event.currentTarget.value);
            }}
          />
        </label>
        {docker && (
          <button
            type="button"
            disabled={disabled || reading || !selectedContainer}
            onClick={() => (directory ? setDirectory(undefined) : void browse(root.trim()))}
          >
            {reading
              ? copy.loadingContainers
              : directory
                ? english
                  ? 'Close'
                  : '收起'
                : english
                  ? 'Browse'
                  : '浏览'}
          </button>
        )}
      </div>
      {docker && directory && (
        <div className="docker-browser" aria-busy={reading}>
          <div className="remote-container-select">
            <span dir="ltr">{directory.path}</span>
            <button
              type="button"
              disabled={disabled || reading || directory.path === '/'}
              onClick={() => {
                setRoot(directory.path);
                setDirectory(undefined);
                setError('');
              }}
            >
              {english ? 'Use this folder' : '选择此目录'}
            </button>
          </div>
          <div className="docker-children">
            {directory.path !== '/' && (
              <button
                type="button"
                disabled={reading || disabled}
                onClick={() => void browse(directory.path.slice(0, directory.path.lastIndexOf('/')) || '/')}
              >
                ↑ {english ? 'Parent directory' : '上级目录'}
              </button>
            )}
            {directory.children.map(name => (
              <button
                key={name}
                type="button"
                disabled={reading || disabled}
                onClick={() => void browse((directory.path === '/' ? '' : directory.path) + '/' + name)}
              >
                {name}/
              </button>
            ))}
            {!directory.children.length && <span>{english ? 'No subdirectories' : '没有子目录'}</span>}
          </div>
        </div>
      )}
      <details className="remote-advanced" ref={advanced}>
        <summary>
          {english ? 'Advanced' : '高级设置'}{' '}
          <small>
            {changed ? (english ? 'Custom service ports' : '已修改服务端口') : english ? 'Service ports' : '服务端口'}
          </small>
        </summary>
        <div className="remote-service-ports">
          <label>
            {copy.port}
            <input
              id="remote-controller"
              inputMode="numeric"
              value={port}
              disabled={disabled}
              aria-invalid={invalid === 'controller'}
              onChange={event => setPort(event.currentTarget.value)}
            />
          </label>
          <label>
            {copy.insightPort}
            <input
              id="remote-insight"
              inputMode="numeric"
              value={insightPort}
              disabled={disabled}
              aria-invalid={invalid === 'insight'}
              onChange={event => setInsightPort(event.currentTarget.value)}
            />
          </label>
        </div>
      </details>
      {error && (
        <p role="alert" tabIndex={0}>
          {error}
        </p>
      )}
      <div className="remote-route" aria-label={english ? 'Connection target' : '连接目标'}>
        {docker ? <Cube /> : <TerminalWindow />}
        <span>
          {target.host || (english ? 'Choose a host' : '等待选择主机')}
          {manual && sshPort && ':' + sshPort}
          {docker && ' / ' + (selectedContainer?.name || copy.chooseContainer)}
        </span>
      </div>
      <div className="workbench-dialog-actions">
        <button type="button" disabled={disabled} onClick={onCancel}>
          {copy.cancel}
        </button>
        <button
          type="submit"
          disabled={disabled || reading || !target.host || missingPassword || (docker && !selectedContainer)}
        >
          {busy ? copy.connecting : copy.connect}
        </button>
      </div>
    </form>
  );
}
