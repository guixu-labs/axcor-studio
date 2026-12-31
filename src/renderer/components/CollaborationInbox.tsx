import { ArrowClockwise, CheckCircle, Clock } from '@phosphor-icons/react';
import { useCallback, useEffect, useState } from 'react';
import {
  needsInterface,
  type CollaborationTask,
  type CompatibilityChoice,
  type DecisionInbox,
  type DecisionItem,
} from '../../shared/collaboration';
import { errorMessage, useReportError } from './WorkbenchErrorDialog';
import './collaboration.css';

export function useCollaborationInbox(workspaceId?: string) {
  const [request, reload] = useState(0);
  const [unread, setUnread] = useState(false);
  const markRead = useCallback(() => setUnread(false), []);
  const [missing, setMissing] = useState<string[]>([]);
  const observe = useCallback(
    (task: CollaborationTask) => {
      if (!workspaceId || task.source.workspaceId !== workspaceId) return;
      setMissing(ids => {
        const needed = needsInterface(task);
        if (needed === ids.includes(task.id)) return ids;
        return needed ? [task.id, ...ids] : ids.filter(id => id !== task.id);
      });
    },
    [workspaceId],
  );
  useEffect(() => {
    setMissing([]);
    setUnread(false);
    if (workspaceId)
      return window.collaboration.subscribe(task => {
        if (task.source.workspaceId !== workspaceId) return;
        observe(task);
        if (task.error || ['blocked', 'failed', 'completed', 'cancelled', 'stale'].includes(task.status))
          setUnread(true);
      });
  }, [workspaceId, observe]);
  const refresh = useCallback(() => reload(n => n + 1), []);
  const [state, setState] = useState<{ workspaceId: string; inbox?: DecisionInbox; error?: string }>();
  useEffect(() => {
    if (!workspaceId) {
      setState(undefined);
      return;
    }
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const inbox = await window.collaboration.inbox();
        if (closed || (inbox && inbox.workspaceId !== workspaceId)) return;
        setState({ workspaceId, inbox });
        // A sending-only identity has no receiver to contact.
        if (inbox) timer = setTimeout(poll, 10000);
      } catch (error) {
        if (closed) return;
        setState({ workspaceId, error: errorMessage(error) });
        timer = setTimeout(poll, 30000);
      }
    };
    void poll();
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  }, [workspaceId, request]);
  const current = state?.workspaceId === workspaceId ? state : undefined;
  return {
    ...current,
    unread,
    markRead,
    observe,
    missing: missing.length,
    pending: missing.length + (current?.inbox?.items.length ?? 0),
    count: current?.inbox?.items.length ?? 0,
    refresh,
  };
}

export type InboxState = ReturnType<typeof useCollaborationInbox>;

export const changes = {
  remove: ['删除接口或参数', 'Removal'],
  add: ['新增接口或参数', 'Addition'],
  rename: ['更改名称', 'Rename'],
  signature: ['调整接口', 'Signature change'],
};

export const compatibilityLabels = {
  keep: ['保留兼容', 'Keep compatible'],
  migrate: ['协同迁移', 'Coordinate migration'],
  decline: ['暂不确认', 'Decline'],
};

export function CollaborationInbox({
  state,
  english,
  onDecide,
}: {
  state: InboxState;
  english: boolean;
  onDecide: () => void;
}) {
  const { inbox, error, refresh } = state;
  const report = useReportError();
  const [notice, setNotice] = useState('');
  const label = english ? 'Refresh inbox' : '刷新收件箱';
  useEffect(() => {
    if (error) report(error, english ? 'Cannot refresh the inbox' : '收件箱刷新失败，请检查接收服务');
  }, [error, english, report]);
  return (
    <section className="collaboration-inbox" aria-label={english ? 'Decision inbox' : '收件箱'}>
      <div className="collaboration-panel-heading">
        {inbox ? (
          <strong>
            {inbox.collaborator.principalId} · {inbox.collaborator.projectId}
          </strong>
        ) : (
          <span>{english ? 'Receiver unavailable' : '接收服务暂不可用'}</span>
        )}
        <button className="icon-button" onClick={refresh} title={label} aria-label={label}>
          <ArrowClockwise size={16} />
        </button>
      </div>
      {notice && (
        <div className="collaboration-notice" role="status">
          <CheckCircle size={16} />
          {notice}
        </div>
      )}
      {inbox && !inbox.items.length && <p>{english ? 'No pending changes.' : '暂无待确认的接口变更'}</p>}
      {inbox?.items.map((item, index) => (
        <DecisionCard
          key={item.question.id}
          {...{ item, inbox, english, refresh }}
          first={index === 0}
          onSent={notice => {
            onDecide();
            setNotice(notice);
          }}
        />
      ))}
    </section>
  );
}

