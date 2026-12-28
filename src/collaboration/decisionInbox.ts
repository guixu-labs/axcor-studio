import { isDeepStrictEqual } from 'node:util';
import type { AgentIdentity, CompatibilityDecision, DecisionInbox, DecisionItem } from '../shared/collaboration';
import { isFollowUp, validDecision } from './followUps';
import { type PeerDirectory, TASK_ID } from './peerDirectory';

type Pending = DecisionItem & { revision: number; requestHash: string };
const PIN = /^[a-f0-9]{64}$/;
const refresh = 'The pending question changed or expired. Refresh the inbox before deciding.';

function validRequester(value: AgentIdentity) {
  return (
    value &&
    Object.keys(value).length === 4 &&
    typeof value.fingerprint === 'string' &&
    PIN.test(value.fingerprint) &&
    [value.agentId, value.projectId, value.principalId].every(
      id => typeof id === 'string' && /^[\w-][\w.-]{0,63}$/.test(id),
    )
  );
}

function validItem(value: unknown): value is Pending {
  const item = value as Pending;
  if (
    !item ||
    typeof item.taskId !== 'string' ||
    !TASK_ID.test(item.taskId) ||
    !validRequester(item.requester) ||
    !Number.isSafeInteger(item.expiresAt) ||
    typeof item.requestHash !== 'string' ||
    !PIN.test(item.requestHash) ||
    !Number.isSafeInteger(item.evidenceCount) ||
    item.evidenceCount < 1 ||
    item.evidenceCount > 20 ||
    !Array.isArray(item.sites) ||
    item.sites.length !== Math.min(3, item.evidenceCount) ||
    !item.sites.every(
      site => typeof site === 'string' && site.length > 0 && [...site].length <= 240 && !/\p{Cc}/u.test(site),
    )
  )
    return false;
  const turn = item.question;
  return isFollowUp(turn) && turn.kind === 'compatibility' && !turn.answer && turn.revision === item.revision;
}

function readResponse(response: { code: number; body: string }, owner: AgentIdentity) {
  if ([404, 409, 410].includes(response.code)) throw Error(refresh);
  if (response.code !== 200) throw Error('Check receiver access and project grants. HTTP ' + response.code);
  const data = JSON.parse(response.body);
  if (data?.protocolVersion !== 2 || !isDeepStrictEqual(data.collaborator, owner))
    throw Error('Unexpected receiving identity. Check your collaboration configuration.');
  return data;
}

// The UI picks a displayed question. Only the host keeps the full routing and version binding.
export class OwnerInbox {
  private current?: { owner: AgentIdentity; pending: Map<string, Pending> };
  constructor(
    private readonly peers: PeerDirectory,
    private readonly workspaceId: string,
  ) {}

  async read(): Promise<DecisionInbox | undefined> {
    const receiver = await this.peers.receiver();
    if (!receiver) {
      this.current = undefined;
      return;
    }
    const owner = receiver.identity;
    const { items } = readResponse(await receiver.read(), owner);
    if (!Array.isArray(items) || items.length > 64 || !items.every(validItem)) throw Error('Invalid receiver inbox.');
    const pending = new Map<string, Pending>();
    const visible: DecisionItem[] = [];
    for (const item of items) {
      const { taskId, requester, question, expiresAt, evidenceCount, sites } = item;
      if (expiresAt <= Date.now()) continue;
      if (pending.has(question.id) || requester.fingerprint === owner.fingerprint) throw Error('Invalid inbox item.');
      pending.set(question.id, item);
      visible.push({ taskId, requester, question, expiresAt, evidenceCount, sites });
    }
    this.current = { owner, pending };
    return structuredClone({ collaborator: owner, workspaceId: this.workspaceId, items: visible });
  }

  async decide(input: CompatibilityDecision): Promise<void> {
    const current = this.current;
    const item = current?.pending.get(input?.questionId);
    if (
      !current ||
      !item ||
      input.workspaceId !== this.workspaceId ||
      input.owner !== current.owner.fingerprint ||
      item.expiresAt <= Date.now()
    )
      throw Error(refresh);
    const { choice, text, questionId } = input;
    if (!validDecision(choice, text))
      throw Error('Select a decision. Notes must be a single line of up to 500 characters.');
    const receiver = await this.peers.receiver();
    if (!receiver || !isDeepStrictEqual(receiver.identity, current.owner)) throw Error(refresh);
    const { requester, revision, requestHash, taskId } = item;
    const body = JSON.stringify({
      requester: requester.fingerprint,
      questionId,
      revision,
      requestHash,
      choice,
      text,
    });
    const result = readResponse(await receiver.decide(taskId, body), current.owner);
    const turn = Array.isArray(result.followUps) && result.followUps.at(-1);
    if (
      result.taskId !== taskId ||
      !isDeepStrictEqual(result.requester, requester) ||
      result.requestHash !== requestHash ||
      result.revision !== revision + 1 ||
      result.status !== (choice === 'decline' ? 'blocked' : 'completed') ||
      !isFollowUp(turn) ||
      !isDeepStrictEqual(turn, { ...item.question, answer: turn.answer }) ||
      turn.answer?.choice !== choice ||
      turn.answer.text !== text
    )
      throw Error('The decision could not be verified. Refresh the inbox to check its status.');
    this.current?.pending.delete(questionId);
  }
}
