import { baselineFingerprint } from '../shared/personalBaseline';
import { setTimeout as delay } from 'node:timers/promises';
import type { BackendRun } from '../executionBackend/api';
import type { RunEvidenceCollector } from '../executionBackend/runEvidence';
import type { OptimizationEvent } from '../shared/ideAgent';
import type { LocalExperiment, RunEvidence } from '../shared/runEvidence';
import { compare, scoreOf, controlScore } from './ideAgentExperiments';

export function optimizationControl(records: LocalExperiment[], workflow: string, id: string, personal = false) {
  const row = records.find(item => item.experimentId === id);
  if (
    !row ||
    !/^[a-f0-9]{64}$/.test(id) ||
    row.workflowPath !== workflow ||
    !Number.isFinite(Date.parse(row.runCreatedAt))
  )
    return;
  const snapshot = controlScore(row);
  if (!snapshot) return;
  // Freeze only comparison inputs. Never retain artifacts or logs while the run is in flight.
  const { experimentId, runId, runCreatedAt, workspaceRoot, projectIdentity, baselineAt, state, outcome } = row;
  return {
    experimentId,
    runId,
    runCreatedAt,
    workspaceRoot,
    projectIdentity,
    baselineAt,
    state,
    outcome,
    workflowPath: workflow,
    ...(personal ? { baselineScoredAt: new Date(snapshot.scoredAt).toISOString() } : {}),
    scoreSnapshot: structuredClone(snapshot),
  };
}

interface Verification {
  control: LocalExperiment & { baselineScoredAt?: string };
  runId: string;
  directory: string;
  commit: string;
  root: string;
  evidence: Pick<RunEvidenceCollector, 'read'>;
  getRun: () => Promise<Pick<BackendRun, 'kind' | 'run_id' | 'work_dir' | 'created_at' | 'status'>>;
  score: (createdAt: string) => Promise<void>;
  current: () => boolean;
  signal: AbortSignal;
  emit: (result: Omit<OptimizationEvent, 'type' | 'workspaceId' | 'runId'>) => void;
  interval?: number;
}

function candidate(job: Verification, createdAt: string, record?: RunEvidence): LocalExperiment | undefined {
  const { control, runId, directory, commit } = job;
  if (
    !record?.experimentId ||
    record.linkedSource ||
    record.sessionEnded ||
    record.executionEnvironment ||
    record.state !== 'ready' ||
    record.outcome !== 'completed' ||
    record.workflowPath !== control.workflowPath ||
    record.sourceCommit !== commit ||
    record.runId !== runId ||
    record.runCreatedAt !== createdAt ||
    record.executionDirectory !== directory ||
    record.inputBaseCommit ||
    record.manual ||
    record.experimentId === control.experimentId ||
    record.runId === control.runId ||
    record.projectIdentity !== control.projectIdentity
  )
    return;
  return { ...record, experimentId: record.experimentId };
}

export async function monitorOptimization(job: Verification) {
  const { runId, control, signal, emit, directory, root } = job;
  const active = () => !signal.aborted && job.current();
  const stopped = () => emit({ stage: signal.reason?.name === 'TimeoutError' ? 'timeout' : 'interrupted' });
  let scoring = false;
  try {
    emit({ stage: 'waiting' });
    let createdAt: string | undefined;
    let observedAt: string | undefined;
    let errors = 0;
    while (active()) {
      if (!createdAt) {
        const run = await job.getRun().catch(() => undefined);
        if (!active()) return stopped();
        if (!run) {
          if (++errors >= 5) return emit({ stage: 'unavailable' });
        } else {
          errors = 0;
          if (
            run.run_id !== runId ||
            (observedAt !== undefined && observedAt !== run.created_at) ||
            run.kind !== 'workflow' ||
            run.work_dir !== directory ||
            !Number.isFinite(Date.parse(run.created_at))
          )
            return emit({ stage: 'unavailable' });
          observedAt = run.created_at;
          if (run.status === 'failed' || run.status === 'stopped')
            return emit({ stage: run.status === 'failed' ? 'failed' : 'cancelled' });
          if (run.status === 'completed') createdAt = run.created_at;
        }
      }
      if (createdAt) {
        const read = (at: string) => job.evidence.read(root, runId, at);
        const report = await read(createdAt);
        if (!active()) return stopped();
        if (report && report.state !== 'collecting') {
          let after = candidate(job, createdAt, report);
          if (!after) return emit({ stage: 'unavailable' });
          if (!scoreOf(after)) {
            scoring = true;
            emit({ stage: 'scoring' });
            await job.score(createdAt);
            if (!active()) return stopped();
            after = candidate(job, createdAt, await read(createdAt));
            if (!active()) return stopped();
            if (!after || !scoreOf(after)) return emit({ stage: 'unscored' });
          }
          const comparison = compare(control, after, control.baselineScoredAt);
          const score = controlScore(after);
          if (
            control.baselineScoredAt &&
            control.workflowPath &&
            control.scoreSnapshot &&
            comparison.comparability === 'direct' &&
            (comparison.after_minus_before.score ?? 0) > 0 &&
            score &&
            !score.vetoed &&
            Number.isFinite(Date.parse(score.scoredAt))
          ) {
            const fingerprint = await baselineFingerprint(control.scoreSnapshot, score);
            if (!active()) return stopped();
            return emit({
              stage: 'done',
              comparison,
              promotion: {
                workflow: control.workflowPath,
                project: control.projectIdentity ?? control.workspaceRoot,
                createdAt,
                fingerprint,
              },
            });
          }
          return emit({ stage: 'done', comparison });
        }
      }
      await delay(job.interval ?? 3000, undefined, { signal });
    }
    stopped();
  } catch {
    if (!active()) return stopped();
    emit({ stage: scoring ? 'unscored' : 'unavailable' });
  }
}
