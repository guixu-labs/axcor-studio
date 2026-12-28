import { useEffect, useRef, useState } from 'react';
import { CaretRight, Plus, Stack, X } from '@phosphor-icons/react';
import { useReportError } from './WorkbenchErrorDialog';
import { WorkflowIcon, WorkflowSearch, matchesWorkflow } from './WorkflowLibrary';
import type { WorkflowDialogState, WorkflowItem } from './workflowItems';
import { definition, examples, formatOf, kinds, suffixFor, workflowFile, type Kind } from './workflowTemplates';

interface DialogProps {
  items: WorkflowItem[];
  english: boolean;
  prompt?: string;
  notice?: string;
  dialog?: WorkflowDialogState;
  close: () => void;
  edit: (file: string) => void;
  create: (file: string, content: string, copyFrom?: string) => Promise<void>;
}

const creationFormats: Kind[] = ['text', 'yaml', 'py'];

type Draft = { kind: Kind; name: string; description: string; template?: boolean };

export function WorkflowDialogs({ dialog, ...props }: DialogProps) {
  const drafts = useRef(new Map<string, Draft>());
  if (!dialog) return null;
  const key = dialog.source?.f ?? dialog.kind;
  return <WorkflowDialog key={key} {...props} dialog={dialog} drafts={drafts.current} />;
}

