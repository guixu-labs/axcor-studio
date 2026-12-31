import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  isActiveDelivery,
  needsInterface,
  type CollaborationReview,
  type CollaborationTask,
  type CompatibilityDecision,
  type CompatibilityChoice,
  type DecisionItem,
  type InterfaceReply,
} from '../../shared/collaboration';
import {
  addressedRequest,
  interfaceReply,
  matchingPeers,
  ownerReply,
  type CollaborationProposal,
} from '../../shared/collaborationChat';
import { collaborationDraft, draftCandidates, draftCommand, taskNumber } from '../../shared/collaborationDrafts';
import type { Line } from './AgentSidebar';
import { compatibilityLabels, type InboxState } from './CollaborationInbox';
import { taskError } from './CollaborationPanel';
import type { ReportError } from './WorkbenchErrorDialog';

export type ChatReview =
  | { kind: 'request'; review: CollaborationReview }
  | { kind: 'answer'; task: CollaborationTask; reply: InterfaceReply }
  | { kind: 'decision'; item: DecisionItem; input: CompatibilityDecision };

interface Context {
  workspaceId?: string;
  workflow?: string;
  source: string;
  dirty: boolean;
  english: boolean;
  inbox: InboxState;
  report: ReportError;
  lines: Line[];
  setLines: (update: (previous: Line[]) => Line[]) => void;
}

