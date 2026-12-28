import { useState } from 'react';
import { CheckCircle, Clock, Question } from '@phosphor-icons/react';
import type { CollaborationInteraction, CollaborationTask, InterfaceReply } from '../../shared/collaboration';
import { compatibilityLabels } from './CollaborationInbox';

export type InteractionOption = CollaborationInteraction | 'off';

export function defaultInteraction(question: string): InteractionOption {
  const confirmation = /确认.{0,16}兼容|兼容.{0,10}确认|\bconfirm\b.{0,32}\bcompatibility\b/i;
  const negative = /无需|不必|不需|不用|不要|暂不|别.{0,6}确认|\b(?:no|not|without|don't)\b/i;
  return confirmation.test(question) && !negative.test(question) ? 'confirm_compatibility' : 'clarify';
}

const modes = {
  off: ['只分析', 'Analyze only'],
  clarify: ['按需追问', 'Clarify'],
  confirm_compatibility: ['负责人确认', 'Ask owner'],
};

export function InteractionOptions({
  mode,
  select,
  english,
  busy,
}: {
  mode: InteractionOption;
  select: (mode: InteractionOption) => void;
  english: boolean;
  busy: boolean;
}) {
  const hints = {
    off: ['不追问，适用于旧版 v2 接收服务。', 'Skip questions. Works with older v2 receivers.'],
    clarify: ['缺少调用证据时，只追问一次接口名。', 'Ask once for the interface if no call is found.'],
    confirm_compatibility: [
      '按需追问接口名，找到调用后请对方确认兼容要求。',
      'Clarify the name if needed, then ask the owner about compatibility.',
    ],
  };
  return (
    <div className="collaboration-modes">
      <div className="collaboration-choices" role="group" aria-label={english ? 'Interaction' : '协作方式'}>
        {(Object.keys(modes) as InteractionOption[]).map(value => (
          <button
            type="button"
            key={value}
            disabled={busy}
            aria-pressed={mode === value}
            onClick={() => select(value)}
          >
            {modes[value][english ? 1 : 0]}
          </button>
        ))}
      </div>
      <small>{hints[mode][english ? 1 : 0]}</small>
    </div>
  );
}

const actions = {
  keep: ['保持旧调用方式可用，为下列调用补充回归测试。', 'Keep existing calls working and add regression tests.'],
  migrate: ['先约定切换版本，再更新下列调用和测试。', 'Agree on a cutover release, then update calls and tests.'],
  decline: [
    '兼容要求尚未确定，先与负责人核对再做破坏性变更。',
    'Clarify requirements before making breaking changes.',
  ],
};

export function CollaborationFollowUp({
  task,
  english,
  busy,
  reply,
}: {
  task: CollaborationTask;
  english: boolean;
  busy: boolean;
  reply: (answer: InterfaceReply) => void;
}) {
  const [name, setName] = useState('');
  const turn = task.followUps?.at(-1);
  if (!turn || task.delivery?.cancelling) return null;
  const owner = task.collaborator.principalId;
  const index = english ? 1 : 0;
  const answer = turn.answer;
  const first = task.followUps?.[0];
  const provided = first?.kind === 'interface' && first.answer?.choice !== 'decline' && first.answer;
  const waiting = task.status === 'waiting_human';
  if (waiting && turn.kind === 'interface') {
    if (task.delivery?.pendingReply)
      return <small>{english ? 'Reply saved. Waiting to reconnect.' : '补充已保存，恢复连接后继续。'}</small>;
    const introduction = turn.symbol
      ? (english ? 'No authorized call found for ' : '授权范围内未找到 ') + turn.symbol
      : english
        ? 'Which interface should I check?'
        : '需要检查哪个接口？';
    return (
      <div className="collaboration-question follow-up">
        <strong>
          <Question size={16} /> {introduction}
        </strong>
        <label>
          {english ? 'Interface name' : '补充接口名'}
          <input
            maxLength={128}
            placeholder="submit_task"
            disabled={busy}
            value={name}
            onChange={e => setName(e.target.value)}
          />
        </label>
        <small>
          {english
            ? `Send only this name to ${owner}. No additional access.`
            : `只向 ${owner} 补充这个名称，仍按原范围检索。`}
        </small>
        <div className="collaboration-actions">
          <button
            className="secondary-button"
            disabled={busy}
            onClick={() => reply({ questionId: turn.id, choice: 'decline', text: '' })}
          >
            {english ? 'Cannot provide' : '无法补充'}
          </button>
          <button
            className="primary-button"
            disabled={busy || !name.trim()}
            onClick={() => reply({ questionId: turn.id, choice: 'provide', text: name.trim() })}
          >
            {english ? 'Send and resume' : '补充并继续'}
          </button>
        </div>
      </div>
    );
  }
  const decision =
    turn.kind === 'compatibility' &&
    answer &&
    answer.choice !== 'provide' &&
    answer.choice !== 'suggest' &&
    answer.choice;
  if (!provided && !waiting && !decision && !answer) return null;
  return (
    <div className="collaboration-question follow-up">
      {provided && (
        <small>
          {provided.choice === 'suggest'
            ? english
              ? 'Agent supplied'
              : 'Agent 已自动补充'
            : english
              ? 'You supplied'
              : '你已补充'}{' '}
          · <code>{provided.text}</code>
        </small>
      )}
      {waiting && (
        <strong>
          <Clock size={16} />{' '}
          {english
            ? `Asked ${owner} about compatibility. You can keep working.`
            : `已请 ${owner} 确认兼容要求。可以关闭面板，继续开发。`}
        </strong>
      )}
      {decision && (
        <>
          <strong>
            <CheckCircle size={16} /> {owner} · {compatibilityLabels[decision][index]}
          </strong>
          {answer?.text && <blockquote>{answer.text}</blockquote>}
          <div>
            {english ? 'Next step' : '下一步'} · {actions[decision][index]}
          </div>
        </>
      )}
      {turn.kind === 'interface' && answer?.choice === 'decline' && (
        <span>{english ? 'No interface provided. Analysis stopped.' : '未补充接口名，已停止分析。'}</span>
      )}
    </div>
  );
}
