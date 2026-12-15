import { useEffect, useState } from 'react';
import type { ExperimentDiffSide, ExperimentDiffResult, ExperimentDiffRequest } from '../../shared/experimentDiff';
import type { Workspace } from '../../shared/workspace';
import { messages as locales, type Messages } from '../i18n';
import type { CatalogEntry } from './ExperimentCatalog';
import { useReportError } from './WorkbenchErrorDialog';
import { EvidenceChangeDialog } from './EvidenceChangeDialog';
import type { EvidenceFileChange } from '../../shared/runEvidence';

function selector(entry: CatalogEntry): ExperimentDiffSide {
  if ('remote' in entry) {
    const {
      record: { report, tip },
      remote,
    } = entry;
    return {
      id: report.id,
      runId: report.runId,
      createdAt: report.runCreatedAt,
      source: report.sourceCommit,
      snapshot: report.snapshotCommit,
      shared: { remote, tip },
    };
  }
  const data = entry.local;
  return {
    id: data.experimentId,
    runId: data.runId,
    createdAt: data.runCreatedAt,
    source: data.sourceCommit,
    snapshot: data.snapshotTree ?? (data.experiment?.state === 'committed' ? data.experiment.commit : undefined),
  };
}

export function ExperimentFileDiff({
  entries,
  messages,
  workspace,
  target,
  onlyChanges,
}: {
  entries: CatalogEntry[];
  messages: Messages;
  workspace: Workspace;
  target: ExperimentDiffRequest['target'];
  onlyChanges: boolean;
}) {
  const [a, b] = entries.map(selector);
  const zh = messages === locales['zh-CN'];
  if (
    (workspace.kind === 'ssh' && !workspace.connected) ||
    entries.some(entry => 'local' in entry && entry.local.linkedSource)
  )
    return <p>{messages.catalog.offline}</p>;
  if (!a.source || !b.source) return <p>{messages.catalog.missing}</p>;
  if (target === 'workflow' && a.source === b.source)
    return <p>{zh ? '工作流版本一致' : 'Identical workflow versions'}</p>;
  if (target === 'artifacts' && (!a.snapshot || !b.snapshot))
    return (
      <p>
        {zh
          ? '缺少最终快照。指标对比中仍可查看已有变更清单。'
          : 'Missing final snapshot. See available changes in Metrics.'}
      </p>
    );
  const request = { a, b, target };
  return (
    <FileChanges
      key={JSON.stringify([workspace.id, request])}
      messages={messages}
      workspaceId={workspace.id}
      request={request}
      onlyChanges={onlyChanges}
    />
  );
}

function FileChanges({
  messages,
  workspaceId,
  request,
  onlyChanges,
}: {
  messages: Messages;
  workspaceId: string;
  request: ExperimentDiffRequest;
  onlyChanges: boolean;
}) {
  const [initial] = useState(request);
  const [result, setResult] = useState<ExperimentDiffResult>();
  const [preview, setPreview] = useState<EvidenceFileChange>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [limit, setLimit] = useState(100);
  const report = useReportError();
  const zh = messages === locales['zh-CN'];
  useEffect(() => {
    let active = true;
    setFailed(false);
    void window.workbench
      .experimentDiff(workspaceId, initial)
      .then(data => {
        if (active) setResult(data);
      })
      .catch(error => {
        if (active) {
          setFailed(true);
          report(error);
        }
      });
    return () => {
      active = false;
    };
  }, [workspaceId, initial, report, attempt]);
  const inspect = async (file: string) => {
    setBusy(true);
    try {
      const response = await window.workbench.experimentDiff(workspaceId, { ...initial, file });
      setPreview(response.files[0]);
    } catch (error) {
      report(error);
    } finally {
      setBusy(false);
    }
  };
  if (failed)
    return (
      <button className="secondary-button" onClick={() => setAttempt(attempt + 1)}>
        {zh ? '重试' : 'Retry'}
      </button>
    );
  if (!result) return <p role="status">{messages.sharedExperiment.loading}</p>;
  const { files, equal } = result;
  return (
    <div className="experiment-file-diff">
      <p>
        {initial.target === 'workflow'
          ? zh
            ? '来源版本文件变更'
            : 'Changes between source versions'
          : zh
            ? '两次实验变更路径的最终快照'
            : 'Final snapshots of paths changed by either run'}{' '}
        · {messages.comparison.different} {files.length}
        {initial.target === 'artifacts' && ' · ' + messages.comparison.equal + ' ' + equal.length}
      </p>
      {files.length === 0 && <p>{messages.comparison.unchanged}</p>}
      {files.slice(0, limit).map(change => (
        <button
          className="evidence-event"
          key={change.path}
          disabled={busy}
          onClick={() => void inspect(change.path)}
        >
          <span className="experiment-file-status" data-kind={change.kind}>
            {messages.evidence.fileChange[change.kind]}
          </span>
          <code>{change.path}</code>
          <span className="evidence-event-open">{messages.evidence.viewChange}</span>
        </button>
      ))}
      {!onlyChanges &&
        equal.slice(0, Math.max(0, limit - files.length)).map(file => (
          <div className="evidence-event" key={file}>
            <span>{messages.comparison.equal}</span>
            <code>{file}</code>
          </div>
        ))}
      {files.length + (onlyChanges ? 0 : equal.length) > limit && (
        <button className="secondary-button" onClick={() => setLimit(limit + 100)}>
          {messages.evidence.moreFiles}
        </button>
      )}
      {preview && (
        <EvidenceChangeDialog
          labels={{ ...messages.evidence, changeBefore: 'A', changeAfter: 'B' }}
          change={preview}
          onClose={() => setPreview(undefined)}
        />
      )}
    </div>
  );
}
