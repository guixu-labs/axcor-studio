import { localRunTime } from './ExperimentNotes';
import type { ScoreSnapshot, WorkflowScore } from '../../shared/workflowScore';
import './experiment-score-details.css';
import { explainScore } from '../../shared/experimentComparison';
import { messages as locales, type Messages } from '../i18n';

export function scoreLabel(snapshot: ScoreSnapshot | undefined, messages: Messages) {
  if (!snapshot) return messages.catalog.scoreMissing;
  const copy = messages.workflowScore;
  return (
    (snapshot.config.memberCount ? copy.memberMean : snapshot.review === 'none' ? copy.rule : copy.total) +
    ' ' +
    snapshot.total
  );
}

export function ExperimentScore({
  snapshot,
  messages,
  compact = false,
}: {
  snapshot?: ScoreSnapshot;
  messages: Messages;
  compact?: boolean;
}) {
  if (!snapshot) return null;
  const copy = messages.workflowScore;
  const { config } = snapshot;
  return (
    <section aria-label={copy.snapshot} className="experiment-score">
      <div className="score-overview">
        <div className="score-value">
          <strong>
            {snapshot.config.memberCount ? copy.memberMean : snapshot.review === 'none' ? copy.rule : copy.total}{' '}
            <b>{snapshot.total}</b>
          </strong>
          {!compact && (
            <>
              <small>
                {copy.review} {copy[snapshot.review]} {snapshot.reviewer}
              </small>
              <time dateTime={snapshot.scoredAt}>{localRunTime(snapshot.scoredAt)}</time>
            </>
          )}
        </div>
        <div className="score-measures">
          {snapshot.dimensions.map(item => {
            const index = Number(item.id.slice(1)) - 1;
            return (
              <div key={item.id}>
                <span>{copy.names[index]}</span>
                <b>{item.score ?? (item.status === 'not-applicable' ? copy.notApplicable : copy.unavailable)}</b>
                {item.score != null && <meter min={0} max={100} value={item.score} aria-label={copy.names[index]} />}
              </div>
            );
          })}
        </div>
      </div>
      {!compact && (
        <>
          <ScoreExplanation score={snapshot} messages={messages} />
          <details>
            <summary>{copy.settings}</summary>
            <p>
              Insight {config.insightVersion} · {config.scorerVersion} · {copy.rule}{' '}
              {config.ruleItemVersion ?? copy.unavailable} · {config.profile?.name ?? copy.defaultProfile}{' '}
              {config.profile?.id} {config.promptVersion}
            </p>
            <p>
              {copy.weights} ·{' '}
              {Object.entries(config.weights)
                .map(([id, value]) => id + ' ' + value)
                .join(' · ') || copy.unavailable}
            </p>
            {!!snapshot.models?.length && (
              <p>
                {messages.catalog.scoreModels} · {snapshot.models.join(' / ')}
              </p>
            )}
            {snapshot.inputHash && (
              <p>
                {messages.catalog.inputHash} · SHA-256 · {snapshot.inputHash}
              </p>
            )}
            <p>SHA-256 · {config.definitionsHash ?? copy.unavailable}</p>
            <p>
              {copy.resources} · {snapshot.totalTokens ?? copy.unavailable} Token ·{' '}
              {snapshot.durationMs ?? copy.unavailable} ms
            </p>
          </details>
        </>
      )}
    </section>
  );
}

export function ScoreExplanation({
  score: snapshot,
  messages,
}: {
  score: WorkflowScore | ScoreSnapshot;
  messages: Messages;
}) {
  const copy = messages.workflowScore;
  const { config, coverage, vetoed } = snapshot;
  const zh = messages === locales['zh-CN'];
  const explanation = explainScore(snapshot);
  const pct = (value: number) => Number((value * 100).toFixed(2)) + '%';
  return (
    <details className="score-explanation">
      <summary>
        {zh ? '评分依据' : 'Score breakdown'} ·{' '}
        {vetoed
          ? zh
            ? '触发否决'
            : 'Veto applied'
          : coverage == null
            ? copy.unavailable
            : (zh ? '覆盖度 ' : 'Coverage ') + pct(coverage)}
      </summary>
      {vetoed ? (
        <p>
          {zh
            ? 'Insight 触发否决，总分归零。维度分仅用于诊断。'
            : 'Insight vetoed the run. The total is zero. Dimension scores are diagnostic.'}
        </p>
      ) : explanation ? (
        <>
          <p>
            {zh
              ? '参与计分的维度加权后乘以覆盖度。应评项中未完成的评审会降低覆盖度。'
              : 'The weighted score is multiplied by coverage. Missing required reviews reduce coverage.'}
          </p>
          <strong>
            {explanation.weighted} × {pct(coverage!)} ≈ {snapshot.total}
          </strong>
          <p>
            {zh
              ? '贡献值按导出的权重近似计算，四舍五入可能产生差异。'
              : 'Contributions use the exported weights and may differ due to rounding.'}
          </p>
        </>
      ) : (
        <p>
          {zh
            ? '快照无法核实总分计算过程。请查看有权限访问的 Insight 评分卡。'
            : 'This snapshot cannot verify the calculation. See the Insight scorecard if authorized.'}
        </p>
      )}
      <table>
        <thead>
          <tr>
            <th>{zh ? '维度' : 'Dimension'}</th>
            <th>{zh ? '得分' : 'Score'}</th>
            <th>{copy.weights}</th>
            <th>{zh ? '贡献（约）' : 'Approx. points'}</th>
          </tr>
        </thead>
        <tbody>
          {snapshot.dimensions.map(item => {
            const weight = config.weights[item.id];
            return (
              <tr key={item.id}>
                <td>{copy.names[Number(item.id.slice(1)) - 1] ?? item.id}</td>
                <td>{item.score ?? (item.status === 'not-applicable' ? copy.notApplicable : copy.unavailable)}</td>
                <td>{weight == null ? '—' : pct(weight)}</td>
                <td>{explanation?.points.get(item.id) ?? '—'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p>
        {zh
          ? '破折号表示未参与加权或缺少计算依据。判分证据见 Insight 评分卡。'
          : 'A dash means excluded or insufficient data. Evidence is available in the Insight scorecard.'}
      </p>
    </details>
  );
}
