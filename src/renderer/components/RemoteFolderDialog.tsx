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
  const [draft, setDraft] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState('');
  const request = useRef(0);
  const browse = async (path: string) => {
    const id = ++request.current;
    setLoading(true);
    setError('');
    try {
      const result = await window.startup.browseRemote(path);
      if (id !== request.current) return;
      setDirectory(result);
      setDraft(undefined);
    } catch (reason) {
      if (id === request.current) setError(String(reason));
    } finally {
      if (id === request.current) setLoading(false);
    }
  };
  useEffect(() => {
    dialog.current?.showModal();
    void browse(config.root);
  }, [config.root]);
  const path = directory?.path ?? config.root;
  const input = draft ?? path;
  const target = input.trim().replace(/\/+$/, '') || (input.trim() ? '/' : '');
  const busy = loading || opening;
  const validPath = () => {
    if (target.startsWith('/')) return true;
    setError(english ? 'Enter an absolute path.' : '请输入以 / 开头的绝对路径。');
    return false;
  };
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
      <form
        className="remote-folder-path"
        onSubmit={event => {
          event.preventDefault();
          if (!busy && target && validPath()) void browse(target);
        }}
      >
        <input
          aria-label={english ? 'Remote path' : '远程路径'}
          placeholder={english ? 'Enter an absolute path' : '输入远程绝对路径'}
          value={input}
          spellCheck={false}
          readOnly={opening}
          onChange={event => {
            // A slow directory response must not replace a newly typed path.
            request.current++;
            setLoading(false);
            setDraft(event.target.value);
            setError('');
          }}
        />
        <button type="submit" className="secondary-button" disabled={busy || !target}>
          {english ? 'Go' : '前往'}
        </button>
      </form>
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
          disabled={busy || !target || target === '/' || target === config.root}
          onClick={async () => {
            if (!validPath()) return;
            setOpening(true);
            try {
              await select(target);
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
