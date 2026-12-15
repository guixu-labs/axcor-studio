import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

export const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

type ErrorAction = { label: string; run: () => void };
export type ReportError = (error: unknown, title?: string, action?: ErrorAction) => void;
type WorkbenchError = { message: string; title?: string; action?: ErrorAction };

export const WorkbenchErrorContext = createContext<ReportError>(() => {
  throw new Error('WorkbenchErrorContext is missing.');
});

export function useReportError(): ReportError {
  return useContext(WorkbenchErrorContext);
}

export function useWorkbenchErrors() {
  const [errors, setErrors] = useState<WorkbenchError[]>([]);
  const reportError = useCallback<ReportError>((error, title, action) => {
    const message = errorMessage(error);
    setErrors(previous =>
      previous.some(item => item.message === message && item.title === title)
        ? previous
        : [...previous, { message, title, action }],
    );
  }, []);
  const dismissError = useCallback(() => setErrors(previous => previous.slice(1)), []);
  return { error: errors[0], reportError, dismissError };
}

export function WorkbenchErrorDialog({
  error,
  defaultTitle,
  closeLabel,
  onClose,
}: {
  error?: WorkbenchError;
  defaultTitle: string;
  closeLabel: string;
  onClose: () => void;
}): JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const message = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!error || !dialog.current || dialog.current.open) return;
    dialog.current.showModal();
    if (message.current) message.current.scrollTop = 0;
    close.current?.focus();
  }, [error]);

  return (
    <dialog
      ref={dialog}
      className="workbench-dialog"
      aria-labelledby="workbench-error-title"
      aria-describedby="workbench-error-message"
      onClose={onClose}
    >
      <h2 id="workbench-error-title">{error?.title ?? defaultTitle}</h2>
      <p id="workbench-error-message" className="workbench-error-message" ref={message} tabIndex={0}>
        {error?.message}
      </p>
      <form className="workbench-dialog-actions" method="dialog">
        {error?.action && (
          <button type="submit" className="secondary-button" onClick={error.action.run}>
            {error.action.label}
          </button>
        )}
        <button className="primary-button" type="submit" ref={close}>
          {closeLabel}
        </button>
      </form>
    </dialog>
  );
}