function DecisionCard({
  item,
  inbox,
  english,
  first,
  refresh,
  onSent,
}: {
  item: DecisionItem;
  inbox: DecisionInbox;
  english: boolean;
  first: boolean;
  refresh: () => void;
  onSent: (notice: string) => void;
}) {
  const { requester, question, evidenceCount } = item;
  const [choice, select] = useState<CompatibilityChoice>();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const report = useReportError();
  const language = english ? 1 : 0;
  const decide = async () => {
    if (!choice || busy) return;
    setBusy(true);
    try {
      await window.collaboration.decide({
        workspaceId: inbox.workspaceId,
        owner: inbox.collaborator.fingerprint,
        questionId: question.id,
        choice,
        text: choice === 'decline' ? '' : note.trim(),
      });
      onSent(
        (english ? 'Replied to ' : '已回复 ') + requester.principalId + ' · ' + compatibilityLabels[choice][language],
      );
    } catch (error) {
      report(error, english ? 'Decision unconfirmed. Check the inbox.' : '尚未确认回复结果，请核对最新待办');
    } finally {
      refresh();
      setBusy(false);
    }
  };
  return (
    <details className="collaboration-decision" open={first}>
      <summary>
        <code>{question.symbol}</code> · {changes[question.reason as keyof typeof changes][language]}
        <div>
          {requester.principalId} · {requester.projectId} / {requester.agentId}
        </div>
      </summary>
      <div className="collaboration-question">
        <strong>{english ? 'Should existing calls keep working?' : '旧调用需要保持兼容吗？'}</strong>
        <div>
          {english ? 'Call sites' : '调用位置'} · {evidenceCount}
          {evidenceCount === 20 && '+'}
          {item.sites.map((site, index) => (
            <code key={index}>{site}</code>
          ))}
        </div>
        <details>
          <summary>{english ? 'Verify identity and deadline' : '核对身份与截止时间'}</summary>
          <small>{requester.fingerprint}</small>
          <div>
            <Clock size={12} /> {new Date(item.expiresAt).toLocaleString()}
          </div>
        </details>
        <div className="collaboration-choices" role="group" aria-label={english ? 'Compatibility' : '兼容要求'}>
          {(Object.keys(compatibilityLabels) as CompatibilityChoice[]).map(option => (
            <button key={option} aria-pressed={choice === option} disabled={busy} onClick={() => select(option)}>
              {compatibilityLabels[option][language]}
            </button>
          ))}
        </div>
        {choice !== 'decline' && (
          <label>
            {english ? 'Note to requester' : '给发起人的说明'}
            <input
              value={note}
              disabled={busy}
              maxLength={500}
              onChange={e => setNote(e.target.value)}
              placeholder={english ? 'Optional, e.g. until the next release' : '选填，例如保留至下一版本'}
            />
          </label>
        )}
        <small>
          {english ? 'Only the requester receives this reply. No code changes.' : '回复仅发给发起方，不会修改代码。'}
        </small>
        <button className="primary-button" onClick={() => void decide()} disabled={!choice || busy}>
          {busy ? (english ? 'Sending…' : '发送中…') : english ? 'Send decision' : '发送决定'}
        </button>
      </div>
    </details>
  );
}
