import type { CreateRunInput, Run } from '../../shared/protocol';
import { loadWorkbenchState, saveWorkbenchState } from './storage';

export interface Origin {
  id: string;
  name: string;
  runId: string;
}
interface Recipe {
  runtime: CreateRunInput['runtime'];
  parallel?: number;
  programPath?: string;
  isolated?: boolean;
  engine?: string;
  model?: string;
  origin?: Origin;
}
const privateDrafts = new Map<string, CreateRunInput>();
const key = (workspace: string, id: string, time: string) =>
  'experiment-replay:v1:' + JSON.stringify([workspace, id, time]);

export function rememberRun(run: Run, input: CreateRunInput, origin?: Origin) {
  if (!input.workspaceId) return;
  const k = key(input.workspaceId, run.id, run.createdAt);
  // Prompt, variables and reviewer instructions stay in memory for this app session.
  const recipe: Recipe = {
    runtime: input.runtime,
    parallel: input.maxParallel,
    programPath: input.programPath,
    isolated: !!input.evidence,
    engine: input.sessionRuntime ?? input.params?.runtime,
    model: input.model ?? input.params?.model,
    origin,
  };
  saveWorkbenchState(k, recipe);
  privateDrafts.set(k, { ...input, content: undefined });
  if (privateDrafts.size > 100) privateDrafts.delete(privateDrafts.keys().next().value!);
}
export function recipeFor(workspace: string, record: { runId: string; runCreatedAt: string }) {
  const k = key(workspace, record.runId, record.runCreatedAt);
  return { recipe: loadWorkbenchState<Recipe | undefined>(k, undefined), draft: privateDrafts.get(k) };
}

export function submittedSessionPrompt(workspace: string, run: Run) {
  const draft = privateDrafts.get(key(workspace, run.id, run.createdAt));
  return draft?.runtime === 'session' ? draft.prompt?.trim() : undefined;
}