function WorkflowDialog({
  dialog,
  english,
  items,
  close,
  edit,
  create,
  prompt,
  notice,
  drafts,
}: DialogProps & {
  dialog: WorkflowDialogState;
  drafts: Map<string, Draft>;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const reportError = useReportError();
  const [page, setPage] = useState(dialog.kind);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const { source } = dialog;
  const [draftId, selectDraft] = useState(
    source ? 'copy:' + source.f : dialog.kind === 'example' ? 'template:yaml' : 'new',
  );
  const [draft, setDraft] = useState<Draft>(
    () =>
      drafts.get(draftId) ?? {
        kind: source?.kind ?? 'yaml',
        name: source
          ? source.f
              .split('/')
              .pop()!
              .replace(/(?:\.workflow)?\.(ya?ml|md|py)$/i, '') + '-copy'
          : dialog.kind === 'example'
            ? 'verify'
            : '',
        description: '',
        template: dialog.kind === 'example',
      },
  );
  useEffect(() => {
    const el = modal.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    const el = modal.current!;
    el.querySelector<HTMLElement>('input, .wl-choices button')?.focus();
  }, [page]);
  function update(change: Partial<Draft>) {
    const next = { ...draft, ...change };
    setDraft(next);
    drafts.set(draftId, next);
  }
  function selectTemplate(kind: Kind) {
    const id = 'template:' + kind;
    selectDraft(id);
    setDraft(drafts.get(id) ?? { kind, name: examples[kind], description: '', template: true });
    setPage('new');
  }
  function switchFormat(next: Kind) {
    if (draft.kind === next) return;
    const name = draft.name.trim().replace(/(?:\.workflow\.(?:md|py|ya?ml)|\.ya?ml)$/i, '');
    const previous = draft.template ? drafts.get('new') : undefined;
    const changed = { ...draft, name, ...previous, kind: next, template: false };
    selectDraft('new');
    drafts.set('new', changed);
    setDraft(changed);
  }
  const { kind, name, description, template } = draft;
  const titles = english
    ? {
        yaml: ['Quick check', 'Verify the environment with one node', 'Configure Graph nodes for execution.'],
        text: [
          'Precision check',
          'Set error thresholds and expected output',
          'Describe the task in Markdown. Editing only.',
        ],
        py: ['Summarize results', 'Count passing tests', 'Write processing steps in Python. Editing only.'],
      }
    : {
        yaml: ['最小验证', '用一个节点验证执行环境', '编排 Graph 节点，可进入运行配置。'],
        text: ['精度检查', '用自然语言约定误差阈值与输出', '用 Markdown 描述目标、输入和验收要求，首版仅支持编辑。'],
        py: ['汇总测试结果', '统计通过的用例并生成摘要', '用 Python 编写处理步骤，首版仅支持编辑。'],
      };
  const heading =
    page === 'open'
      ? english
        ? 'Open workflow'
        : '打开工作流'
      : page === 'templates'
        ? english
          ? 'Workflow templates'
          : '工作流模板'
        : source
          ? english
            ? 'Copy workflow'
            : '复制工作流'
          : english
            ? 'New workflow'
            : '新建工作流';
  const browse = english ? 'Browse templates' : '浏览模板';
  const choices = page === 'open' ? items.filter(i => matchesWorkflow(i, query)) : [];
  async function submit() {
    if (busy) return;
    try {
      const { file, title } = workflowFile(name, kind, english);
      if (items.some(i => i.f === file)) {
        throw new Error(
          english ? file + ' already exists. Choose another filename.' : file + ' 与已有文件重名，请更换文件名。',
        );
      }
      setBusy(true);
      await create(file, source ? '' : definition(kind, title, english, !!template, description), source?.f);
      drafts.delete(draftId);
    } catch (error) {
      reportError(error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      className="workbench-dialog wl-dialog"
      ref={modal}
      aria-label={heading}
      onCancel={event => {
        event.preventDefault();
        if (!busy) close();
      }}
    >
      <header>
        <h2>{heading}</h2>
        <button aria-label={english ? 'Close' : '关闭'} disabled={busy} onClick={close}>
          <X />
        </button>
      </header>
      {page === 'templates' ? (
        <div className="wl-choices">
          {kinds.map(k => (
            <button key={k} onClick={() => selectTemplate(k)}>
              <WorkflowIcon kind={k} />
              <span>
                <strong>{titles[k][0]}</strong>
                <small>{titles[k][1]}</small>
              </span>
              <small>{formatOf(k, english)}</small>
              <CaretRight />
            </button>
          ))}
        </div>
      ) : page === 'open' ? (
        <>
          <WorkflowSearch english={english} query={query} change={setQuery} />
          <div className="wl-choices">
            {choices.map(item => (
              <button
                key={item.f}
                title={item.f}
                onClick={() => {
                  close();
                  edit(item.f);
                }}
              >
                <WorkflowIcon kind={item.kind} />
                <span>
                  <strong>{item.title}</strong>
                  <small>{item.f}</small>
                </span>
                <small>{item.dirty ? (english ? 'Unsaved' : '未保存') : formatOf(item.kind, english)}</small>
                <CaretRight />
              </button>
            ))}
            {!choices.length && notice && <p role="status">{notice}</p>}
            {!choices.length && !notice && (
              <p>
                {items.length
                  ? english
                    ? 'No matches'
                    : '没有匹配的工作流'
                  : english
                    ? 'No workflows yet. Start with a template.'
                    : '工作区还没有工作流，可以从模板开始。'}
              </p>
            )}
          </div>
          <div className="wl-actions">
            <button onClick={() => setPage('templates')}>{browse}</button>
            <button className="wl-outline" onClick={() => setPage('new')}>
              <Plus />
              {english ? 'New workflow' : '新建工作流'}
            </button>
          </div>
        </>
      ) : (
        <form
          onSubmit={event => {
            event.preventDefault();
            void submit();
          }}
        >
          <fieldset disabled={busy}>
            {source ? (
              <p>
                {english ? 'Copy current contents without run history · ' : '复制当前内容，不带入历史运行 · '}
                {source.f}
              </p>
            ) : (
              <>
                <div className="wl-formats">
                  {creationFormats.map(k => (
                    <button type="button" key={k} aria-pressed={k === kind} onClick={() => switchFormat(k)}>
                      <WorkflowIcon kind={k} />
                      {formatOf(k, english)}
                    </button>
                  ))}
                </div>
                <p>{titles[kind][2]}</p>
              </>
            )}
            <label>
              {english ? 'Filename' : '文件名'}
              <span className="wl-name">
                <input
                  aria-label={english ? 'Workflow filename' : '工作流文件名'}
                  value={name}
                  onChange={e => update({ name: e.currentTarget.value })}
                  placeholder={english ? 'e.g. verify' : '例如 verify'}
                />
                <span>{suffixFor(name, kind)}</span>
              </span>
            </label>
            {template ? (
              <div className="wl-source">
                <Stack />
                {titles[kind][0]} · {titles[kind][1]}
                <button type="button" onClick={() => setPage('templates')}>
                  {english ? 'Change' : '更换'}
                </button>
              </div>
            ) : (
              !source &&
              kind === 'text' && (
                <>
                  {prompt?.trim() && !description.trim() && (
                    <button type="button" className="wl-use" onClick={() => update({ description: prompt })}>
                      {english ? 'Use question draft' : '使用提问草稿'}
                    </button>
                  )}
                  <label>
                    {english ? 'Task description' : '任务描述'}
                    <textarea
                      value={description}
                      onChange={e => update({ description: e.currentTarget.value })}
                      placeholder={
                        english
                          ? 'Describe the goal, inputs and expected result.'
                          : '描述目标、输入和期望结果，稍后也可补充。'
                      }
                    />
                  </label>
                </>
              )
            )}
            <div className="wl-actions">
              {!source && !template && (
                <button type="button" className="wl-browse" onClick={() => setPage('templates')}>
                  <Stack />
                  {browse}
                </button>
              )}
              {source && (
                <button type="button" onClick={close}>
                  {english ? 'Cancel' : '取消'}
                </button>
              )}
              <button type="submit" className="primary-button">
                {source ? (english ? 'Copy and edit' : '复制并编辑') : english ? 'Create and edit' : '创建并编辑'}
              </button>
            </div>
          </fieldset>
        </form>
      )}
    </dialog>
  );
}
