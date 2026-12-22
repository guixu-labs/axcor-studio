import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { previewBaseline } from '../../shared/experimentComparison';
import type { FrozenBaseline } from '../../shared/personalBaseline';
import { catalogKey, flowKey, resolveWorkflow } from '../../shared/personalBaseline';
import { restoreBaseline, savePersonalBaseline, type Preferences } from '../workbench/catalogPreferences';
import { useReportError } from './WorkbenchErrorDialog';
import './baselineHistory.css';

interface Props {
  project: string;
  workflow: string;
  english: boolean;
  showReceipt?: boolean;
}

export function BaselineHistory(props: Props) {
  const [restored, setRestored] = useState<number>();
  const report = useReportError();
  const [snapshot, setSnapshot] = useState<Preferences>();
  const title = props.english ? 'Baseline history' : '基线历史';
  function show() {
    try {
      const raw = localStorage.getItem(catalogKey(props.project));
      const prefs: Preferences | null = raw ? JSON.parse(raw) : null;
      if (!prefs?.history?.[flowKey(resolveWorkflow(prefs, props.workflow))]?.length)
        throw Error(props.english ? 'No baseline history available.' : '未找到可用的基线历史。');
      const history = prefs.history[flowKey(resolveWorkflow(prefs, props.workflow))];
      if (
        !Array.isArray(history) ||
        history.some(
          item =>
            !Number.isFinite(item?.score?.total) ||
            typeof item.name !== 'string' ||
            typeof item.score.runId !== 'string',
        )
      )
        throw Error(props.english ? 'Invalid baseline history.' : '基线历史数据无效。');
      setSnapshot(prefs);
    } catch (error) {
      report(error);
    }
  }
  return (
    <>
      <button className="agent-inline" onClick={show}>
        {title}
      </button>
      {props.showReceipt && restored !== undefined && (
        <small role="status">
          {props.english ? 'Restored' : '已恢复'} · {restored}
        </small>
      )}
      {snapshot &&
        createPortal(
          <HistoryDialog
            {...props}
            snapshot={snapshot}
            onRestored={setRestored}
            close={() => setSnapshot(undefined)}
            title={title}
          />,
          document.body,
        )}
    </>
  );
}

function HistoryDialog({
  project,
  workflow,
  english,
  snapshot,
  close,
  title,
  onRestored,
}: Props & {
  snapshot: Preferences;
  onRestored: (score: number) => void;
  close: () => void;
  title: string;
}) {
  const report = useReportError();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    dialog.current?.showModal();
  }, []);
  const [busy, setBusy] = useState(false);
  const [selected, select] = useState<number>();
  const path = resolveWorkflow(snapshot, workflow);
  const key = flowKey(path);
  const current = snapshot.baselines[key];
  const history = snapshot.history[key];
  const t = (zh: string, en: string) => (english ? en : zh);
  async function confirm(index: number) {
    setBusy(true);
    try {
      const rows = await window.executionBackend.listLocalExperiments();
      if (!dialog.current?.open) return;
      const storage = catalogKey(project);
      const prefs: Preferences | null = JSON.parse(localStorage.getItem(storage) ?? 'null');
      if (
        !prefs ||
        resolveWorkflow(prefs, workflow) !== path ||
        JSON.stringify(prefs.baselines[key]) !== JSON.stringify(current) ||
        JSON.stringify(prefs.history[key]) !== JSON.stringify(history)
      )
        throw Error(t('基线已变更，请重新打开基线历史。', 'Baseline changed. Reopen baseline history.'));
      const next = restoreBaseline(prefs, project, workflow, index, rows);
      if (!next)
        throw Error(
          t(
            '无法核对原实验。仅可恢复当前工作流仍存在的本地实验。',
            'Could not verify the original experiment. Only existing local runs of this workflow can be restored.',
          ),
        );
      savePersonalBaseline(storage, next);
      onRestored(history[index].score.total);
      dialog.current.close();
    } catch (error) {
      if (!dialog.current?.open) return;
      dialog.current.close();
      report(error);
    }
  }
  return (
    <dialog ref={dialog} className="workbench-dialog baseline-history" aria-label={title} onClose={close}>
      <h2>{title}</h2>
      <p>
        {workflow} · {t('当前基线', 'Current baseline')} {current?.score.total ?? '—'}
      </p>
      <div className="baseline-snapshots">
        {history
          .map(({ name, score, key: rowKey }, i) => {
            const same = current?.key === rowKey && JSON.stringify(score) === JSON.stringify(current.score);
            return (
              <label key={i}>
                <input
                  type="radio"
                  name="snapshot"
                  checked={selected === i}
                  disabled={busy || same}
                  onChange={() => select(i)}
                />
                <span>
                  {name}
                  <small>
                    {score.runId} · {t('冻结评分', 'Scored')} {new Date(score.scoredAt).toLocaleString()}
                  </small>
                </span>
                <strong>{score.total}</strong>
              </label>
            );
          })
          .reverse()}
      </div>
      {selected !== undefined && <RestorePreview current={current} selected={history[selected]} english={english} />}
      <p>
        {selected === undefined
          ? t('选择一条历史记录，预览恢复后的变化。', 'Select a snapshot to preview changes.')
          : t(
              '恢复后会保留原基线，不会改变实验评分。',
              'Keeps the previous baseline and leaves experiment scores unchanged.',
            )}
      </p>
      <div className="workbench-dialog-actions">
        <button onClick={() => dialog.current?.close()}>{t('取消', 'Cancel')}</button>
        <button
          className="primary-button"
          disabled={busy || selected === undefined}
          onClick={() => selected !== undefined && confirm(selected)}
        >
          {busy ? t('核对中…', 'Checking…') : t('确认恢复基线', 'Restore baseline')}
        </button>
      </div>
    </dialog>
  );
}

function RestorePreview({
  current,
  selected,
  english,
}: {
  current?: FrozenBaseline;
  selected: FrozenBaseline;
  english: boolean;
}) {
  const t = (zh: string, en: string) => (english ? en : zh);
  const preview = previewBaseline(current, selected);
  const note = {
    direct: t('评分条件一致', 'Matching scoring conditions'),
    reference: t(
      '仅供参考。输入、模型或环境不同或缺失，或包含成员均分。',
      'Reference only. Inputs, models or environments differ or are missing, or scores include member averages.',
    ),
    incompatible: t('评分规则不同或无法核实，不计算分差。', 'Different or unverified scoring rules. No score delta.'),
    missing: t('未设置当前基线，仅显示历史快照。', 'No current baseline. Showing the selected snapshot only.'),
  };
  const rows = [
    [t('评分', 'Score'), preview.score],
    [t('耗时 (ms)', 'Time (ms)'), preview.duration],
    ['Token', preview.tokens],
  ] as const;
  return (
    <section className="baseline-preview" aria-live="polite">
      <table aria-label={t('恢复预览', 'Restore preview')}>
        <thead>
          <tr>
            <th scope="col">{t('指标', 'Metric')}</th>
            <th scope="col">{t('当前', 'Current')}</th>
            <th scope="col">{t('所选历史', 'Selected')}</th>
            <th scope="col">{t('历史 − 当前', 'Selected − current')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, { current, selected, delta }]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              <td>{current ?? '—'}</td>
              <td>{selected ?? '—'}</td>
              <td>{delta === undefined ? '—' : delta > 0 ? '+' + delta : delta}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <small>
        {preview.sameExperiment && t('同一实验的不同评分快照。', 'Snapshots of the same experiment. ')}
        {note[preview.level]}
      </small>
    </section>
  );
}
