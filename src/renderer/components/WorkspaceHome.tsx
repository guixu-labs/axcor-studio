import { useEffect, useState } from 'react';
import {
  ArrowRight,
  ArrowSquareOut,
  CheckCircle,
  FileCode,
  FolderOpen,
  Plus,
  PushPin,
  Sparkle,
  Stack,
  TerminalWindow,
  TreeStructure,
} from '@phosphor-icons/react';
import type { Run } from '../../shared/protocol';
import type { Workspace } from '../../shared/workspace';
import type { Messages } from '../i18n';
import { workflowFile, type WorkflowDialogState, type WorkflowItem } from './workflowItems';
import { HomeArt } from './HomeArt';
import { RunState } from './RunHistory';
import './workspaceHome.css';

export interface HomeProps {
  english: boolean;
  workspace: Workspace;
  openAgent: (run: Run) => void;
  pins: string[];
  togglePin: (file: string) => void;
  paths: Map<string, string | undefined>;
  lastRun?: string;
  notice?: string;
  items: WorkflowItem[];
  runs: Run[];
  style: string;
  messages: Messages;
  edit: (path: string) => void;
  inspect: (run: Run) => void;
  library: () => void;
  history: () => void;
  show: (dialog: WorkflowDialogState) => void;
}

function Starter({ english, style, show }: HomeProps) {
  return (
    <>
      <h1>{english ? 'Create your first workflow' : '创建第一个工作流'}</h1>
      <div className="home-example">
        <div>
          <h2>{english ? 'Start with a minimal example' : '从最小示例开始'}</h2>
          <p>
            {english ? 'Create verify.yaml and open it in the editor.' : '生成 verify.yaml，在编辑器里查看和修改。'}
          </p>
          <div className="home-actions">
            <button className="home-primary" onClick={() => show({ kind: 'example' })}>
              <Plus />
              {english ? 'Create a sample workflow' : '创建示例工作流'}
            </button>
            <button onClick={() => show({ kind: 'templates' })}>
              <Stack />
              {english ? 'Browse templates' : '浏览模板'}
            </button>
          </div>
        </div>
        {style === 'linear' ? (
          <div aria-hidden="true" className="home-diagram">
            <span>
              <FileCode />
              {english ? 'Input' : '输入'}
            </span>
            <span>
              <TerminalWindow />
              {english ? 'Verify' : '验证'}
            </span>
            <span>
              <CheckCircle />
              {english ? 'Output' : '输出'}
            </span>
          </div>
        ) : (
          <HomeArt style={style} />
        )}
      </div>
      {(['new', 'open'] as const).map((kind, i) => {
        const name = i ? (english ? 'Open workflow' : '打开工作流') : english ? 'New workflow' : '新建工作流';
        return (
          <button key={kind} aria-label={name} className="home-option" onClick={() => show({ kind })}>
            {i ? <FolderOpen /> : <FileCode />}
            {name}
            <small>
              {i
                ? english
                  ? 'Choose a workspace file'
                  : '从当前工作区选择文件'
                : english
                  ? 'Natural language, YAML or Python'
                  : '自然语言、YAML 或 Python'}
            </small>
            <ArrowRight />
          </button>
        );
      })}
    </>
  );
}

const priority = { paused: 0, failed: 1, running: 2, queued: 3 };
function currentTasks({ runs, workspace, paths }: HomeProps) {
  const seen = new Set<string>();
  const tasks = [];
  for (const run of [...runs].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))) {
    const file = workflowFile(run, workspace.root, paths.get(run.id));
    const key = file
      ? 'file:' + file
      : run.runtimeId === 'session'
        ? 'session:' + run.id
        : 'workflow:' + run.workflowId;
    const latest = !seen.has(key);
    seen.add(key);
    const status = run.status;
    if (status === 'completed' || status === 'cancelled' || (status === 'failed' && !latest)) continue;
    tasks.push({ run, file, rank: priority[status] });
  }
  return tasks.sort((a, b) => a.rank - b.rank);
}

function relativeTime(timestamp: number, now: number, english: boolean) {
  const minutes = Math.floor((now - timestamp) / 60000);
  if (minutes < 1) return english ? 'Just now' : '刚刚';
  if (minutes >= 1440) return new Date(timestamp).toLocaleDateString();
  const format = new Intl.RelativeTimeFormat(english ? 'en' : 'zh-CN', { style: 'short' });
  return minutes < 60 ? format.format(-minutes, 'minute') : format.format(-Math.floor(minutes / 60), 'hour');
}

