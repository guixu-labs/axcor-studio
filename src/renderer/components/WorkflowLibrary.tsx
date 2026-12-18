import { useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Code,
  Copy,
  FolderOpen,
  FunnelSimple,
  MagnifyingGlass,
  NotePencil,
  Play,
  Plus,
  Stack,
  Star,
  TextAlignLeft,
  TreeStructure,
  X,
} from '@phosphor-icons/react';
import type { Run } from '../../shared/protocol';
import { messages } from '../i18n';
import { RunState } from './RunHistory';
import type { WorkflowDialogState, WorkflowItem } from './workflowItems';
import { formatOf, kinds, type Kind } from './workflowTemplates';
import './workflowLibrary.css';

const icons = { yaml: TreeStructure, py: Code, text: TextAlignLeft };
export function WorkflowIcon({ kind }: { kind: Kind }) {
  const Icon = icons[kind];
  return <Icon className={'wl-' + kind} aria-hidden />;
}

export function matchesWorkflow(item: WorkflowItem, query: string) {
  const lower = query.toLowerCase().trim();
  return item.f.toLowerCase().includes(lower) || item.title.toLowerCase().includes(lower);
}

export function WorkflowSearch({
  query,
  change,
  english,
}: {
  query: string;
  change: (value: string) => void;
  english: boolean;
}) {
  return (
    <div className="wl-search">
      <MagnifyingGlass aria-hidden />
      <input
        type="text"
        aria-label={english ? 'Search workflows' : '搜索工作流'}
        placeholder={english ? 'Search name or path' : '搜索名称或文件路径'}
        value={query}
        onChange={e => change(e.currentTarget.value)}
      />
      {query && (
        <button type="button" aria-label={english ? 'Clear search' : '清空搜索'} onClick={() => change('')}>
          <X />
        </button>
      )}
    </div>
  );
}

interface LibraryProps {
  items: WorkflowItem[];
  english: boolean;
  active?: boolean;
  notice?: string;
  edit: (file: string) => void;
  inspect: (run: Run) => void;
  configure: (file: string) => void;
  toggleStar: (file: string) => void;
  show: (value: WorkflowDialogState) => void;
}
const inGroup = [
  () => true,
  (i: WorkflowItem) => i.star,
  (i: WorkflowItem) => !i.run && i.kind === 'yaml',
  (i: WorkflowItem) => i.dirty,
];

