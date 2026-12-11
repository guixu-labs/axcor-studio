import { useEffect, useRef, useState } from 'react';
import type {
  ExperimentInsightDetails,
  ExperimentInsightUploadTarget,
  SharedExperiment,
} from '../../shared/sharedExperiment';
import type { Messages } from '../i18n';

export function ExperimentInsight({
  remote,
  record,
  messages,
  onUpdate,
  onOpen,
}: {
  remote: string;
  record: SharedExperiment;
  messages: Messages['experimentInsight'];
  onUpdate: (record: SharedExperiment) => void;
  onOpen: (path: string) => void;
}): JSX.Element {
  const [details, setDetails] = useState<ExperimentInsightDetails>();
  const [target, setTarget] = useState<ExperimentInsightUploadTarget>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const { id } = record.report;
  const { tip } = record;
  const client = window.executionBackend;
  useEffect(() => {
    let current = true;
    setDetails(undefined);
    void client.experimentInsightDetails(remote, id, tip).then(
      result => {
        if (current) setDetails(result);
      },
      () => {
        if (current) setDetails({ status: 'unavailable', canUpload: false });
      },
    );
    return () => {
      current = false;
    };
  }, [client, remote, id, tip]);

  async function act(operation: () => Promise<void>): Promise<void> {
    setPending(true);
    setError('');
    try {
      await operation();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      setError(
        detail.includes('AXCOR_EXPERIMENT_INSIGHT_LINK_FAILED')
          ? messages.linkFailed
          : detail.includes('AXCOR_EXPERIMENT_CONFLICT')
            ? messages.conflict
            : detail,
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="experiment-insight">
      <h3>{messages.title}</h3>
      <p role="status">{details ? messages.status[details.status] : messages.loading}</p>
      {error && <p role="alert">{error}</p>}
      {details?.canUpload && !target && (
        <button
          type="button"
          className="secondary-button"
          disabled={pending}
          onClick={() => void act(async () => setTarget(await client.prepareExperimentInsight(remote, id, tip)))}
        >
          {messages.upload}
        </button>
      )}
      {target && (
        <form
          aria-busy={pending}
          onSubmit={event => {
            event.preventDefault();
            void act(async () => {
              onUpdate(await client.uploadExperimentInsight(remote, id, tip, target.sessionId, target.submitter));
              setTarget(undefined);
            });
          }}
        >
          <p>{messages.uploadNotice}</p>
          <p>
            {messages.session} · <code>{target.sessionId}</code>
          </p>
          <label className="run-config-field">
            <span>{messages.submitter}</span>
            <input
              className="run-config-input"
              required
              maxLength={100}
              disabled={pending}
              value={target.submitter}
              onChange={event => setTarget({ ...target, submitter: event.target.value })}
            />
          </label>
          <div className="workbench-dialog-actions">
            <button
              type="button"
              className="secondary-button"
              disabled={pending}
              onClick={() => setTarget(undefined)}
            >
              {messages.cancel}
            </button>
            <button type="submit" className="primary-button" disabled={pending || !target.submitter.trim()}>
              {pending ? messages.uploading : messages.confirm}
            </button>
          </div>
        </form>
      )}
      {details?.status === 'available' && (
        <button
          type="button"
          className="secondary-button"
          disabled={pending}
          onClick={() =>
            void act(async () => {
              const result = await client.openExperimentInsight(remote, id, tip);
              if (!mounted.current) return;
              if (result.path) onOpen(result.path);
              else setDetails({ status: result.status, canUpload: false });
            })
          }
        >
          {pending ? messages.opening : messages.open}
        </button>
      )}
      {record.insight && details && details.status !== 'available' && (
        <button
          type="button"
          className="secondary-button"
          disabled={pending}
          onClick={() =>
            void act(async () => {
              const result = await client.experimentInsightDetails(remote, id, tip, true);
              if (mounted.current) setDetails(result);
            })
          }
        >
          {messages.retry}
        </button>
      )}
    </section>
  );
}
