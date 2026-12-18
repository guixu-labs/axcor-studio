import { useEffect, useRef, useState } from 'react';
import type { Messages } from '../i18n';

export type Problem = { title: string; reason: string; details?: string; label: string; action: () => void };
export function ProviderProblem({
  problem,
  clear,
  english,
  messages: m,
}: {
  problem: Problem;
  clear: () => void;
  english: boolean;
  messages: Messages;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [copy, setCopy] = useState(english ? 'Copy details' : '复制详情');
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog className="workbench-dialog pv-problem" ref={dialog} aria-label={problem.title} onCancel={clear}>
      <h2>{problem.title}</h2>
      <p>{problem.reason}</p>
      {problem.details && (
        <>
          <div className="pv-row">
            <strong>{english ? 'Technical details' : '技术详情'}</strong>
            <button
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(problem.details!);
                  setCopy(english ? 'Copied' : '已复制');
                } catch {
                  setCopy(english ? 'Select and copy below' : '请手动选择下方内容复制');
                }
              }}
            >
              {copy}
            </button>
          </div>
          <pre className="workbench-error-message" tabIndex={0}>
            {problem.details}
          </pre>
        </>
      )}
      <div className="workbench-dialog-actions">
        <button type="button" className="secondary-button" onClick={clear}>
          {problem.details ? m.errorDialogClose : m.cancel}
        </button>
        <button
          type="button"
          className="primary-button"
          onClick={() => {
            clear();
            problem.action();
          }}
        >
          {problem.label}
        </button>
      </div>
    </dialog>
  );
}
