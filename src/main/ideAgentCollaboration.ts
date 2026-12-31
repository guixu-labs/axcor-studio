import type { AgentTool } from './ideAgentTurn';
import { proposalFor, type CollaborationProposal } from '../shared/collaborationChat';

export function collaborationTool(prompt: string, propose: (plan: CollaborationProposal) => void): AgentTool {
  return {
    name: 'prepare_collaboration',
    description:
      'Only when the user asks a named peer to assess an interface change. Copy recipient literally from this ' +
      'message. Use interaction confirm_compatibility for an owner decision or clarify for analysis. ' +
      'Studio will preview the original question. Never claim it was sent or approved.',
    effect: 'read',
    parameters: { recipient: { type: 'string' }, interaction: { type: 'string' } },
    async execute({ recipient, interaction }) {
      const proposal = proposalFor(prompt, recipient, interaction);
      if (!proposal) return { state: 'failed', error: 'invalid' };
      propose(proposal);
      return 'Proposed only. Studio must verify the recipient and obtain user confirmation. Nothing sent.';
    },
  };
}

// The model sees no inbox data and cannot select a request, write a note or send a decision.
export function decisionTool(propose: (plan: CollaborationProposal) => void): AgentTool {
  return {
    name: 'prepare_compatibility_reply',
    description:
      'Only for a clear user decision on the single pending compatibility request, never for a question. ' +
      'Choose keep for keeping old callers working, migrate for coordinated migration or decline for deferral. ' +
      'Studio previews the user’s own wording and requires confirmation. Never claim it was sent.',
    effect: 'read',
    parameters: { choice: { type: 'string' } },
    async execute({ choice }) {
      if (choice !== 'keep' && choice !== 'migrate' && choice !== 'decline')
        return { state: 'failed', error: 'invalid' };
      propose({ type: 'decision-proposal', choice });
      return 'Decision proposed. Nothing sent. Ask the user to check the preview.';
    },
  };
}
