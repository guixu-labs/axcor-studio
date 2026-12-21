import './readability.css';
import { homeStyles } from './HomeArt';
import { AgentSettingsPanel } from './AgentSettingsPanel';
import { ProvidersPanel } from './ProvidersPanel';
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
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { localeOptions, type LocaleId, type Messages } from '../i18n';
import { useReportError } from './WorkbenchErrorDialog';

export type ThemeId = string;

interface SettingsModalProps {
  initialAgent?: boolean;
  initialProviders?: boolean;
  homeStyle: string;
  onHomeStyleChange: (style: string) => void;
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
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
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
                tabIndex={-1}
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

const categories = ['general', 'appearance', 'providers', 'ideAgent'] as const;
const themeOptions = ['dark', 'light'].flatMap(group => themes.filter(theme => theme.group === group));

export function SettingsModal({
  homeStyle,
  onHomeStyleChange,
  initialAgent,
  initialProviders,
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
    initialProviders ? 'providers' : initialAgent ? 'ideAgent' : 'appearance',
  );
  const categoryLabels: Record<(typeof categories)[number], string> = {
    appearance: messages.appearance,
    general: messages.general,
    providers: messages.providers,
    ideAgent: 'Axcor Agent',
  };
  const categoryLabel = categoryLabels[activeCategory];
  const modal = useRef<HTMLDialogElement>(null);
  const leaveProviders = useRef<(next: () => void) => void>(null);
  const leave = (next: () => void) => {
    if (leaveProviders.current) leaveProviders.current(next);
    else next();
  };
  useLayoutEffect(() => {
    const panel = modal.current;
    if (!panel) return;
    panel.showModal();
    return () => panel.close();
  }, []);
  return (
    <dialog
      className="settings-backdrop"
      ref={modal}
      aria-labelledby="settings-title"
      onCancel={event => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        leave(onClose);
      }}
      onMouseDown={event => {
        if (event.target === event.currentTarget) leave(onClose);
      }}
    >
      <section className="settings-modal">
        <header className="settings-header">
          <div className="settings-title">
            <span className="settings-title-glyph" aria-hidden="true">
              ⚙
            </span>
            <h1 id="settings-title">{messages.settings}</h1>
          </div>
          <button className="modal-close" type="button" onClick={() => leave(onClose)} aria-label={messages.settings}>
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
                onClick={() => {
                  if (activeCategory !== category) leave(() => setActiveCategory(category));
                }}
              >
                {categoryLabels[category]}
              </button>
            ))}
          </nav>
          <div
            key={activeCategory}
            className={activeCategory === 'providers' ? 'settings-content settings-providers' : 'settings-content'}
          >
            {activeCategory !== 'providers' && (
              <div className="settings-content-header">
                <h2>{categoryLabel}</h2>
              </div>
            )}
            {activeCategory === 'providers' ? (
              <ProvidersPanel
                messages={messages}
                english={locale === 'en-US'}
                fromRun={initialProviders}
                onClose={onClose}
                leaveRef={leaveProviders}
                renderSelect={props => <CustomSelect {...props} />}
              />
            ) : activeCategory === 'appearance' ? (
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
                <SelectField
                  title={locale === 'en-US' ? 'Home style' : '首页风格'}
                  description={
                    locale === 'en-US'
                      ? 'Change the home artwork independently of your theme.'
                      : '只更换首页图像，深浅主题保持不变。'
                  }
                  icon="◇"
                  items={homeStyles(locale === 'en-US')}
                  selected={homeStyle}
                  onSelect={onHomeStyleChange}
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
            ) : (
              <AgentSettingsPanel messages={messages} locale={locale} />
            )}
          </div>
        </div>
      </section>
    </dialog>
  );
}
