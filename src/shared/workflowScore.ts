export interface WorkflowScore {
  models?: string[];
  runId: string;
  computedAt: string;
  total: number | null;
  dimensions: { id: string; score: number | null; reason?: string; status: string }[];
  review: 'none' | 'completed' | 'partial';
  reviewer?: string;
  coverage?: number;
  vetoed?: boolean;
  totalTokens?: number;
  config: {
    /** Present only for equal-weight means of legacy Insight member cards. */
    memberCount?: number;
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

export interface ScoreSnapshot {
  runId: string;
  runCreatedAt: string;
  total: number;
  scoredAt: string;
  dimensions: { id: string; score: number | null; status: string }[];
  review: WorkflowScore['review'];
  reviewer?: string;
  coverage?: number;
  vetoed?: boolean;
  totalTokens?: number;
  durationMs?: number;
  inputHash?: string;
  models?: string[];
  config: Omit<WorkflowScore['config'], 'definitions' | 'outdated'> & { definitionsHash?: string };
}