export function WorkflowLibrary({
  items,
  english,
  active = true,
  notice,
  edit,
  inspect,
  configure,
  toggleStar,
  show,
}: LibraryProps) {
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('');
  const [group, setGroup] = useState(0);
  const [ascending, setAscending] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const lastTrigger = useRef<HTMLButtonElement>();
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0;
  }, [query, kind, group, ascending]);
  useLayoutEffect(() => {
    if (active) lastTrigger.current?.focus({ preventScroll: true });
  }, [active]);
  const matched = items.filter(item => (!kind || item.kind === kind) && matchesWorkflow(item, query));
  const visible = matched.filter(inGroup[group]);
  if (ascending) visible.reverse();
  const labels = english ? ['All', 'Starred', 'Not run', 'Unsaved'] : ['全部', '收藏', '未运行', '未保存'];
  const copy = messages[english ? 'en-US' : 'zh-CN'];
  const heading = english ? 'Workflows' : '工作流';
  return (
    <section className="wl-library" aria-label={heading} hidden={!active}>
      <div className="wl-top">
        <h1>{heading}</h1>
        <span>{items.length}</span>
        <WorkflowSearch query={query} change={setQuery} english={english} />
        <button title={english ? 'Browse templates' : '浏览模板'} onClick={() => show({ kind: 'templates' })}>
          <Stack />
          <span>{english ? 'Templates' : '模板'}</span>
        </button>
        <button className="primary-button" onClick={() => show({ kind: 'new' })}>
          <Plus weight="bold" />
          {english ? 'New workflow' : '新建工作流'}
        </button>
      </div>
      <div className="wl-strip">
        {labels.map((label, i) => (
          <button key={label} aria-pressed={group === i} onClick={() => setGroup(i)}>
            {label}
            <small>{matched.filter(inGroup[i]).length}</small>
          </button>
        ))}
        <button title={english ? 'Open workflow' : '打开工作流'} onClick={() => show({ kind: 'open' })}>
          <FolderOpen />
          <span>{english ? 'Open workflow' : '打开工作流'}</span>
        </button>
      </div>
      <div className="wl-grid wl-header">
        <span />
        <span>{english ? 'Workflow' : '工作流名称'}</span>
        <label className="wl-kind" data-active={!!kind}>
          <span>{kind ? formatOf(kind as Kind, english) : english ? 'Format' : '形式'}</span>
          <FunnelSimple weight={kind ? 'fill' : 'regular'} />
          <select
            aria-label={english ? 'Filter by format' : '筛选工作流形式'}
            value={kind}
            onChange={e => setKind(e.currentTarget.value)}
          >
            <option value="">{english ? 'All formats' : '全部形式'}</option>
            {kinds.map(k => (
              <option key={k} value={k}>
                {formatOf(k, english)}
              </option>
            ))}
          </select>
        </label>
        <span>{english ? 'Latest run' : '最近运行'}</span>
        <button className="wl-when" onClick={() => setAscending(!ascending)}>
          {english ? 'Last used' : '最近使用'}
          {ascending ? <ArrowUp /> : <ArrowDown />}
        </button>
        <span />
      </div>
      <div className="wl-body" ref={body}>
        {visible.map(item => {
          const { f, title, run, seen, dirty, star } = item;
          const editor = (english ? 'Edit ' : '编辑 ') + f;
          const target = (english ? 'Run configuration · ' : '运行配置 · ') + f;
          return (
            <div
              className="wl-grid wl-row"
              key={f}
              onClickCapture={e => {
                if (e.target instanceof Element) {
                  lastTrigger.current = e.target.closest('button') ?? undefined;
                }
              }}
            >
              <button
                aria-pressed={star}
                title={(english ? (star ? 'Unstar ' : 'Star ') : star ? '取消收藏 ' : '收藏 ') + f}
                onClick={() => toggleStar(f)}
              >
                <Star weight={star ? 'fill' : 'regular'} />
              </button>
              <button className="wl-file" title={editor} onClick={() => edit(f)}>
                <WorkflowIcon kind={item.kind} />
                <span>
                  <strong>
                    {title}
                    {dirty && <em>{labels[3]}</em>}
                  </strong>
                  <small>{f}</small>
                </span>
              </button>
              <span className="wl-format">{formatOf(item.kind, english)}</span>
              {run ? (
                <button
                  className="wl-state"
                  title={(english ? 'View run #' : '查看运行 #') + run.id}
                  onClick={() => inspect(run)}
                >
                  <RunState run={run} messages={copy} />
                  <small>#{run.id}</small>
                </button>
              ) : (
                <small>{item.kind === 'yaml' ? labels[2] : english ? 'Edit only' : '仅编辑'}</small>
              )}
              <span className="wl-when">{seen ? new Date(seen).toLocaleString('sv-SE').slice(5, 16) : '—'}</span>
              <div className="wl-ops">
                <button
                  title={(english ? 'Copy ' : '复制 ') + f}
                  onClick={() => show({ kind: 'copy', source: item })}
                >
                  <Copy />
                </button>
                {item.kind === 'yaml' ? (
                  <button title={target} onClick={() => configure(f)}>
                    <Play />
                  </button>
                ) : (
                  <button title={(english ? 'Open editor · ' : '打开编辑器 · ') + f} onClick={() => edit(f)}>
                    <NotePencil />
                  </button>
                )}
              </div>
            </div>
          );
        })}
        {!visible.length && notice && (
          <div className="wl-empty" role="status">
            {notice}
          </div>
        )}
        {!visible.length && !notice && (
          <div className="wl-empty">
            {items.length ? (
              <>
                <MagnifyingGlass />
                <h2>{english ? 'No matching workflows' : '没有匹配的工作流'}</h2>
                <button
                  onClick={() => {
                    setQuery('');
                    setKind('');
                    setGroup(0);
                  }}
                >
                  {english ? 'Clear filters and search' : '清空筛选和搜索'}
                </button>
              </>
            ) : (
              <>
                <TreeStructure />
                <h2>{english ? 'No workflows yet' : '还没有工作流'}</h2>
                <button onClick={() => show({ kind: 'templates' })}>
                  {english ? 'Create from template' : '从模板创建'}
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
