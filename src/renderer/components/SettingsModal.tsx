import { AgentSettingsPanel } from './AgentSettingsPanel';
import { DEFAULT_EXECUTION_BACKEND_URL } from '../../shared/executionBackendConfig';
import {
  defaultFont,
  defaultTheme,
  fonts,
  themes,
  defaultTypography,
  interfaceSizes,
  editorSizes,
  resolveFont,
  type Typography,
} from '../settings';
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { localeOptions, type LocaleId, type Messages } from '../i18n';
import { loadWorkbenchState, saveWorkbenchState } from '../workbench/storage';
import type { ProviderKey } from '../../shared/executionBackendIpc';
import { errorMessage, useReportError } from './WorkbenchErrorDialog';

export type ThemeId = string;

interface SettingsModalProps {
  initialAgent?: boolean;
  theme: ThemeId;
  typography: Typography;
  onThemeChange: (theme: ThemeId) => void;
  onTypographyChange: (value: Typography) => void;
  locale: LocaleId;
  onLocaleChange: (locale: LocaleId) => void;
  backgroundImage: string;
  backgroundFit: 'cover' | 'contain';
  onBackgroundImageChange: (dataUrl: string) => void;
  onBackgroundFitChange: (fit: 'cover' | 'contain') => void;
  messages: Messages;
  onClose: () => void;
}

const MAX_BACKGROUND_IMAGE_BYTES = 3 * 1024 * 1024;

interface BackgroundImageFieldProps {
  title: string;
  description: string;
  icon: string;
  hasImage: boolean;
  chooseLabel: string;
  removeLabel: string;
  tooLargeError: string;
  readError: string;
  onChange: (dataUrl: string) => void;
}

