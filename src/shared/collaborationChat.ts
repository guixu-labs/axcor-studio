import type { CollaborationInteraction, CollaborationPeer, CompatibilityChoice } from './collaboration';

type RequestProposal = {
  type: 'collaboration-proposal';
  recipient: string;
  interaction: CollaborationInteraction;
};
export type CollaborationProposal = RequestProposal | { type: 'decision-proposal'; choice: CompatibilityChoice };

const negative = /无需|不必|不需|不用|不要|暂不|别.{0,6}(?:问|让|找|发|确认)|\b(?:no|not|without|don't)\b/i;
const identifier = /^[\w-][\w.-]{0,63}$/;

export function defaultInteraction(question: string): CollaborationInteraction {
  const confirmation = /确认.{0,24}(?:兼容|影响)|兼容.{0,10}确认|\bconfirm\b.{0,32}\b(?:compatibility|impact)\b/i;
  return confirmation.test(question) && !negative.test(question) ? 'confirm_compatibility' : 'clarify';
}

export function proposalFor(prompt: string, recipient: string, interaction: string): RequestProposal | undefined {
  if (negative.test(prompt) || (interaction !== 'clarify' && interaction !== 'confirm_compatibility')) return;
  const parts = recipient.split('/');
  if (parts.length > 2 || !parts.every(part => identifier.test(part))) return;
  // Never accept a recipient from a model's history, a tool result or a substring of a longer identifier.
  const names = prompt.toLowerCase().match(/[\w-]+(?:[./][\w-]+)*/g);
  if (!names?.includes(recipient.toLowerCase())) return;
  return { type: 'collaboration-proposal', recipient, interaction };
}

// Direct addressing works even when the chat model is unavailable. Other phrasing can use the Agent tool.
export function addressedRequest(prompt: string) {
  const direct = /^[@＠]([\w./-]+)(?=[\s,，:：]|[\u4e00-\u9fff])/.exec(prompt);
  const ask =
    /(?:和|与|跟|请|找|让|问问|问一下|问下)\s*[@＠]?([\w./-]+)\s*(?:帮忙|帮我|确认|核对|检查|评估|分析|看看|查一下)/i;
  const recipient = direct?.[1] ?? ask.exec(prompt)?.[1] ?? /^(?:please\s+)?ask\s+@?([\w./-]+)\s+/i.exec(prompt)?.[1];
  if (recipient) return proposalFor(prompt, recipient, defaultInteraction(prompt));
}

export function matchingPeers(peers: CollaborationPeer[], recipient: string) {
  const [name, project] = recipient.toLowerCase().split('/');
  return peers.filter(
    ({ collaborator: { principalId, agentId, projectId } }) =>
      (!project || project === projectId.toLowerCase()) &&
      [principalId, agentId, projectId].some(value => value.toLowerCase() === name),
  );
}

// A reply is only a draft. The owner reviews the exact choice and note before sending either.
export function ownerReply(text: string): { choice: CompatibilityChoice; text: string } | undefined {
  if (/[?？]|吗|是否|要不要/.test(text)) return;
  if (/^(?:暂不确认|拒绝确认|decline)[。.!！]?$/i.test(text)) return { choice: 'decline', text: '' };
  if (
    /^(?:让他|让对方|请|建议|我们)?\s*(?:先|继续|需要)?(?:保留|保持)(?:向后|旧版)?兼容|^keep (?:it )?compatible\b/i.test(
      text,
    )
  )
    return { choice: 'keep', text };
  if (/^(?:同意|可以|我们)?(?:协同|一起|直接)迁移|^coordinate migration\b/i.test(text))
    return { choice: 'migrate', text };
}

export function interfaceReply(text: string) {
  if (/^(?:无法补充|不补充|cannot provide)[。.!！]?$/i.test(text)) return { choice: 'decline' as const, text: '' };
  const name =
    /^(?:补充(?:接口名)?|接口名?(?:是|为)?|interface\b)\s*[:：]?\s*([a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)*)(?:\(\))?[。！!]?$/i.exec(
      text,
    )?.[1];
  if (name && name.length <= 128) return { choice: 'provide' as const, text: name };
  if (text.length <= 128 && /^[a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)*$/.test(text) && /[_.]/.test(text))
    return { choice: 'provide' as const, text };
}
