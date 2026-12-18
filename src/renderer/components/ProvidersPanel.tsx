import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  CaretRight,
  Check,
  Copy,
  Lightning,
  PencilSimple,
  Plus,
  ShieldCheck,
  Trash,
  X,
} from '@phosphor-icons/react';
import {
  credentials,
  fresh,
  providerIdentity,
  providerNamesStorageKey,
  runtimes,
  safeDetail,
  validationOf,
  type Saved,
  type Draft,
} from './providerConfig';
import type { Messages } from '../i18n';
import { loadWorkbenchState, saveWorkbenchState } from '../workbench/storage';
import { errorMessage, useReportError } from './WorkbenchErrorDialog';
import { ProviderProblem, type Problem } from './ProviderProblem';
import './providers.css';

interface Props {
  messages: Messages;
  english: boolean;
  fromRun?: boolean;
  onClose: () => void;
  onSettings: () => void;
  renderSelect: (props: {
    items: typeof runtimes;
    selected: string;
    title: string;
    onSelect: (runtime: string) => void;
  }) => ReactNode;
}
export function ProvidersPanel({ messages: m, english, fromRun, onClose, onSettings, renderSelect }: Props) {
  const reportError = useReportError();
  const modal = useRef<HTMLDialogElement>(null);
  const [rows, setRows] = useState<Saved[]>([]);
  const [stale, setStale] = useState(false);
  const [reading, setReading] = useState(true);
  const [names, setNames] = useState(() => loadWorkbenchState<Record<string, string>>(providerNamesStorageKey, {}));
  const [selected, setSelected] = useState<number>();
  const [active, setActive] = useState<number>();
  const [draft, setDraft] = useState(fresh);
  const [problem, setProblem] = useState<Problem>();
  const [result, setResult] = useState('');
  const [busy, setBusy] = useState('');
  const inFlight = useRef(false);
  const current = rows.find(p => p.provider_index === selected);
  const form = !current || draft.editing;
  const inherited =
    draft.source && draft.source.runtime === draft.runtime && (draft.source.base_url ?? '') === draft.url.trim();
  const example = runtimes.find(item => item.id === draft.runtime) ?? runtimes[0];
  const runtimeName = (id?: string) => runtimes.find(runtime => runtime.id === id)?.label ?? id;
  const nameOf = (p: Saved) => names[p.identity] || p.model || runtimeName(p.runtime);
  const retry = english ? 'Retry' : '重试';
  const refresh = useCallback(async () => {
    setReading(true);
    try {
      const providers = await window.executionBackend.listProviders();
      const hashes = await Promise.all(providers.map(providerIdentity));
      const saved = providers.map((provider, index) => {
        const hash = hashes[index];
        const identity = hashes.indexOf(hash) === index ? hash : hash + '-' + provider.provider_index;
        return { ...provider, identity };
      });
      setRows(saved);
      setStale(false);
      return saved;
    } catch (error) {
      setStale(true);
      // List responses may contain credentials. Only include the operation and status, never the response body.
      const text = errorMessage(error);
      const code = text.match(/(?:HTTP |（|\()([45]\d\d)\b/i)?.[1];
      const reason =
        code === '404'
          ? english
            ? 'The service has no provider endpoint. Check its version and retry.'
            : '服务未提供供应商接口。请检查执行服务版本后重试。'
          : english
            ? 'Check the execution service connection and retry.'
            : '请检查执行服务是否已连接，再重试。';
      setProblem({
        title: english ? 'Cannot load model providers' : '无法读取模型供应商',
        reason,
        details: 'GET /api/v1/auth/keys · ' + (code ? 'HTTP ' + code : 'Connection failed'),
        label: retry,
        action: () => void refresh(),
      });
    } finally {
      setReading(false);
    }
  }, [english, retry]);
  useEffect(() => {
    modal.current?.showModal();
    void refresh();
  }, [refresh]);
  const run = async (kind: string, action: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(kind);
    setResult('');
    try {
      await action();
    } catch (error) {
      const reason = safeDetail(errorMessage(error), [draft.key.trim(), ...rows.map(row => row.key)]);
      reportError(kind === 'test' ? m.providerTestFailed + '：' + reason : reason);
    } finally {
      inFlight.current = false;
      setBusy('');
    }
  };
  const visit = (id?: number) => {
    setSelected(id);
    setResult('');
    if (draft.editing) setDraft(fresh());
  };
  const leave = (next: () => void) => {
    if (busy) return;
    if (!draft.editing && !draft.source && !draft.name && !draft.model && !draft.key && !draft.url) return next();
    setProblem({
      title: english ? 'Discard changes?' : '放弃供应商修改？',
      reason: english ? 'Unsaved provider fields will be lost.' : '尚未保存的供应商内容将被清除。',
      label: english ? 'Discard' : '放弃修改',
      action: next,
    });
  };
  const begin = (source: Saved, editing: boolean) => {
    const open = () => {
      setResult('');
      if (!editing) setSelected(undefined);
      setDraft({
        name: names[source.identity] ?? '',
        runtime: source.runtime ?? 'claude_sdk',
        model: source.model ?? '',
        url: source.base_url ?? '',
        key: '',
        source,
        editing,
      });
    };
    leave(open);
  };
  const change = (patch: Partial<Draft>) => {
    setDraft({ ...draft, ...patch });
    setResult('');
  };
  const execute = (testing: boolean) => {
    const key = draft.key.trim() || (inherited ? draft.source?.key : '') || '';
    if (form && !key) {
      reportError(m.providerKeyRequired);
      return;
    }
    const model = draft.model.trim();
    const address = draft.url.trim();
    void run(testing ? 'test' : 'save', async () => {
      if (testing) {
        const outcome =
          current && !draft.editing
            ? await window.executionBackend.testProvider(current.provider_index)
            : await window.executionBackend.testProviderKey(key, model, address, draft.runtime);
        if (outcome.error) throw new Error(outcome.error);
        if (outcome.success === false) return reportError(m.providerTestFailed);
        setResult(form ? (english ? 'Test passed · Not saved' : '测试通过 · 尚未保存') : m.providerTestPassed);
        return;
      }
      if (stale || reading) return;
      const candidate = credentials({ key, model, base_url: address, runtime: draft.runtime });
      const identity = await providerIdentity(candidate);
      const index = current ? rows.indexOf(current) : rows.length;
      let saved = rows;
      if (!current || (await providerIdentity(current)) !== identity) {
        const items = rows.map(credentials);
        items[index] = candidate;
        const response = await window.executionBackend.saveProviders(items);
        if (!response.ok) throw new Error(response.error || m.providerSaveFailed);
        setDraft(fresh());
        setSelected(undefined);
        setResult(m.providerSaved);
        saved = (await refresh()) ?? [];
      }
      const savedRow = saved[index];
      const aliases = { ...names };
      const name = draft.name.trim();
      const aliasKey = savedRow?.identity ?? identity;
      if (name) aliases[aliasKey] = name;
      else delete aliases[aliasKey];
      setNames(aliases);
      saveWorkbenchState(providerNamesStorageKey, aliases);
      setDraft(fresh());
      setSelected(savedRow?.provider_index);
      setResult(m.providerSaved);
    });
  };
  const testLabel = busy === 'test' ? m.providerTesting : english ? 'Test connection' : '测试连接';
  const feedback = (
    <div className="pv-feedback" role="status">
      {result && <Check />}
      {result}
    </div>
  );
  const icon = (runtime?: string) => <span className="pv-icon" data-runtime={runtime} aria-hidden="true" />;
  const select = (id?: number) => (draft.editing ? leave(() => visit(id)) : visit(id));
  const done = english ? 'Done' : '完成';
  return (
    <>
      <dialog
        ref={modal}
        className="pv"
        aria-label={m.providers}
        onCancel={e => {
          e.preventDefault();
          leave(onClose);
        }}
      >
        <div className="pv-head pv-row">
          <button disabled={!!busy} onClick={() => leave(onSettings)}>
            {m.settings}
          </button>
          <CaretRight />
          <h2>{m.providers}</h2>
          <button disabled={!!busy} onClick={() => leave(onClose)} aria-label={m.errorDialogClose}>
            <X />
          </button>
        </div>
        <div className="pv-body">
          <div className="pv-nav">
            <button aria-pressed={!current} disabled={!!busy} onClick={() => select()}>
              <Plus />
              {english ? 'New provider' : '新建供应商'}
            </button>
            <div className="pv-section">
              {m.providersExisting} · {rows.length}
            </div>
            <div className="pv-list">
              {rows.map(p => {
                const validation = validationOf(p);
                return (
                  <button
                    className="pv-item"
                    key={p.provider_index}
                    onClick={() => select(p.provider_index)}
                    disabled={!!busy || stale || reading}
                    title={nameOf(p) + ' · #' + p.provider_index}
                    aria-pressed={current === p}
                  >
                    {icon(p.runtime)}
                    <span>
                      <strong>{nameOf(p)}</strong>
                      <small>
                        {runtimeName(p.runtime)} · #{p.provider_index}
                      </small>
                    </span>
                    {active === p.provider_index ? (
                      <small>{english ? 'Current' : '当前'}</small>
                    ) : (
                      validation !== 'providerValidated' && <small>{m[validation]}</small>
                    )}
                  </button>
                );
              })}
              {reading && <p>{english ? 'Loading…' : '读取中…'}</p>}
              {!rows.length && !stale && !reading && <p>{english ? 'No providers yet' : '还没有供应商'}</p>}
            </div>
          </div>
          <div className="pv-detail">
            {stale && (
              <div className="pv-row pv-stale">
                {english ? 'List unavailable' : '列表未更新'}
                <button
                  disabled={!!busy || reading}
                  onClick={() =>
                    void run('read', async () => {
                      await refresh();
                    })
                  }
                >
                  {retry}
                </button>
              </div>
            )}
            {form ? (
              <fieldset className="providers-form" disabled={!!busy}>
                <h3>
                  {draft.editing
                    ? english
                      ? 'Edit provider'
                      : '编辑供应商'
                    : english
                      ? 'New provider'
                      : '新建供应商'}
                </h3>
                <div className="pv-form">
                  <label className="full">
                    {m.providerName} <small>{english ? 'Optional' : '选填'}</small>
                    <input
                      aria-label={m.providerName}
                      value={draft.name}
                      onChange={e => change({ name: e.target.value })}
                      placeholder={english ? 'Defaults to model name' : '留空时显示模型名称'}
                    />
                  </label>
                  <div>
                    {m.providerRuntime}
                    <div className="pv-runtime">
                      {icon(draft.runtime)}
                      {renderSelect({
                        items: runtimes,
                        selected: draft.runtime,
                        title: m.providerRuntime,
                        onSelect: runtime => change({ runtime }),
                      })}
                    </div>
                  </div>
                  <label>
                    {m.providerModel}
                    <input
                      aria-label={m.providerModel}
                      value={draft.model}
                      onChange={e => change({ model: e.target.value })}
                      placeholder={example.model}
                    />
                  </label>
                  <label className="full">
                    {m.providerBaseUrl}
                    <input
                      aria-label={m.providerBaseUrl}
                      value={draft.url}
                      onChange={e => change({ url: e.target.value })}
                      placeholder={example.address}
                      spellCheck={false}
                    />
                  </label>
                  <label className="full">
                    {m.providerKey}{' '}
                    <small>
                      {inherited
                        ? english
                          ? 'Leave blank to reuse'
                          : '留空沿用原密钥'
                        : english
                          ? 'Required'
                          : '必填'}
                    </small>
                    <input
                      type="password"
                      aria-label={m.providerKey}
                      required={!inherited}
                      value={draft.key}
                      autoComplete="new-password"
                      placeholder={inherited ? '•••• •••• ••••' : m.providerKey}
                      onChange={e => change({ key: e.target.value })}
                    />
                  </label>
                </div>
                <div className="pv-note">
                  <ShieldCheck />
                  {english ? 'Testing does not save changes.' : '测试连接不会保存修改。'}
                </div>
                <div className="pv-actions pv-row">
                  {draft.editing && (
                    <button
                      onClick={() => {
                        setDraft(fresh());
                        setResult('');
                      }}
                    >
                      {m.cancel}
                    </button>
                  )}
                  <button onClick={() => execute(true)} className="pv-outline">
                    <Lightning />
                    {testLabel}
                  </button>
                  <button onClick={() => execute(false)} disabled={stale || reading} className="pv-primary">
                    {draft.editing ? <Check /> : <Plus />}
                    {draft.editing ? m.save : m.add}
                  </button>
                </div>
                {feedback}
              </fieldset>
            ) : (
              current && (
                <fieldset disabled={!!busy || stale || reading}>
                  <div className="pv-heading pv-row">
                    {icon(current.runtime)}
                    <div>
                      <h3>{nameOf(current)}</h3>
                      <p>
                        {runtimeName(current.runtime)} · #{current.provider_index}
                      </p>
                    </div>
                    <button onClick={() => begin(current, false)}>
                      <Copy />
                      {english ? 'Copy' : '复制'}
                    </button>
                    <button onClick={() => begin(current, true)}>
                      <PencilSimple />
                      {english ? 'Edit' : '编辑'}
                    </button>
                  </div>
                  <dl>
                    {[
                      [m.providerRuntime, runtimeName(current.runtime)],
                      [m.providerModel, current.model],
                      [m.providerBaseUrl, current.base_url],
                      [m.providerKey, current.masked === current.key ? '••••' : current.masked],
                      [english ? 'Validation' : '校验', m[validationOf(current)]],
                    ].map(([title, value]) => (
                      <div key={title}>
                        <dt>{title}</dt>
                        <dd>{value || m.defaultBadge}</dd>
                      </div>
                    ))}
                  </dl>
                  <div className="pv-actions pv-row">
                    <button
                      className="pv-remove"
                      onClick={() =>
                        setProblem({
                          title: english ? 'Delete provider?' : '删除供应商？',
                          reason: String(nameOf(current)),
                          label: m.deleteProvider,
                          action: () =>
                            void run('delete', async () => {
                              await window.executionBackend.deleteProvider(current.provider_index);
                              setSelected(undefined);
                              setActive(undefined);
                              setResult(m.providerDeleted);
                              await refresh();
                            }),
                        })
                      }
                    >
                      <Trash />
                      {m.deleteProvider}
                    </button>
                    <button onClick={() => execute(true)} className="pv-outline">
                      <Lightning />
                      {testLabel}
                    </button>
                    <button
                      className="pv-primary"
                      onClick={() =>
                        void run('activate', async () => {
                          const response = await window.executionBackend.activateProvider(current.provider_index);
                          if (!response.ok) throw new Error(m.providerActivateFailed);
                          setActive(response.activeIndex ?? current.provider_index);
                        })
                      }
                    >
                      {m.providerActive}
                    </button>
                  </div>
                  {feedback}
                </fieldset>
              )
            )}
          </div>
        </div>
        <div className="pv-foot pv-row">
          <button disabled={!!busy} onClick={() => leave(onClose)}>
            {fromRun ? (
              <>
                <ArrowLeft />
                {english ? 'Back to run configuration' : '返回运行配置'}
              </>
            ) : (
              done
            )}
          </button>
        </div>
      </dialog>
      {problem && (
        <ProviderProblem english={english} messages={m} problem={problem} clear={() => setProblem(undefined)} />
      )}
    </>
  );
}