function BackgroundImageField({
  title,
  description,
  icon,
  hasImage,
  chooseLabel,
  removeLabel,
  tooLargeError,
  readError,
  onChange,
}: BackgroundImageFieldProps): JSX.Element {
  const input = useRef<HTMLInputElement>(null);
  const reportError = useReportError();
  return (
    <div className="settings-field">
      <span className="settings-field-icon" aria-hidden="true">
        {icon}
      </span>
      <div className="settings-field-main">
        <div className="settings-field-title">{title}</div>
        <p className="settings-field-description">{description}</p>
        <div className="settings-field-control">
          <input
            ref={input}
            className="settings-file-input"
            type="file"
            accept="image/*"
            aria-label={title}
            onChange={event => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (!file) return;
              if (file.size > MAX_BACKGROUND_IMAGE_BYTES) {
                reportError(tooLargeError);
                return;
              }
              const reader = new FileReader();
              reader.onload = () => {
                if (typeof reader.result === 'string') onChange(reader.result);
              };
              reader.onerror = () => reportError(reader.error ?? readError);
              reader.readAsDataURL(file);
            }}
          />
          <button className="settings-image-button" type="button" onClick={() => input.current?.click()}>
            {chooseLabel}
          </button>
          {hasImage && (
            <button className="settings-image-button" type="button" onClick={() => onChange('')}>
              {removeLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

interface CustomSelectProps {
  title: string;
  items: Array<{ id: string; label: string; group?: string }>;
  groupLabels?: Record<string, string>;
  selected: string;
  defaultId?: string;
  defaultBadge?: string;
  onSelect: (value: string) => void;
}

function CustomSelect({
  title,
  items,
  groupLabels,
  selected,
  defaultId,
  defaultBadge,
  onSelect,
}: CustomSelectProps): JSX.Element {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const selectedItem = items.find(item => item.id === selected) ?? items[0];
  useEffect(() => {
    const close = (event: MouseEvent): void => {
      if (container.current && !container.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);
  useEffect(() => {
    if (open) container.current?.querySelector<HTMLButtonElement>('[role="option"][aria-selected="true"]')?.focus();
  }, [open]);

  return (
    <div
      className={'custom-select' + (open ? ' open' : '')}
      ref={container}
      onKeyDown={event => {
        if (event.key === 'Escape' && open) {
          event.preventDefault();
          setOpen(false);
          trigger.current?.focus();
        }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        if (!open) {
          setOpen(true);
          return;
        }
        const options = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]'));
        const current = options.indexOf(event.target as HTMLButtonElement);
        const next = Math.min(options.length - 1, Math.max(0, current + (event.key === 'ArrowDown' ? 1 : -1)));
        options[next]?.focus();
      }}
    >
      <button
        className="custom-select-trigger"
        ref={trigger}
        type="button"
        aria-label={title}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(value => !value)}
      >
        <span>{selectedItem?.label}</span>
        <b aria-hidden="true">⌄</b>
      </button>
      {open && (
        <div className="custom-select-menu" role="listbox" aria-label={title}>
          {items.map((item, index) => (
            <Fragment key={item.id}>
              {item.group && item.group !== items[index - 1]?.group && (
                <div className="custom-select-group" role="presentation">
                  {groupLabels?.[item.group] ?? item.group}
                </div>
              )}
              <button
                className={'custom-select-option' + (item.id === selected ? ' selected' : '')}
                role="option"
                aria-selected={item.id === selected}
                type="button"
                onClick={() => {
                  onSelect(item.id);
                  setOpen(false);
                  trigger.current?.focus();
                }}
              >
                <span>{item.label}</span>
                <span className="custom-select-tags">
                  {item.id === defaultId && <em aria-hidden="true">{defaultBadge}</em>}
                  {item.id === selected && <b aria-hidden="true">✓</b>}
                </span>
              </button>
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
}

function SelectField({
  description,
  icon,
  ...select
}: CustomSelectProps & { description: string; icon: string }): JSX.Element {
  return (
    <div className="settings-field">
      <span className="settings-field-icon" aria-hidden="true">
        {icon}
      </span>
      <div className="settings-field-main">
        <div className="settings-field-title">{select.title}</div>
        <p className="settings-field-description">{description}</p>
        <div className="settings-field-control">
          <CustomSelect {...select} />
        </div>
      </div>
    </div>
  );
}

const PROVIDER_RUNTIME_OPTIONS = [
  { id: 'claude_sdk', label: 'Claude SDK' },
  { id: 'claude_cli', label: 'Claude CLI' },
  { id: 'opencode', label: 'OpenCode' },
  { id: 'codex_cli', label: 'Codex CLI' },
];

function validationChip(validation: ProviderKey['worker_validation'], messages: Messages): JSX.Element {
  if (!validation) return <span className="provider-chip provider-chip-untested">{messages.providerUntested}</span>;
  // The backend reports validation either as a success boolean (test responses)
  // or as a status string (persisted provider state).
  if (typeof validation.success === 'boolean') {
    return validation.success ? (
      <span className="provider-chip provider-chip-ok">{messages.providerValidated}</span>
    ) : (
      <span className="provider-chip provider-chip-fail">{messages.providerFailed}</span>
    );
  }
  if (typeof validation.status === 'string' && validation.status !== '') {
    return validation.status === 'valid' ? (
      <span className="provider-chip provider-chip-ok">{messages.providerValidated}</span>
    ) : (
      <span className="provider-chip provider-chip-fail" title={validation.error}>
        {messages.providerFailed}
      </span>
    );
  }
  return <span className="provider-chip provider-chip-untested">{messages.providerUntested}</span>;
}

function providerRuntimeLabel(runtime?: string): string {
  return PROVIDER_RUNTIME_OPTIONS.find(item => item.id === runtime)?.label ?? runtime ?? '';
}

function ProviderFeedback({ result: message }: { result?: string }): JSX.Element {
  return (
    <span className="provider-feedback" title={message}>
      <span role="status">
        {message && (
          <>
            <span aria-hidden="true">✓ </span>
            {message}
          </>
        )}
      </span>
    </span>
  );
}

function ProviderSection({
  icon,
  title,
  children,
  result,
}: {
  icon: string;
  title: string;
  children: ReactNode;
  result?: string;
}): JSX.Element {
  return (
    <section className="settings-field">
      <span className="settings-field-icon" aria-hidden="true">
        {icon}
      </span>
      <div className="settings-field-main">
        <div className="provider-section-heading">
          <h3 className="settings-field-title">{title}</h3>
          <ProviderFeedback result={result} />
        </div>
        <div className="settings-field-control">{children}</div>
      </div>
    </section>
  );
}

const providerNamesStorageKey = 'workbench.providerNames';

async function providerIdentity(provider: ProviderKey): Promise<string> {
  const config = [DEFAULT_EXECUTION_BACKEND_URL, provider.key, provider.runtime, provider.model, provider.base_url];
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(config)));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function ProvidersPanel({ messages }: { messages: Messages }): JSX.Element {
  const reportError = useReportError();
  const [providers, setProviders] = useState<Array<ProviderKey & { identity: string }> | null>(null);
  const [providerNames, setProviderNames] = useState(() =>
    loadWorkbenchState<Record<string, string>>(providerNamesStorageKey, {}),
  );
  const [nameDraft, setNameDraft] = useState('');
  const [listResult, setListResult] = useState<string>();
  const [activeIndex, setActiveIndex] = useState<number>();
  const [key, setKey] = useState('');
  const [model, setModel] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [runtime, setRuntime] = useState('claude_sdk');
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState<string>();
  const [candidateResult, setCandidateResult] = useState<string>();
  const [cardResult, setCardResult] = useState<{ message: string; cardId: string }>();
  const [expandedCard, setExpandedCard] = useState<string | null>(null);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const rows = await window.executionBackend.listProviders();
      setProviders(
        await Promise.all(rows.map(async provider => ({ ...provider, identity: await providerIdentity(provider) }))),
      );
    } catch (refreshError) {
      reportError(refreshError);
    }
  }, [reportError]);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const saveProviderName = (identity: string): void => {
    const names = { ...providerNames };
    const name = nameDraft.trim();
    if (name) names[identity] = name;
    else delete names[identity];
    setNameDraft(name);
    setProviderNames(names);
    saveWorkbenchState(providerNamesStorageKey, names);
  };

  const run = async (
    action: () => Promise<void>,
    report: (result?: string) => void,
    testId?: string,
  ): Promise<void> => {
    setBusy(true);
    setTesting(testId);
    report(undefined);
    try {
      await action();
    } catch (actionError) {
      const detail = errorMessage(actionError);
      reportError(testId ? `${messages.providerTestFailed}：${detail}` : detail);
    } finally {
      setTesting(undefined);
      setBusy(false);
    }
  };

  const providerTestError = (result: { success?: boolean; error?: string }): string | undefined => {
    if (result.error) return `${messages.providerTestFailed}：${result.error}`;
    if (result.success === false) return messages.providerTestFailed;
    return undefined;
  };

  const testCandidate = (): Promise<void> =>
    run(
      async () => {
        const result = await window.executionBackend.testProviderKey(
          key.trim(),
          model.trim(),
          baseUrl.trim(),
          runtime,
        );
        const error = providerTestError(result);
        if (error) reportError(error);
        else setCandidateResult(messages.providerTestPassed);
      },
      setCandidateResult,
      'candidate',
    );

  const addProvider = async (): Promise<void> => {
    if (!key.trim()) {
      setCandidateResult(undefined);
      reportError(messages.providerKeyRequired);
      return;
    }
    await run(async () => {
      const rows = (providers ?? []).map(provider => ({
        key: provider.key,
        ...(provider.model ? { model: provider.model } : {}),
        ...(provider.base_url ? { base_url: provider.base_url } : {}),
        ...(provider.runtime ? { runtime: provider.runtime } : {}),
      }));
      rows.push({
        key: key.trim(),
        ...(model.trim() ? { model: model.trim() } : {}),
        ...(baseUrl.trim() ? { base_url: baseUrl.trim() } : {}),
        runtime,
      });
      const saved = await window.executionBackend.saveProviders(rows);
      if (!saved.ok) {
        reportError(saved.error ?? messages.providerSaveFailed);
        return;
      }
      setKey('');
      setModel('');
      setBaseUrl('');
      setCandidateResult(messages.providerSaved);
      setListResult(undefined);
      await refresh();
    }, setCandidateResult);
  };

  return (
    <div className="settings-fields">
      <ProviderSection icon="＋" title={messages.addProvider}>
        <div className="providers-form">
          <fieldset
            className="providers-form-grid"
            disabled={testing === 'candidate'}
            onChange={() => setCandidateResult(undefined)}
          >
            <div className="run-config-field">
              <span className="run-config-title">{messages.providerRuntime}</span>
              <CustomSelect
                title={messages.providerRuntime}
                items={PROVIDER_RUNTIME_OPTIONS}
                selected={runtime}
                onSelect={value => {
                  setRuntime(value);
                  setCandidateResult(undefined);
                }}
              />
            </div>
            <label className="run-config-field">
              <span className="run-config-title">{messages.providerBaseUrl}</span>
              <input
                className="run-config-input"
                type="text"
                value={baseUrl}
                aria-label={messages.providerBaseUrl}
                onChange={event => setBaseUrl(event.target.value)}
              />
            </label>
            <label className="run-config-field">
              <span className="run-config-title">{messages.providerModel}</span>
              <input
                className="run-config-input"
                type="text"
                value={model}
                aria-label={messages.providerModel}
                onChange={event => setModel(event.target.value)}
              />
            </label>
            <label className="run-config-field">
              <span className="run-config-title">{messages.providerKey}</span>
              <input
                className="run-config-input"
                type="password"
                value={key}
                aria-label={messages.providerKey}
                onChange={event => setKey(event.target.value)}
              />
            </label>
          </fieldset>
          <div className="providers-form-actions">
            <button
              className="settings-image-button provider-test-button"
              type="button"
              disabled={busy}
              aria-busy={testing === 'candidate'}
              onClick={() => void testCandidate()}
            >
              {testing === 'candidate' ? messages.providerTesting : messages.testKey}
            </button>
            <button
              className="settings-image-button"
              type="button"
              disabled={busy}
              onClick={() => void addProvider()}
            >
              {messages.add}
            </button>
            <ProviderFeedback result={candidateResult} />
          </div>
        </div>
      </ProviderSection>
      <ProviderSection icon="☷" title={messages.providersExisting} result={listResult}>
        <div className="provider-list">
          {providers === null && <p className="providers-empty">{messages.providersDescription}</p>}
          {providers?.length === 0 && (
            <p className="providers-empty">
              {messages.providerUntested} — {messages.providersDescription}
            </p>
          )}
          {providers?.map(provider => {
            const cardId = `${provider.provider_index}:${provider.identity}`;
            const isExpanded = cardId === expandedCard;
            const customName = providerNames[provider.identity] ?? '';
            const defaultName =
              [providerRuntimeLabel(provider.runtime), provider.model].filter(Boolean).join(' · ') ||
              messages.defaultBadge;
            const reportCardResult = (result?: string): void =>
              setCardResult(result ? { message: result, cardId } : undefined);
            return (
              <div
                className={
                  'provider-row provider-card' +
                  (provider.provider_index === activeIndex ? ' provider-row-active' : '')
                }
                key={cardId}
              >
                <button
                  className="provider-card-head"
                  type="button"
                  aria-expanded={isExpanded}
                  onClick={() => {
                    setNameDraft(customName);
                    setExpandedCard(isExpanded ? null : cardId);
                  }}
                >
                  <span className="provider-name">{customName || defaultName}</span>
                  {validationChip(provider.worker_validation, messages)}
                  {provider.provider_index === activeIndex && (
                    <span className="provider-chip provider-chip-active">{messages.providerActive}</span>
                  )}
                  <span className="provider-chevron" aria-hidden="true">
                    {isExpanded ? '▾' : '▸'}
                  </span>
                </button>
                {isExpanded && (
                  <div className="provider-card-detail">
                    <form
                      className="provider-name-form"
                      onSubmit={event => {
                        event.preventDefault();
                        saveProviderName(provider.identity);
                      }}
                    >
                      <label className="run-config-field">
                        <span className="run-config-title">{messages.providerName}</span>
                        <input
                          className="run-config-input"
                          value={nameDraft}
                          placeholder={defaultName}
                          onChange={event => setNameDraft(event.target.value)}
                        />
                      </label>
                      <button
                        className="settings-image-button"
                        type="submit"
                        disabled={nameDraft.trim() === customName}
                      >
                        {messages.save}
                      </button>
                    </form>
                    <div className="provider-meta">
                      <span>
                        {messages.providerBaseUrl}：{provider.base_url || messages.defaultBadge}
                      </span>
                      <span>
                        {messages.providerKey}：{provider.masked}
                      </span>
                    </div>
                    <div className="provider-actions">
                      <button
                        className="settings-image-button"
                        type="button"
                        disabled={busy}
                        aria-busy={testing === cardId}
                        onClick={() =>
                          void run(
                            async () => {
                              const result = await window.executionBackend.testProvider(provider.provider_index);
                              const error = providerTestError(result);
                              if (error) {
                                reportError(error);
                                return;
                              }
                              reportCardResult(messages.providerTestPassed);
                              setListResult(undefined);
                              await refresh();
                            },
                            reportCardResult,
                            cardId,
                          )
                        }
                      >
                        {testing === cardId ? messages.providerTesting : messages.testKey}
                      </button>
                      <button
                        className="settings-image-button"
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            const result = await window.executionBackend.activateProvider(provider.provider_index);
                            if (!result.ok) {
                              reportError(messages.providerActivateFailed);
                              return;
                            }
                            setActiveIndex(result.activeIndex ?? provider.provider_index);
                          }, reportCardResult)
                        }
                      >
                        {messages.providerActive}
                      </button>
                      <button
                        className="settings-image-button provider-delete"
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            await window.executionBackend.deleteProvider(provider.provider_index);
                            setExpandedCard(null);
                            setListResult(messages.providerDeleted);
                            await refresh();
                          }, setListResult)
                        }
                      >
                        {messages.deleteProvider}
                      </button>
                      <ProviderFeedback result={cardResult?.cardId === cardId ? cardResult.message : undefined} />
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </ProviderSection>
    </div>
  );
}

const categories = ['general', 'appearance', 'providers', 'ideAgent'] as const;
const themeOptions = ['dark', 'light'].flatMap(group => themes.filter(theme => theme.group === group));

export function SettingsModal({
  initialAgent,
  theme,
  typography,
  locale,
  onThemeChange,
  onTypographyChange,
  onLocaleChange,
  backgroundImage,
  backgroundFit,
  onBackgroundImageChange,
  onBackgroundFitChange,
  onClose,
  messages,
}: SettingsModalProps): JSX.Element {
  const [activeCategory, setActiveCategory] = useState<(typeof categories)[number]>(
    initialAgent ? 'ideAgent' : 'appearance',
  );
  const categoryLabels: Record<(typeof categories)[number], string> = {
    appearance: messages.appearance,
    general: messages.general,
    providers: messages.providers,
    ideAgent: 'IDE Agent',
  };
  const categoryLabel = categoryLabels[activeCategory];
  return (
    <div
      className="settings-backdrop"
      role="presentation"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <header className="settings-header">
          <div className="settings-title">
            <span className="settings-title-glyph" aria-hidden="true">
              ⚙
            </span>
            <h1 id="settings-title">{messages.settings}</h1>
          </div>
          <button className="modal-close" type="button" onClick={onClose} aria-label={messages.settings}>
            ×
          </button>
        </header>
        <div className="settings-body">
          <nav className="settings-nav" aria-label={messages.settings}>
            {categories.map(category => (
              <button
                className={'settings-nav-item' + (activeCategory === category ? ' active' : '')}
                key={category}
                type="button"
                aria-current={activeCategory === category ? 'page' : undefined}
                onClick={() => setActiveCategory(category)}
              >
                {categoryLabels[category]}
              </button>
            ))}
          </nav>
          <div className="settings-content">
            <div className="settings-content-header">
              <h2>{categoryLabel}</h2>
            </div>
            {activeCategory === 'appearance' ? (
              <div className="settings-fields">
                <SelectField
                  title={messages.theme}
                  description={messages.themeDescription}
                  icon="◐"
                  items={themeOptions}
                  groupLabels={{ light: messages.lightThemes, dark: messages.darkThemes }}
                  selected={theme}
                  defaultId={defaultTheme.id}
                  defaultBadge={messages.defaultBadge}
                  onSelect={onThemeChange}
                />
                <div className="settings-field">
                  <span className="settings-field-icon" aria-hidden="true">
                    Aa
                  </span>
                  <div className="settings-field-main">
                    <div className="font-heading">
                      <span className="settings-field-title">{messages.fonts}</span>
                      <button type="button" onClick={() => onTypographyChange(defaultTypography)}>
                        {messages.resetFonts}
                      </button>
                    </div>
                    <p className="settings-field-description">{messages.fontDescription}</p>
                    {(['interfaceFont', 'editorFont'] as const).map(key => {
                      const editor = key === 'editorFont';
                      const sizeKey = editor ? 'editorSize' : 'interfaceSize';
                      const sizeLabel = messages[sizeKey];
                      return (
                        <div className="font-row" key={key}>
                          <div>
                            <div>{messages[key]}</div>
                            <CustomSelect
                              title={messages[key]}
                              items={fonts}
                              selected={typography[key]}
                              defaultId={defaultFont.id}
                              defaultBadge={messages.defaultBadge}
                              onSelect={id => onTypographyChange({ ...typography, [key]: id })}
                            />
                          </div>
                          <label>
                            {sizeLabel}
                            <select
                              aria-label={sizeLabel}
                              value={typography[sizeKey]}
                              onChange={event =>
                                onTypographyChange({ ...typography, [sizeKey]: Number(event.target.value) })
                              }
                            >
                              {(editor ? editorSizes : interfaceSizes).map(size => (
                                <option value={size} key={size}>
                                  {size} px
                                </option>
                              ))}
                            </select>
                          </label>
                          <div
                            className="font-sample"
                            style={{
                              fontFamily: resolveFont(typography[key]).family,
                              fontSize: editor ? typography.editorSize : undefined,
                            }}
                          >
                            {editor ? 'workflow: build_01' : messages.interfaceSample}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
                <BackgroundImageField
                  title={messages.backgroundImage}
                  description={messages.backgroundImageDescription}
                  icon="▧"
                  hasImage={backgroundImage !== ''}
                  chooseLabel={messages.chooseImage}
                  removeLabel={messages.removeImage}
                  tooLargeError={messages.backgroundImageTooLarge}
                  readError={messages.backgroundImageReadFailed}
                  onChange={onBackgroundImageChange}
                />
                <SelectField
                  title={messages.backgroundFit}
                  description={messages.backgroundFitDescription}
                  icon="⇱"
                  items={[
                    { id: 'cover', label: messages.fitCover },
                    { id: 'contain', label: messages.fitContain },
                  ]}
                  selected={backgroundFit}
                  defaultId="cover"
                  defaultBadge={messages.defaultBadge}
                  onSelect={value => onBackgroundFitChange(value as 'cover' | 'contain')}
                />
              </div>
            ) : activeCategory === 'general' ? (
              <div className="settings-fields">
                <SelectField
                  title={messages.language}
                  description={messages.languageDescription}
                  icon="文"
                  items={localeOptions}
                  selected={locale}
                  defaultId="zh-CN"
                  defaultBadge={messages.defaultBadge}
                  onSelect={value => onLocaleChange(value as LocaleId)}
                />
              </div>
            ) : activeCategory === 'ideAgent' ? (
              <AgentSettingsPanel messages={messages} locale={locale} />
            ) : (
              <ProvidersPanel messages={messages} />
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
