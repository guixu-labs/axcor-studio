import { useEffect, useState, useRef } from 'react';
import { ArrowUp, CaretDown, Plus, Sparkle, Stop } from '@phosphor-icons/react';
import type { useAgentChat } from './AgentSidebar';
import type { Workspace } from '../../shared/workspace';

export interface HomeComposerProps {
  chat: ReturnType<typeof useAgentChat>;
  settingsOpen: boolean;
  english: boolean;
  configureAgent: () => void;
  openAgent: () => void;
  workspace: Workspace;
}
export function HomeComposer({
  chat,
  english,
  settingsOpen,
  configureAgent,
  openAgent,
  workspace,
}: HomeComposerProps) {
  const [model, setModel] = useState('');
  const context = useRef<HTMLDialogElement>(null);
  const busy = chat.status === 'working';
  useEffect(() => {
    if (settingsOpen) return;
    let current = true;
    void window.ideAgent
      .read()
      .then(s => {
        if (current) setModel(s.model || '');
      })
      .catch(() => {
        if (current) setModel('');
      });
    return () => {
      current = false;
    };
  }, [settingsOpen]);
  const submit = () => {
    if (busy) {
      void chat.stop();
      return;
    }
    if (!chat.draft.trim()) return;
    if (!model) return configureAgent();
    if (chat.send()) openAgent();
  };
  const details = english ? 'Current context' : '当前上下文';
  return (
    <div className="home-composer">
      <textarea
        value={chat.draft}
        maxLength={4000}
        aria-label={english ? 'Describe task' : '描述任务'}
        placeholder={english ? 'Describe a task or ask Axcor Agent…' : '描述任务，或向 Axcor Agent 提问…'}
        onChange={e => chat.setDraft(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (!busy && !e.repeat) submit();
          }
        }}
      />
      <div className="home-tools">
        <button title={details} aria-label={details} onClick={() => context.current?.showModal()}>
          <Plus />
        </button>
        <button onClick={openAgent} title={english ? 'Open Agent panel' : '打开 Agent 面板'}>
          <Sparkle />
          Axcor Agent <CaretDown />
        </button>
        <button onClick={configureAgent}>
          <span>{model || (english ? 'Configure model' : '配置模型')}</span>
          <CaretDown />
        </button>
        <button
          className="home-send"
          aria-label={busy ? (english ? 'Stop Agent' : '停止 Agent') : english ? 'Submit task' : '发送任务'}
          disabled={!busy && !chat.draft.trim()}
          onClick={submit}
        >
          {busy ? <Stop /> : <ArrowUp />}
        </button>
      </div>
      <dialog ref={context} aria-label={details} className="workbench-dialog">
        <h2>{details}</h2>
        <p>
          {workspace.kind === 'local' ? (english ? 'Local' : '本地') : workspace.config.container ? 'Docker' : 'SSH'}{' '}
          · {workspace.root}
        </p>
        <p>
          {english
            ? 'Agent receives the workspace name and environment. File contents are not attached.'
            : 'Agent 会收到工作区名称和环境类型，不会自动附带文件内容。'}
        </p>
        <form method="dialog">
          <button className="secondary-button">{english ? 'Close' : '关闭'}</button>
        </form>
      </dialog>
    </div>
  );
}
