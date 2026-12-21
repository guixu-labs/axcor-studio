import { useLayoutEffect, useRef, useState } from 'react';
import type { OptimizationEvent } from '../../shared/ideAgent';
import { baselineFingerprint, catalogKey, localEnvironment, localExperimentKey } from '../../shared/personalBaseline';
import { flowKey, replaceBaseline, resolveWorkflow, type Preferences } from '../workbench/catalogPreferences';
import { experimentNotes } from './ExperimentNotes';
import { useReportError } from './WorkbenchErrorDialog';

export function AgentBaselinePromotion({
  event,
  english,
  onSaved,
}: {
  event: OptimizationEvent;
  english: boolean;
  onSaved: () => void;
}) {
  const report = useReportError();
  const [step, setStep] = useState<'idle' | 'confirm' | 'saving'>('idle');
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const { promotion, comparison, runId, workspaceId } = event;
  if (!promotion || !comparison) return null;
  const { workflow, project, createdAt, fingerprint } = promotion;
  const { before, after } = comparison;
  const stale = english
    ? 'The baseline or candidate changed or is unavailable. Compare again before updating.'
    : '个人基线或候选实验已变化或不可用，请重新验证后再更新。';
  async function save() {
    setStep('saving');
    try {
      const record = await window.executionBackend.getRunEvidence(runId, createdAt);
      if (!active.current) return;
      if (
        !record?.experimentId ||
        record.experimentId !== after.experiment_id ||
        record.runId !== runId ||
        record.runCreatedAt !== createdAt ||
        record.workflowPath !== workflow ||
        (record.projectIdentity ?? record.workspaceRoot) !== project ||
        record.executionEnvironment ||
        record.linkedSource ||
        record.state !== 'ready' ||
        record.outcome !== 'completed' ||
        record.manual ||
        record.inputBaseCommit ||
        record.sessionEnded ||
        !record.scoreSnapshot
      )
        throw Error(stale);
      const row = { ...record, experimentId: record.experimentId };
      const storage = catalogKey(project);
      const raw = localStorage.getItem(storage);
      if (!raw) throw Error(stale);
      const prefs: Preferences = JSON.parse(raw);
      const path = resolveWorkflow(prefs, workflow);
      const previous = prefs.baselines[flowKey(path)];
      if (
        !previous ||
        previous.id !== before.experiment_id ||
        previous.environment !== localEnvironment(row) ||
        previous.key !== localExperimentKey({ ...row, experimentId: previous.id }) ||
        (await baselineFingerprint(previous.score, record.scoreSnapshot)) !== fingerprint
      )
        throw Error(stale);
      if (!active.current) return;
      // Do not overwrite edits made while the fingerprint was being checked.
      if (localStorage.getItem(storage) !== raw) throw Error(stale);
      const next = replaceBaseline(prefs, path, {
        id: row.experimentId,
        key: localExperimentKey(row),
        environment: localEnvironment(row),
        name: experimentNotes(workspaceId, row).name,
        score: record.scoreSnapshot,
      });
      localStorage.setItem(storage, JSON.stringify(next));
      window.dispatchEvent(new CustomEvent('axcor:baseline-updated', { detail: storage }));
      onSaved();
    } catch (error) {
      if (!active.current) return;
      setStep('idle');
      report(error);
    }
  }
  if (step === 'idle')
    return (
      <button className="agent-inline" onClick={() => setStep('confirm')}>
        {english ? 'Set candidate as personal baseline' : '将候选设为个人基线'}
      </button>
    );
  return (
    <section className="agent-comparison">
      <strong>
        {workflow} · {before.score} → {after.score}
      </strong>
      <small>
        {english
          ? 'Freeze this score and keep the previous baseline in history?'
          : '冻结本次评分并替换个人基线？旧基线将保留在历史中。'}
      </small>
      <div className="agent-actions">
        <button disabled={step === 'saving'} onClick={() => setStep('idle')}>
          {english ? 'Cancel' : '取消'}
        </button>
        <button className="primary-button" disabled={step === 'saving'} onClick={save}>
          {step === 'saving' ? (english ? 'Checking…' : '核对中…') : english ? 'Confirm update' : '确认更新基线'}
        </button>
      </div>
    </section>
  );
}
