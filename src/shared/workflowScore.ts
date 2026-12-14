export interface WorkflowScore {
  runId: string;
  computedAt: string;
  total: number | null;
  dimensions: { id: string; score: number | null; reason?: string; status: string }[];
  review: 'none' | 'completed' | 'partial';
  reviewer?: string;
  totalTokens?: number;
  config: {
    insightVersion: string;
    scorerVersion: string;
    ruleItemVersion?: number;
    profile?: { id: string; name: string } | null;
    weights: Record<string, number>;
    definitions: unknown[];
    outdated?: string | null;
    promptVersion?: string;
  };
}
