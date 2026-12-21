import { useEffect, useState } from 'react';
import type { Messages } from '../i18n';
import { useReportError } from './WorkbenchErrorDialog';
import { Hunk } from './GitChanges';

export function GitCommitChanges({ id, commit, messages }: { id: string; commit: string; messages: Messages }) {
  const [files, setFiles] = useState<string[]>();
  const [selected, setSelected] = useState('');
  const [diff, setDiff] = useState<string[] | null>();
  const report = useReportError();
  const m = messages.versionPage;
  useEffect(() => {
    let active = true;
    void window.workbench
      .commitFiles(id, commit)
      .then(items => {
        if (!active) return;
        setFiles(items);
        setSelected(items[0] ?? '');
      })
      .catch(error => {
        if (active) {
          setFiles([]);
          report(error);
        }
      });
    return () => {
      active = false;
    };
  }, [id, commit, report]);
  useEffect(() => {
    if (!selected) return;
    let active = true;
    void window.workbench
      .commitDiff(id, commit, selected)
      .then(result => {
        if (active) setDiff(result);
      })
      .catch(error => {
        if (active) {
          setDiff(null);
          report(error);
        }
      });
    return () => {
      active = false;
    };
  }, [id, commit, selected, report]);
  if (!files) return <p>{m.refreshing}</p>;
  if (!files.length) return <p>{m.noChanges}</p>;
  return (
    <div className="git-preview git-commit-diff">
      <div className="git-path">
        <strong>
          {m.changes} · {files.length}
        </strong>
        <select
          className="sidebar-input"
          aria-label={m.changes}
          value={selected}
          onChange={e => {
            setSelected(e.target.value);
            setDiff(undefined);
          }}
        >
          {files.map(path => (
            <option key={path}>{path}</option>
          ))}
        </select>
      </div>
      <div className="git-pair git-columns">
        <strong>{m.beforeCommit}</strong>
        <strong>{commit.slice(0, 8)}</strong>
      </div>
      <div className="git-patch">
        {diff === undefined ? (
          <p>{m.refreshing}</p>
        ) : diff === null ? (
          <p>{m.noDiff}</p>
        ) : (
          diff.map((text, i) => <Hunk key={i} text={text} noNewline={messages.evidence.noNewline} />)
        )}
      </div>
    </div>
  );
}