function Dashboard(props: HomeProps) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  const {
    english,
    items,
    edit,
    inspect,
    pins,
    togglePin,
    library,
    history,
    show,

    openAgent,
    messages,
    lastRun,
  } = props;
  const tasks = currentTasks(props);
  const shown = tasks.slice(0, 4);
  const files = new Map(items.map(item => [item.f, item]));
  const pinned = pins.flatMap(f => files.get(f) ?? []);
  const recent = [...pinned, ...items.filter(item => !pins.includes(item.f))].slice(0, Math.max(6, pinned.length));
  function name(item: WorkflowItem) {
    return (
      <button className="home-name" title={item.f} onClick={() => edit(item.f)}>
        <span>{item.title}</span>
        {item.dirty && <small>{english ? 'Unsaved' : '未保存'}</small>}
      </button>
    );
  }
  return (
    <>
      <div className="home-actions">
        <h1>{english ? 'Workbench' : '工作台'}</h1>
        <button aria-label={english ? 'Open workflow' : '打开工作流'} onClick={() => show({ kind: 'open' })}>
          <FolderOpen />
          {english ? 'Open' : '打开'}
        </button>
        <button
          className={tasks.some(t => t.rank < 2) ? 'home-outline' : 'home-primary'}
          onClick={() => show({ kind: 'new' })}
        >
          <Plus />
          {english ? 'New workflow' : '新建工作流'}
        </button>
      </div>
      {props.notice && <p role="status">{props.notice}</p>}
      {tasks.length > 0 && (
        <>
          <div className="home-heading">
            <h2>{english ? 'Current tasks' : '当前任务'}</h2>
            <small>{tasks.length}</small>
            <button aria-label={english ? 'All runs' : '全部运行记录'} onClick={history}>
              {english ? 'Run history' : '运行记录'}
              <ArrowRight />
            </button>
          </div>
          {shown.map(({ run, file, rank }) => {
            const item = file ? files.get(file) : undefined;
            const pending = rank < 2;
            const seconds = run.elapsedSeconds ?? (now - Date.parse(run.createdAt)) / 1000;
            const duration = Math.max(0, Math.floor(seconds / 60));
            const elapsed =
              duration < 1 ? (english ? '<1 min' : '不足 1 分钟') : english ? duration + ' min' : duration + ' 分钟';
            const question = (english ? 'Ask Agent about #' : '向 Agent 提问 · 运行 #') + run.id;
            const state = (
              <>
                <RunState run={run} messages={messages} />
                <small>#{run.id}</small>
              </>
            );
            const link = { onClick: () => inspect(run), autoFocus: lastRun === run.id };
            return (
              <div key={run.id} className={'home-row' + (pending ? ' home-pending' : '')}>
                <div>
                  {run.runtimeId === 'session' ? <TerminalWindow /> : <TreeStructure />}
                  {item ? name(item) : <span title={run.workflowId}>{run.workflowId}</span>}
                </div>
                <small title={file}>{file ?? run.model ?? (run.runtimeId === 'session' ? 'Session' : 'Graph')}</small>
                {pending ? <div>{state}</div> : <button {...link}>{state}</button>}
                {pending ? (
                  <button className="home-action" {...link}>
                    {rank === 0 ? (english ? 'View details' : '查看暂停项') : english ? 'View error' : '查看原因'}
                  </button>
                ) : (
                  <small>
                    {Number.isFinite(seconds) &&
                      (run.status === 'queued'
                        ? english
                          ? 'Queued '
                          : '已排队 '
                        : english
                          ? 'Running '
                          : '已运行 ') + elapsed}
                  </small>
                )}
                <button title={question} aria-label={question} onClick={() => openAgent(run)}>
                  <Sparkle />
                </button>
              </div>
            );
          })}
        </>
      )}
      <div className="home-heading">
        <h2>{english ? 'Recent workflows' : '最近工作流'}</h2>
        <small>{items.length}</small>
        <button onClick={library}>
          {english ? 'All workflows' : '全部工作流'}
          <ArrowRight />
        </button>
      </div>
      {recent.map(item => {
        const { f, run, seen } = item;
        const pin = pins.includes(f);
        const label = (pin ? (english ? 'Unpin ' : '取消置顶 ') : english ? 'Pin ' : '置顶 ') + f;
        const visible = shown.some(t => t.run.id === run?.id);
        return (
          <div className="home-row" key={f}>
            <div>
              <FileCode />
              {name(item)}
            </div>
            <small title={f}>{f}</small>
            {run ? (
              <button className="home-resume" autoFocus={!visible && run.id === lastRun} onClick={() => inspect(run)}>
                {!visible && <RunState run={run} messages={messages} />}
                <small>#{run.id}</small>
                {visible && <ArrowSquareOut />}
              </button>
            ) : (
              <small>
                {item.kind === 'yaml'
                  ? english
                    ? 'Not run'
                    : '未运行'
                  : item.kind === 'py'
                    ? 'Python'
                    : english
                      ? 'Text'
                      : '自然语言'}
              </small>
            )}
            <small title={seen ? new Date(seen).toLocaleString() : undefined}>
              {seen ? relativeTime(seen, now, english) : ''}
            </small>
            <button aria-label={label} title={label} aria-pressed={pin} onClick={() => togglePin(f)}>
              <PushPin weight={pin ? 'fill' : 'regular'} />
            </button>
          </div>
        );
      })}
      {!items.length && !props.notice && (
        <button onClick={() => show({ kind: 'example' })}>
          <Plus />
          {english ? 'Create a sample workflow' : '创建示例工作流'}
        </button>
      )}
    </>
  );
}

export function WorkspaceHome(props: HomeProps) {
  const empty = !props.items.length && !props.runs.length;
  return (
    <div className={'home-wrap' + (empty ? ' home-empty' : '')}>
      {empty ? props.notice ? <p role="status">{props.notice}</p> : <Starter {...props} /> : <Dashboard {...props} />}
    </div>
  );
}
