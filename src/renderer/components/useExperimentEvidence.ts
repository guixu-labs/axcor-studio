import { useEffect, useState } from 'react';
import type { LocalExperiment } from '../../shared/runEvidence';
import type { Messages } from '../i18n';
import { useReportError } from './WorkbenchErrorDialog';

export function useExperimentEvidence(record: LocalExperiment | undefined, offline: boolean, messages: Messages) {
  const [full, setFull] = useState<LocalExperiment>();
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  const reportError = useReportError();
  useEffect(() => {
    if (!record?.summary || record.linkedSource || offline) {
      setFull(undefined);
      return;
    }
    let current = true;
    setFailed(false);
    setFull(undefined);
    void window.executionBackend
      .getRunEvidence(record.runId, record.runCreatedAt)
      .then(data => {
        if (!current) return;
        if (
          !data ||
          data.experimentId !== record.experimentId ||
          data.runId !== record.runId ||
          data.runCreatedAt !== record.runCreatedAt
        )
          throw new Error(messages.catalog.missing);
        setFull({ ...record, ...data, summary: undefined, experimentId: record.experimentId });
      })
      .catch(error => {
        if (current) {
          setFailed(true);
          reportError(error);
        }
      });
    return () => {
      current = false;
    };
  }, [offline, record, retry, reportError, messages.catalog.missing]);

  return { full: offline ? undefined : full, failed, retry: () => setRetry(value => value + 1) };
}
