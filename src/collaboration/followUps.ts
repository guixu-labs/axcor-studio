import { isDeepStrictEqual } from 'node:util';
import { parseDocument } from 'yaml';
import type { CollaborationTask, FollowUp, InterfaceReply } from '../shared/collaboration';

export function isSymbol(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 128 && /^[a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)*$/.test(value);
}

// Only a named interface in the question or a single explicit scalar in the reviewed snapshot is eligible.
export function suggestedInterface(question: string, workflow: string, owner?: string) {
  if (/`|[a-zA-Z_0-9]\s*\(/.test(question)) return;
  // Only ignore the paired principal when the phrase explicitly addresses them.
  question = question.replace(
    /(?:和|与|跟|请|找|让)\s*[@＠]?([\w.-]+)(?=\s*(?:确认|核对|沟通|讨论|检查))|^[@＠]([\w.-]+)(?=[\s,，:：])/g,
    (phrase, name: string, mention: string) =>
      (name || mention).toLowerCase() === owner?.toLowerCase() ? ' ' : phrase,
  );
  const names = new Set<string>();
  for (const match of question.matchAll(/(?<![\w.])([a-zA-Z_][\w.]*)\s*(?:接口|\binterface\b)/gi))
    names.add(match[1]);
  for (const match of question.matchAll(/(?:接口|\bAPI\b)\s*[:：]?\s*([a-zA-Z_][\w.]*)/gi)) names.add(match[1]);
  // A separate identifier in a keyword-only parameter change can accompany one explicit interface.
  if (names.size === 1)
    question = question.replace(
      /(?:把|将)\s*[a-zA-Z_]\w*\s*(?:参数)?改[成为](?:必须|仅)?(?:使用)?关键字(?:传参|参数)/g,
      ' ',
    );
  const identifiers = question.match(/[a-zA-Z_][\w.]*/g)?.filter(word => !/^(?:api|interface)$/i.test(word)) ?? [];
  if (names.size) {
    const [name] = names;
    if (names.size === 1 && isSymbol(name) && identifiers.length && identifiers.every(id => id === name)) return name;
    return;
  }
  if (identifiers.some(id => /[_.]/.test(id))) return;
  try {
    // Snapshot redaction replaces an entire line, including its key and indentation.
    const doc = parseDocument(workflow.replace(/^\[REDACTED\]$/gm, '# redacted'));
    const name = doc.get('interface');
    if (!doc.errors.length && !doc.warnings.length && isSymbol(name)) return name;
  } catch {
    // The user can still answer manually when the workflow is not parseable.
  }
}

export function checkReply(task: CollaborationTask, reply: InterfaceReply) {
  const turn = task.followUps?.at(-1);
  if (
    task.status !== 'waiting_human' ||
    !task.interaction ||
    !turn ||
    turn.kind !== 'interface' ||
    turn.answer ||
    task.delivery?.cancelling ||
    task.delivery?.pendingReply ||
    turn.id !== reply?.questionId ||
    !(reply.choice === 'decline' ? reply.text === '' : reply.choice === 'provide' && isSymbol(reply.text))
  )
    throw Error('Check the pending question and enter one Python interface name, such as submit_task.');
  return { questionId: turn.id, choice: reply.choice, text: reply.text };
}

export function automaticReply(task: CollaborationTask) {
  const turn = task.followUps?.at(-1);
  const name = task.delivery?.suggestedInterface;
  if (
    task.interaction &&
    task.status === 'waiting_human' &&
    turn?.kind === 'interface' &&
    !turn.answer &&
    !task.delivery?.cancelling &&
    !task.delivery?.pendingReply &&
    !task.error &&
    isSymbol(name) &&
    name !== turn.symbol
  )
    return { questionId: turn.id, choice: 'suggest' as const, text: name };
}

function timestamp(value: unknown) {
  return (
    typeof value === 'string' &&
    value.length <= 40 &&
    /^\d{4}-\d\d-\d\dT/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

export function validDecision(choice: string, text: string) {
  if (choice === 'decline') return text === '';
  return (
    ['keep', 'migrate'].includes(choice) &&
    typeof text === 'string' &&
    text === text.trim() &&
    [...text].length <= 500 &&
    !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(text)
  );
}

export function isFollowUp(value: unknown): value is FollowUp {
  const turn = value as FollowUp;
  if (
    !turn ||
    typeof turn.id !== 'string' ||
    !/^[a-f0-9]{32}$/.test(turn.id) ||
    !timestamp(turn.askedAt) ||
    !Number.isSafeInteger(turn.revision) ||
    turn.revision < 1 ||
    Object.keys(turn).some(k => !['id', 'kind', 'reason', 'symbol', 'askedAt', 'revision', 'answer'].includes(k))
  )
    return false;
  const { kind, reason, symbol, answer } = turn;
  if (answer !== undefined && (!answer || !timestamp(answer.at) || Object.keys(answer).length !== 3)) return false;
  if (kind === 'compatibility')
    return (
      ['add', 'remove', 'rename', 'signature'].includes(reason) &&
      isSymbol(symbol) &&
      (!answer || validDecision(answer.choice, answer.text))
    );
  if (
    kind !== 'interface' ||
    !(reason === 'missing' ? symbol === undefined : reason === 'unmatched' && isSymbol(symbol))
  )
    return false;
  return (
    !answer ||
    (answer.choice === 'decline'
      ? answer.text === ''
      : ['suggest', 'provide'].includes(answer.choice) && isSymbol(answer.text))
  );
}

type Response = { status: string; revision: number; followUps?: unknown; evidence: unknown[] };

// Same precedence as query_symbol in the receiver. A decision must concern the requested name.
function requestedSymbol(question: string) {
  const names = new Set<string>();
  for (const match of question.matchAll(/`([a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)*)`/g)) names.add(match[1]);
  if (!names.size) {
    for (const match of question.matchAll(/(?<![\w.])([a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)*)\s*\(/g)) names.add(match[1]);
  }
  const [name] = names;
  return names.size === 1 && isSymbol(name) ? name : undefined;
}

export function readFollowUps(task: CollaborationTask, { status, revision, followUps, evidence }: Response) {
  const previous = task.followUps ?? [];
  const pending = task.delivery?.pendingReply;
  const waiting = status === 'waiting_human';
  const confirmation = task.interaction === 'confirm_compatibility';
  if (
    followUps === undefined &&
    !waiting &&
    (!previous.length || status === 'cancelled') &&
    !(status === 'completed' && confirmation)
  )
    return;
  if (
    !task.interaction ||
    !Array.isArray(followUps) ||
    followUps.length < Math.max(1, previous.length) ||
    followUps.length > 2 ||
    !followUps.every(isFollowUp) ||
    status === 'cancelled'
  )
    throw Error('Invalid follow-up sequence.');
  const turns: FollowUp[] = followUps;
  if (turns[0].symbol !== requestedSymbol(task.question)) throw Error('Unexpected follow-up target.');
  for (const [i, turn] of turns.entries()) {
    const old = previous[i];
    const { answer, ...question } = turn;
    const last = i === turns.length - 1;
    if (
      (old && !isDeepStrictEqual(old, old.answer ? turn : question)) ||
      (i &&
        (turn.kind !== 'compatibility' ||
          turns[0].kind !== 'interface' ||
          turns[0].id === turn.id ||
          turn.symbol !== turns[0].answer?.text ||
          turns[0].revision >= turn.revision)) ||
      (!answer ? !last || !waiting || turn.revision !== revision : turn.revision >= revision || (last && waiting)) ||
      (answer?.choice === 'decline' && (!last || status !== 'blocked'))
    )
      throw Error('Inconsistent question or answer.');
    if (turn.kind === 'interface') {
      if (
        !old?.answer &&
        (answer || pending) &&
        (!pending ||
          pending.questionId !== turn.id ||
          pending.choice !== answer?.choice ||
          pending.text !== answer.text)
      )
        throw Error('Unexpected interface reply.');
      if (!answer && evidence.length) throw Error('Unexpected partial evidence.');
    } else if (
      !confirmation ||
      !last ||
      !evidence.length ||
      (answer && status !== (answer.choice === 'decline' ? 'blocked' : 'completed'))
    ) {
      throw Error('Unexpected compatibility decision.');
    }
  }
  if (confirmation && status === 'completed' && turns.at(-1)?.kind !== 'compatibility')
    throw Error('Missing compatibility decision.');
  return turns;
}
