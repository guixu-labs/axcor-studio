import { useState } from 'react';
import { taskNumber, type LocalDraftContent } from '../../shared/collaborationDrafts';
import type { ReportError } from './WorkbenchErrorDialog';
import { ArrowRight, UsersThree } from '@phosphor-icons/react';
import {
  isActiveDelivery,
  needsInterface,
  type CollaborationTask,
  type DecisionItem,
} from '../../shared/collaboration';
import { compatibilityLabels, changes } from './CollaborationInbox';
import { CollaborationFollowUp } from './CollaborationFollowUp';
import { CollaborationResult, statusLabel, taskError } from './CollaborationPanel';
import type { ChatReview } from './useCollaborationChat';

function replyPrefix(id: string, english: boolean) {
  return (english ? 'Reply #' : '回复 #') + id.slice(0, 8) + ' ';
}

export function ChatDecision({
  item,
  english,
  multiple,
}: {
  item: DecisionItem;
  english: boolean;
  multiple: boolean;
}) {
  const { requester, question } = item;
  const example =
    (multiple ? replyPrefix(question.id, english) : '') +
    (english ? 'Keep compatible until the next release.' : '先保留兼容，我们下个版本再迁移。');
  return (
    <section className="chat-collaboration" aria-label={english ? 'Owner decision' : '待我确认'}>
      <strong>
        <UsersThree size={16} /> {requester.principalId} · {requester.projectId}
      </strong>
      <div>
        <code>{question.symbol}</code> · {changes[question.reason as keyof typeof changes][english ? 1 : 0]}
      </div>
      <div>{english ? 'Should existing calls keep working?' : '旧调用需要保持兼容吗？'}</div>
      <div className="chat-sites">
        {item.sites.map((site, i) => (
          <code key={i}>{site}</code>
        ))}
      </div>
      <details>
        <summary>{english ? 'Verify requester and deadline' : '核对身份与截止时间'}</summary>
        <small>
          {requester.agentId} · {requester.fingerprint}
        </small>
        <small>{new Date(item.expiresAt).toLocaleString()}</small>
      </details>
      <div className="chat-hint">
        {english ? 'Reply here, for example' : '在下方输入框回复，例如'} “{example}”
        <small>
          {english ? 'Or reply “Coordinate migration” or “Decline”.' : '也可以回复「协同迁移」或「暂不确认」。'}
        </small>
      </div>
    </section>
  );
}

export function LocalDraft({
  draft,
  english,
  report,
}: {
  draft: LocalDraftContent;
  english: boolean;
  report: ReportError;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <section className="chat-collaboration" aria-label={draft.title}>
      <strong>
        {draft.title}
        <span>{english ? 'Local draft' : '本地草稿'}</span>
      </strong>
      <div className="chat-draft-text">{draft.body}</div>
      <details>
        <summary>{english ? 'Source included in copy' : '查看来源（复制时包含）'}</summary>
        <div className="chat-draft-text">{draft.source}</div>
      </details>
      <small>
        {english
          ? 'Check sharing permissions before pasting elsewhere.'
          : '包含调用位置，粘贴到外部前请核对共享权限。'}
      </small>
      <button
        type="button"
        className="agent-inline"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(draft.title + '\n' + draft.body + '\n\n' + draft.source);
            setCopied(true);
          } catch (error) {
            report(error);
          }
        }}
      >
        {copied ? (english ? 'Copied' : '已复制') : english ? 'Copy draft' : '复制草稿'}
      </button>
    </section>
  );
}

export function ChatTask({
  task,
  english,
  disabled,
  cancel,
}: {
  task: CollaborationTask;
  english: boolean;
  disabled: boolean;
  cancel: () => void;
}) {
  const turn = task.followUps?.at(-1);
  const missing = needsInterface(task);
  return (
    <section className="chat-collaboration" data-chat-task aria-label={english ? 'Collaboration task' : '协作任务'}>
      <strong>
        <UsersThree size={16} /> {task.collaborator.principalId} · {task.collaborator.projectId}
        <span role="status">{statusLabel(task, english)}</span>
      </strong>
      <details>
        <summary>
          {english ? 'Original question' : '查看原问题'} · {task.source.workflowId}
        </summary>
        {task.question}
      </details>
      {task.error && <small>{taskError(task, english)}</small>}
      {missing && turn ? (
        <div className="chat-hint">
          {turn.symbol && <div>{(english ? 'No call found for ' : '未找到调用 · ') + turn.symbol}</div>}
          {english ? 'Which interface should I check?' : '需要检查哪个接口？'}
          <small>
            {english
              ? 'Type “Interface submit_task” or “Cannot provide”.'
              : '输入「接口是 submit_task」或「无法补充」。'}
          </small>
          <small>
            {(english ? 'For this request · ' : '指定本条 · ') + replyPrefix(turn.id, english)}
            {english ? 'Interface submit_task' : '接口是 submit_task'}
          </small>
        </div>
      ) : (
        <CollaborationFollowUp task={task} english={english} busy={disabled} />
      )}
      <CollaborationResult task={task} english={english} />
      {task.status === 'completed' && task.interaction && task.evidence.some(e => e.sourceKind === 'file') && (
        <small>
          {english
            ? 'Type “Review summary” or “Test checklist”. Task #'
            : '输入「生成评审摘要」或「生成兼容性测试清单」。任务 #'}
          {taskNumber(task)}
        </small>
      )}
      {isActiveDelivery(task) && !task.delivery?.cancelling && (
        <button type="button" className="agent-inline" disabled={disabled} onClick={cancel}>
          {english ? 'Cancel task' : '取消任务'}
        </button>
      )}
    </section>
  );
}

