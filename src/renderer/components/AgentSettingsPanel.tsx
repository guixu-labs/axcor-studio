import { useState, useEffect, useCallback } from 'react';
import type { LocaleId, Messages } from '../i18n';
import { useReportError } from './WorkbenchErrorDialog';

export const agentLabels = {
  'zh-CN': {
    intro: '连接兼容 OpenAI 的模型服务。所有工作空间共用此设置，不影响工作流模型。',
    privacy: '密钥以明文保存在本机 ide-agent.json 中，请勿分享此文件。',
    save: '测试并保存',
    success: '连接成功，已保存。',
    remove: '移除已保存密钥',
    title: '设置模型',
    show: '显示 API 密钥',
    hide: '隐藏 API 密钥',
    optional: '可选',
    invalid: '请填写模型和有效的 HTTPS 地址，本机也可用 HTTP。请勿在地址中包含凭据、查询参数或片段。',
    storage: '无法安全读写配置。请检查 ide-agent.json 的格式和访问权限。若旧密钥无法解密，请重新填写或移除密钥。',
    auth: '认证失败，请检查 API 密钥及模型访问权限。',
    network: '无法连接模型服务，请检查地址和网络。',
    timeout: '等待模型响应超过 30 秒，请稍后重试。',
    protocol:
      '服务未返回完整的流式工具调用。请确认地址包含正确的 API 版本路径、模型名称有效，并支持 OpenAI Chat Completions 的流式函数调用。',
  },
  'en-US': {
    intro: 'Connect an OpenAI-compatible model across workspaces. Workflow models are configured separately.',
    privacy: 'API keys are saved in plain text in ide-agent.json. Keep this file private.',
    save: 'Test and save',
    success: 'Connected and saved.',
    remove: 'Remove saved key',
    title: 'Configure model',
    show: 'Show API key',
    hide: 'Hide API key',
    optional: 'Optional',
    invalid: 'Enter a model and HTTPS URL without credentials, query or fragment. Local HTTP is supported.',
    storage: 'Check ide-agent.json format and permissions. If the old key cannot be decrypted, replace or remove it.',
    auth: 'Authentication failed. Check the API key and model permissions.',
    network: 'Unable to connect. Check the service URL and network.',
    timeout: 'The model did not respond within 30 seconds. Please try again.',
    protocol: 'Incomplete tool call. Check API path, model name and streaming Chat Completions tool support.',
  },
};
export function AgentSettingsPanel({ messages, locale }: { messages: Messages; locale: LocaleId }) {
  const t = agentLabels[locale];
  const report = useReportError();
  const [settings, setSettings] = useState({ endpoint: '', model: '', hasKey: false });
  const [apiKey, setKey] = useState('');
  const [savedEndpoint, setSavedEndpoint] = useState('');
  const [revealed, setRevealed] = useState<string>();
  const [revealing, setRevealing] = useState(false);
  const visible = revealed !== undefined;
  const [removeKey, setRemove] = useState(false);
  const [status, setStatus] = useState<'loading' | 'idle' | 'testing' | 'saved'>('loading');
  const hasSavedKey = settings.hasKey && settings.endpoint === savedEndpoint && !removeKey;
  const loadSettings = useCallback((value: typeof settings) => {
    setSettings(value);
    setSavedEndpoint(value.endpoint);
    setRevealed(undefined);
  }, []);
  async function toggleKey() {
    if (visible) {
      setRevealed(undefined);
      return;
    }
    if (apiKey || !hasSavedKey) {
      setRevealed('');
      return;
    }
    setRevealing(true);
    try {
      setRevealed(await window.ideAgent.revealKey(savedEndpoint));
    } catch {
      report(t.storage);
    } finally {
      setRevealing(false);
    }
  }
  useEffect(() => {
    window.ideAgent
      .read()
      .then(loadSettings)
      .catch(() => report(t.storage))
      .finally(() => setStatus('idle'));
  }, [loadSettings, report, t]);
  async function save() {
    setRevealed(undefined);
    setStatus('testing');
    try {
      const result = await window.ideAgent.testAndSave({ ...settings, apiKey, removeKey });
      if (typeof result === 'string') {
        report(t[result]);
        setStatus('idle');
        return;
      }
      loadSettings(result);
      setKey('');
      setRemove(false);
      setStatus('saved');
    } catch {
      setStatus('idle');
      report(t.storage);
    }
  }
  return (
    <div className="settings-fields">
      <section className="settings-field">
        <span className="settings-field-icon" aria-hidden="true">
          ✦
        </span>
        <div className="settings-field-main">
          <h3 className="settings-field-title">{t.title}</h3>
          <p className="settings-field-description">{t.intro}</p>
          <div className="settings-field-control agent-settings">
            <form
              className="agent-settings-form"
              onSubmit={e => {
                e.preventDefault();
                void save();
              }}
              onChange={() => setStatus('idle')}
            >
              <fieldset
                className="agent-settings-fields"
                disabled={revealing || status === 'loading' || status === 'testing'}
              >
                {(['endpoint', 'model'] as const).map(field => (
                  <label key={field} className="run-config-field">
                    <span className="run-config-title">
                      {field === 'endpoint' ? messages.providerBaseUrl : messages.providerModel}
                    </span>
                    <input
                      className="run-config-input"
                      value={settings[field]}
                      placeholder={field === 'endpoint' ? 'https://example.com/v1' : ''}
                      onChange={e => {
                        if (field === 'endpoint') {
                          setRevealed(undefined);
                          setKey('');
                          setRemove(false);
                        }
                        setSettings({ ...settings, [field]: e.target.value });
                      }}
                    />
                  </label>
                ))}
                <div className="run-config-field">
                  <div className="agent-key-heading">
                    <label htmlFor="agent-api-key" className="run-config-title">
                      {messages.providerKey}
                    </label>
                    {settings.hasKey && settings.endpoint === savedEndpoint && (
                      <label className="agent-remove-key">
                        <input
                          type="checkbox"
                          checked={removeKey}
                          onChange={e => {
                            setRemove(e.target.checked);
                            setRevealed(undefined);
                            setKey('');
                          }}
                        />
                        {t.remove}
                      </label>
                    )}
                  </div>
                  <div className="agent-key-control">
                    <input
                      id="agent-api-key"
                      className="run-config-input"
                      type={visible ? 'text' : 'password'}
                      autoComplete="new-password"
                      spellCheck={false}
                      disabled={removeKey}
                      placeholder={hasSavedKey ? '••••••••••••' : t.optional}
                      value={apiKey || revealed || ''}
                      onChange={e => {
                        setKey(e.target.value);
                        if (visible) setRevealed(e.target.value ? '' : undefined);
                      }}
                    />
                    <button
                      type="button"
                      className="icon-button"
                      disabled={removeKey || (!apiKey && !hasSavedKey)}
                      aria-label={visible ? t.hide : t.show}
                      title={visible ? t.hide : t.show}
                      aria-controls="agent-api-key"
                      onClick={toggleKey}
                    >
                      <svg
                        width="17"
                        height="17"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
                        <circle cx="12" cy="12" r="3" />
                        {visible && <path d="M3 3l18 18" />}
                      </svg>
                    </button>
                  </div>
                </div>
              </fieldset>
              <p className="settings-field-description">{t.privacy}</p>
              <div className="agent-settings-actions">
                <button
                  className="primary-button"
                  type="submit"
                  disabled={revealing || status === 'testing' || status === 'loading'}
                >
                  {status === 'testing' ? messages.providerTesting : t.save}
                </button>
                {status === 'saved' && <span role="status">{t.success}</span>}
              </div>
            </form>
          </div>
        </div>
      </section>
    </div>
  );
}
