import { Folder } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { remoteWorkspaceLabel, type DockerDirectory, type RemoteWorkspaceConfig } from '../../shared/workspace';

export function RemoteFolderDialog({
  config,
  english,
  close,
  select,
}: {
  config: RemoteWorkspaceConfig;
  english: boolean;
  close: () => void;
  select: (path: string) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [directory, setDirectory] = useState<DockerDirectory>();
  const [loading, setLoading] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState('');
  const browse = async (path: string) => {
    setLoading(true);
    setError('');
    try {
      setDirectory(await window.startup.browseRemote(path));
    } catch (reason) {
      setError(String(reason));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    dialog.current?.showModal();
    void browse(config.root);
  }, [config.root]);
  const path = directory?.path ?? config.root;
  const busy = loading || opening;
  return (
    <dialog
      ref={dialog}
      className="workbench-dialog remote-folder"
      aria-labelledby="remote-folder-title"
      onCancel={event => {
        if (opening) event.preventDefault();
      }}
      onClose={close}
    >
      <h2 id="remote-folder-title">{english ? 'Open remote folder' : '打开远程文件夹'}</h2>
      <p>{remoteWorkspaceLabel(config, path)}</p>
      <div className="remote-folder-list" aria-busy={loading}>
        {path !== '/' && (
          <button disabled={busy} onClick={() => void browse(path.slice(0, path.lastIndexOf('/')) || '/')}>
            ↑ {english ? 'Parent folder' : '上一级'}
          </button>
        )}
        {loading ? (
          <p>{english ? 'Loading…' : '正在加载…'}</p>
        ) : (
          directory?.children.map(name => (
            <button key={name} disabled={busy} onClick={() => void browse((path === '/' ? '' : path) + '/' + name)}>
              <Folder />
              {name}
            </button>
          ))
        )}
        {!loading && directory?.children.length === 0 && <p>{english ? 'No subfolders' : '没有子文件夹'}</p>}
      </div>
      {error && (
        <p role="alert" className="workbench-error-message">
          {error}
        </p>
      )}
      <div className="workbench-dialog-actions">
        <button className="secondary-button" disabled={opening} onClick={close}>
          {english ? 'Cancel' : '取消'}
        </button>
        <button
          className="primary-button"
          disabled={busy || !directory || path === '/' || path === config.root}
          onClick={async () => {
            setOpening(true);
            try {
              await select(path);
            } finally {
              setOpening(false);
            }
          }}
        >
          {english ? 'Open' : '打开'}
        </button>
      </div>
    </dialog>
  );
}