export function ChatApproval({
  pending,
  english,
  disabled,
  resolve,
}: {
  pending: ChatReview;
  english: boolean;
  disabled: boolean;
  resolve: (approve: boolean) => void;
}) {
  const recipient =
    pending.kind === 'decision'
      ? pending.item.requester
      : pending.kind === 'answer'
        ? pending.task.collaborator
        : pending.review.task.collaborator;
  return (
    <section className="chat-collaboration" aria-label={english ? 'Review before sending' : '发送预览'}>
      <strong>
        <ArrowRight size={16} /> {english ? 'Send to ' : '发给 '}
        {recipient.principalId} · {recipient.projectId} / {recipient.agentId}
      </strong>
      {pending.kind === 'request' ? (
        <RequestScope review={pending.review} english={english} />
      ) : pending.kind === 'decision' ? (
        <>
          <div>
            <code>{pending.item.question.symbol}</code> · {compatibilityLabels[pending.input.choice][english ? 1 : 0]}
          </div>
          {pending.input.text && <blockquote>{pending.input.text}</blockquote>}
          <small>
            {english
              ? 'Only the requester receives this reply. No code changes.'
              : '仅向发起方发送此决定，不会修改代码。'}
          </small>
        </>
      ) : (
        <>
          <div>
            {pending.reply.choice === 'decline'
              ? english
                ? 'Cannot provide'
                : '无法补充'
              : (english ? 'Provide interface · ' : '补充接口名 · ') + pending.reply.text}
          </div>
          <small>{english ? 'The original search scope stays unchanged.' : '仅回复本次追问，检索范围不变。'}</small>
        </>
      )}
      <small>{english ? 'Type “Confirm send” or “Cancel”.' : '也可以直接输入「确认发送」或「取消」。'}</small>
      <div className="agent-actions">
        <button type="button" disabled={disabled} onClick={() => resolve(false)}>
          {english ? 'Cancel preview' : '取消预览'}
        </button>
        <button type="button" disabled={disabled} className="primary-button" onClick={() => resolve(true)}>
          {english ? 'Confirm send' : '确认发送'}
        </button>
      </div>
    </section>
  );
}

function RequestScope({
  review,
  english,
}: {
  review: Extract<ChatReview, { kind: 'request' }>['review'];
  english: boolean;
}) {
  const { task, suggestedInterface, snapshot } = review;
  const file = snapshot.files[0];
  return (
    <>
      <blockquote>{task.question}</blockquote>
      <div>
        {task.interaction === 'confirm_compatibility'
          ? english
            ? 'Find calls and ask the owner about compatibility.'
            : '检索调用位置，请负责人确认兼容要求。'
          : english
            ? 'Analyze calls and clarify the name if needed.'
            : '分析调用影响，必要时追问一次接口名。'}
        {suggestedInterface && (
          <div>
            {english ? 'Can auto-reply with ' : '可自动补充 · '}
            <code>{suggestedInterface}</code>
          </div>
        )}
      </div>
      <small>
        {english
          ? 'Send the question, identities, scope, manifest hash and expiry. Paths and code stay local.'
          : '发送问题、身份、范围、清单哈希和到期时间。路径和代码留在本机。'}
      </small>
      <details>
        <summary>
          {file.path} · {english ? 'Search only · Participants only' : '仅检索 · 仅参与者可见'}
        </summary>
        <div>
          {task.requester.principalId} / {task.requester.projectId} → {task.collaborator.endpoint}
        </div>
        <small>{task.requester.fingerprint}</small>
        <small>{task.collaborator.fingerprint}</small>
        <div>
          {english ? 'Local source snapshot' : '本地源码快照'} · {file.bytes} B ·{' '}
          {new Date(snapshot.expiresAt).toLocaleString()}
        </div>
        <pre>{JSON.stringify(snapshot, null, 2)}</pre>
      </details>
    </>
  );
}