export function useCollaborationChat({
  workspaceId,
  workflow,
  source,
  dirty,
  english,
  inbox,
  report,
  lines,
  setLines,
}: Context) {
  const [review, setReview] = useState<ChatReview>();
  const [recipient, setRecipient] = useState<string>();
  const [busy, setBusy] = useState(false);
  const operation = useRef<symbol>();
  const sent = useRef(new Set<string>());
  const context = useRef(0);
  const tasks = lines.flatMap(line => (line.type === 'collaboration' ? [line.task] : []));
  const missing = tasks.filter(needsInterface);
  const incoming = inbox.inbox?.items ?? [];
  const notice = useCallback(
    (text: string) => {
      setLines(previous => [...previous.slice(-159), { type: 'notice', text }]);
    },
    [setLines],
  );

  // Only a saved workflow and a live workspace can own a dispatch preview. Never store tokens in chat history.
  useLayoutEffect(() => {
    context.current++;
    setReview(current => (current?.kind === 'request' ? undefined : current));
  }, [workspaceId, workflow, source, dirty]);
  useLayoutEffect(() => {
    operation.current = undefined;
    setBusy(false);
    setReview(undefined);
    setRecipient(undefined);
  }, [workspaceId]);

  const observe = useCallback(
    (task: CollaborationTask) => {
      if (!workspaceId || task.source.workspaceId !== workspaceId || task.protocolVersion !== 2) return;
      setLines(previous => {
        const same = (line: Line) => line.type === 'collaboration' && line.task.id === task.id;
        const old = previous.find(same);
        if (old?.type === 'collaboration' && old.task.updatedAt > task.updatedAt) return previous;
        return [...previous.filter(line => !same(line)).slice(-159), { type: 'collaboration', task }];
      });
      setReview(current => {
        if (current?.kind === 'request' && current.review.task.id === task.id) return;
        if (current?.kind === 'answer' && current.task.id === task.id && !needsInterface(task)) return;
        return current;
      });
    },
    [workspaceId, setLines],
  );

  useEffect(() => {
    if (!workspaceId) return;
    let live = true;
    const unsubscribe = window.collaboration.subscribe(observe);
    void window.collaboration
      .contacts()
      .then(async directory => {
        if (!live || !directory.configured) return;
        setRecipient(directory.peers.length === 1 ? directory.peers[0].collaborator.principalId : '');
        const rows = await window.collaboration.list();
        if (live) rows.filter(isActiveDelivery).reverse().forEach(observe);
      })
      .catch(() => {
        // The next explicit request reads the directory again and reports any configuration failure.
      });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [workspaceId, observe]);

  useEffect(() => {
    if (review?.kind === 'decision' && !inbox.inbox?.items.some(item => item.question.id === review.input.questionId))
      setReview(undefined);
  }, [inbox.inbox, review]);

  async function run(action: (current: () => boolean) => Promise<void>) {
    if (operation.current) return;
    const key = (operation.current = Symbol());
    const current = () => operation.current === key;
    setBusy(true);
    try {
      await action(current);
    } catch (error) {
      if (current()) report(error, english ? 'Check collaboration' : '请核对协作请求');
    } finally {
      if (current()) {
        operation.current = undefined;
        setBusy(false);
      }
    }
  }

  function draftDecision(item: DecisionItem, choice: CompatibilityChoice, text: string) {
    if (!workspaceId || !inbox.inbox) return;
    if (choice !== 'decline' && ([...text].length > 500 || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(text)))
      return report(english ? 'Use a single line of up to 500 characters.' : '回复请写在一行内，最多 500 个字符。');
    setReview({
      kind: 'decision',
      item,
      input: {
        choice,
        text: choice === 'decline' ? '' : text,
        workspaceId,
        owner: inbox.inbox.collaborator.fingerprint,
        questionId: item.question.id,
      },
    });
  }

  function prepare(prompt: string, proposal: CollaborationProposal) {
    if (review)
      return notice(english ? 'Confirm or cancel the current preview first.' : '请先确认发送或取消当前预览。');
    if (proposal.type === 'decision-proposal') {
      // This turn is bound to the inbox item displayed when the user submitted the prompt.
      if (incoming.length === 1) draftDecision(incoming[0], proposal.choice, prompt);
      return;
    }
    if (!workspaceId || !workflow || dirty)
      return report(english ? 'Open and save the current YAML workflow first.' : '请先打开并保存当前 YAML 工作流。');
    const version = context.current;
    void run(async current => {
      const directory = await window.collaboration.contacts();
      if (!current() || context.current !== version) return;
      const matches = matchingPeers(directory.peers, proposal.recipient);
      if (matches.length !== 1) {
        const options = (matches.length ? matches : directory.peers)
          .map(({ collaborator: peer }) => '@' + peer.principalId + '/' + peer.projectId)
          .join(', ');
        if (!options) throw Error(english ? 'Pair a collaborator first.' : '请先配对协作方。');
        return notice(
          (english ? 'Name one paired recipient in your question · ' : '请在问题中指定一位已配对的协作方 · ') +
            options,
        );
      }
      const { collaborator, endpoint } = matches[0];
      const task = await window.collaboration.create({
        workspaceId,
        workflow,
        question: prompt,
        interaction: proposal.interaction,
        peerId: collaborator.fingerprint,
        agentId: collaborator.agentId,
        endpoint,
        allowRead: false,
      });
      if (!current() || context.current !== version) return;
      const prepared = await window.collaboration.captureSnapshot(task.id);
      if (current() && context.current === version) setReview({ kind: 'request', review: prepared });
    });
  }

  function resolve(approved: boolean) {
    if (!review || operation.current) return;
    setReview(undefined);
    void run(async current => {
      if (!approved) {
        if (review.kind === 'request') await window.collaboration.cancel(review.review.task.id);
        if (current()) notice(english ? 'Preview discarded. Nothing sent.' : '已取消预览，未发送。');
        return;
      }
      if (review.kind === 'decision') {
        const { item, input } = review;
        try {
          await window.collaboration.decide(input);
          if (current())
            notice(
              (english ? 'Replied to ' : '已回复 ') +
                item.requester.principalId +
                ' · ' +
                item.question.symbol +
                ' · ' +
                compatibilityLabels[input.choice][english ? 1 : 0],
            );
        } finally {
          if (current()) inbox.refresh();
        }
        return;
      }
      const task =
        review.kind === 'answer'
          ? await window.collaboration.answer(review.task.id, review.reply)
          : await window.collaboration.approveAndSend(review.review.task.id, review.review.token);
      if (current()) display(task);
    });
  }

  function display(task: CollaborationTask) {
    sent.current.add(task.id);
    inbox.observe(task);
    observe(task);
    if (task.error) report(taskError(task, english), task.title);
  }

  function latest(name?: string) {
    void run(async current => {
      const rows = await window.collaboration.list();
      if (!current()) return;
      const task = rows.find(
        item =>
          item.protocolVersion === 2 &&
          item.status !== 'awaiting_approval' &&
          (!name || item.collaborator.principalId.toLowerCase() === name.toLowerCase()),
      );
      if (task) display(task);
      else notice(english ? 'No matching collaboration task yet.' : '暂时没有匹配的协作任务。');
    });
  }

  function cancel(task: CollaborationTask) {
    void run(async current => {
      const updated = await window.collaboration.cancel(task.id);
      if (current()) display(updated);
    });
  }

  function command(prompt: string) {
    if (!workspaceId) return;
    if ((recipient !== undefined || review) && /^(?:确认发送|确认回复|confirm send)[。!！]?$/i.test(prompt))
      return () =>
        review ? resolve(true) : notice(english ? 'No pending preview. Nothing sent.' : '没有待确认的预览，未发送。');
    if (review && /^(?:取消(?:发送|回复|预览)?|cancel)[。!！]?$/i.test(prompt)) return () => resolve(false);
    const draft = draftCommand(prompt);
    if (draft)
      return () => {
        if (review) return notice(english ? 'Confirm or cancel the preview first.' : '请先确认发送或取消当前预览。');
        const matches = workflow ? draftCandidates(tasks, workflow, draft.prefix) : [];
        if (!matches.length)
          return notice(
            english
              ? 'Open the original workflow and ask for collaboration status first.'
              : '请打开原工作流，输入「查看协作结果」调出对应任务，再核对编号。',
          );
        if (matches.length > 1) {
          const options = matches.map(t => '#' + taskNumber(t) + ' ' + t.collaborator.principalId).join(' · ');
          return notice((english ? 'Specify one task number · ' : '请在指令后加上任务编号 · ') + options);
        }
        const version = context.current;
        void run(async current => {
          const task = await window.collaboration.get(matches[0].id);
          if (!current() || context.current !== version) return;
          const result =
            task &&
            task.source.workspaceId === workspaceId &&
            task.source.workflowId === workflow &&
            collaborationDraft(task, draft.tests, english);
          if (!result)
            return notice(
              english
                ? 'A completed chat request with call evidence is required.'
                : '需要已完成且有调用证据的对话任务。请先核对协作进度。',
            );
          setLines(previous => [...previous.slice(-159), { type: 'local-draft', ...result }]);
        });
      };
    const active = tasks.filter(isActiveDelivery);
    if (active.length && /^(?:取消任务|cancel task)$/i.test(prompt))
      return () =>
        active.length === 1
          ? cancel(active[0])
          : notice(english ? 'Cancel on the specific task.' : '有多个进行中的任务，请在对应任务上取消。');
    const prefix = /^(?:回复|reply)\s*#([0-9a-f]{8})\s+/i.exec(prompt);
    const text = prefix ? prompt.slice(prefix[0].length) : prompt;
    const choice = incoming.length && ownerReply(text);
    const answer = missing.length && interfaceReply(text);
    if (prefix || choice || answer)
      return () => {
        if (review) return notice(english ? 'Confirm or cancel the preview first.' : '请先确认发送或取消当前预览。');
        const matches = (id: string) => !prefix || id.startsWith(prefix[1].toLowerCase());
        const items = incoming.filter(item => matches(item.question.id));
        const requests = missing.filter(task => matches(task.followUps!.at(-1)!.id));
        if (choice && items.length === 1 && inbox.inbox) {
          draftDecision(items[0], choice.choice, choice.text);
        } else if (answer && requests.length === 1) {
          const task = requests[0];
          setReview({ kind: 'answer', task, reply: { ...answer, questionId: task.followUps!.at(-1)!.id } });
        } else
          notice(
            english
              ? 'Specify a pending question and reply using its example.'
              : '请按对应待办的示例，带上编号和回复。',
          );
      };
    if (recipient === undefined) return;
    if (/^(?:(?:查看|看看)?协作(?:进度|结果|状态)|collaboration status)[？?。]?$/i.test(prompt))
      return () => latest();
    const query = /^@?([\w.-]+)\s*(?:回复了?吗|怎么说的?|有回复吗)[？?。]?$/.exec(prompt);
    if (query) return () => latest(query[1]);
    const proposal = addressedRequest(prompt);
    if (proposal) return () => prepare(prompt, proposal);
  }
  return {
    busy,
    review,
    resolve,
    prepare,
    observe,
    cancel,
    recipient,
    shownInChat: (id: string) => sent.current.has(id),
    accepts: (prompt: string) => Boolean(command(prompt.trim())),
    handle(prompt: string) {
      const action = command(prompt);
      if (!action) return false;
      setLines(previous => [...previous.slice(-159), { type: 'user', text: prompt }]);
      action();
      return true;
    },
  };
}
