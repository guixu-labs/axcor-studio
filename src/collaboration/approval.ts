import { isDeepStrictEqual } from 'node:util';
import { isAgentWorkflow } from '../shared/ideAgent';
import type {
  CollaborationDraft,
  CollaborationPeer,
  CollaborationTask,
  CollaborationTaskInput,
  CollaboratorRequest,
  EvidenceSnapshot,
} from '../shared/collaboration';
import { collaboratorEndpoint } from './collaboratorAdapter';

// The renderer selects a workflow and a recipient. Only the host constructs the capability set.
export function taskInput(
  draft: CollaborationDraft,
  workspaceId: string,
  peer?: CollaborationPeer,
): CollaborationTaskInput {
  const { workflow, agentId, allowRead } = draft;
  if (draft.workspaceId !== workspaceId) throw Error('Collaboration workspace changed.');
  if (
    !isAgentWorkflow(workflow) ||
    !/\.ya?ml$/i.test(workflow) ||
    /[:\p{Cc}\p{Cf}]|secret|credential|password|token|api[-_]?key|private[-_]?key|node_modules/iu.test(workflow) ||
    workflow.split('/').some(part => part.startsWith('.') || part.endsWith('.') || part.trim() !== part)
  )
    throw Error('Select a non-sensitive workflow in the current workspace.');
  if (typeof agentId !== 'string' || !/^[\w.-]{1,64}$/.test(agentId) || typeof allowRead !== 'boolean')
    throw Error('Invalid collaboration agent or tools.');
  const question = draft.question.trim();
  if (!question || question.length > 4000) throw Error('Enter a question of up to 4000 characters.');
  if (peer && (peer.collaborator.agentId !== agentId || peer.endpoint !== draft.endpoint))
    throw Error('Contact changed. Select the paired agent again.');
  if (draft.interaction !== undefined && (!peer || !['clarify', 'confirm_compatibility'].includes(draft.interaction)))
    throw Error('Select a supported interaction with a paired agent.');
  const endpoint = peer?.endpoint ?? collaboratorEndpoint(draft.endpoint);
  return {
    type: 'interface_impact_analysis',
    title: question.slice(0, 120),
    question,
    ...(draft.interaction && { interaction: draft.interaction }),
    deliverables: ['affected_call_sites', 'compatibility_tests'],
    requester: peer?.requester ?? { principalId: 'local-user', agentId: 'requester-agent' },
    collaborator: peer
      ? { ...peer.collaborator, configId: peer.collaborator.fingerprint, endpoint }
      : { principalId: 'remote-user', agentId, configId: agentId, endpoint },
    source: { workspaceId, workflowId: workflow, paths: [workflow] },
    scope: {
      dataClasses: ['source'],
      tools: allowRead ? ['search', 'read'] : ['search'],
      resultVisibility: 'task_participants',
      approval: 'single_dispatch_confirmation',
    },
    snapshot: {
      mode: 'controlled',
      paths: [workflow],
      maxFiles: 1,
      maxBytes: 256 * 1024,
      retentionDays: 14,
      redaction: 'required',
    },
  };
}

export function checkScope(task: CollaborationTask, workspaceId: string, peer?: CollaborationPeer) {
  if (task.status === 'awaiting_approval' && (task.followUps || task.delivery))
    throw Error('Unexpected task history. Create and review a new task.');
  const { source, question, collaborator, scope } = task;
  const { agentId, endpoint } = collaborator;
  if (!endpoint || !source.workflowId) throw Error('Missing saved recipient or workflow. Create a new task.');
  const input = taskInput(
    {
      workspaceId,
      workflow: source.workflowId,
      question,
      interaction: task.interaction,
      agentId,
      endpoint,
      allowRead: scope.tools.includes('read'),
    },
    workspaceId,
    peer,
  );
  for (const key of Object.keys(input) as (keyof CollaborationTaskInput)[]) {
    if (!isDeepStrictEqual(input[key], task[key])) throw Error('Scope changed. Create and review a new task.');
  }
  if (task.protocolVersion !== (peer ? 2 : 1)) throw Error('Collaboration protocol changed. Create a new task.');
  return { id: agentId, name: agentId, endpoint, timeoutMs: 60_000 };
}

// Keep local workspace IDs, connection settings, history and file contents out of the wire format.
export function requestFor(task: CollaborationTask, snapshot: EvidenceSnapshot): CollaboratorRequest {
  const { id, type, question, deliverables, requester, source, scope } = task;
  return {
    protocolVersion: task.protocolVersion,
    task: {
      id,
      type,
      question,
      deliverables,
      requester,
      scope,
      collaborator: { agentId: task.collaborator.agentId },
      source: { workflowId: source.workflowId, paths: source.paths },
    },
    snapshot,
  };
}
