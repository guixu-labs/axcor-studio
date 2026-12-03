import { useEffect, useRef, useState } from 'react';
import type { Messages } from '../i18n';

interface WorkspaceFileDialogProps {
  file: string;
  folder: boolean;
  dirty: boolean;
  messages: Messages;
  onDismiss: () => void;
  onDelete: () => Promise<void>;
}

export function WorkspaceFileDialog({
  file,
  folder,
  dirty,
  messages: t,
  onDismiss,
  onDelete,
}: WorkspaceFileDialogProps): JSX.Element {
  const label = folder ? t.deleteFolder : t.deleteFile;
  const blocked = dirty && !folder;
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const close = (): void => {
    dialog.current?.close();
    onDismiss();
  };

  return (
    <dialog
      ref={dialog}
      className="workbench-dialog workbench-file-dialog"
      aria-labelledby="workspace-file-action-title"
      aria-describedby="workspace-file-action-path"
      onCancel={event => {
        event.preventDefault();
        if (!busy) close();
      }}
    >
      <form
        onSubmit={async event => {
          event.preventDefault();
          if (busy || blocked) return;
          setBusy(true);
          setError('');
          try {
            await onDelete();
            close();
          } catch (failure) {
            setError(failure instanceof Error ? failure.message : String(failure));
            setBusy(false);
          }
        }}
      >
        <h2 id="workspace-file-action-title">{label}</h2>
        <p id="workspace-file-action-path">{file}</p>
        <p>{folder ? t.deleteFolderMessage : t.deleteFileMessage}</p>
        {folder && dirty && <p>{t.deleteFolderDrafts}</p>}
        {(blocked || error) && <p role="alert">{blocked ? t.saveBeforeFileAction : error}</p>}
        <div className="workbench-dialog-actions">
          <button className="secondary-button" type="button" disabled={busy} onClick={close}>
            {t.cancel}
          </button>
          <button className="primary-button" type="submit" disabled={busy || blocked}>
            {label}
          </button>
        </div>
      </form>
    </dialog>
  );
}
