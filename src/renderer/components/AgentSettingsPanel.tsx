import { useState, useEffect } from 'react';
import type { LocaleId, Messages } from '../i18n';
import { useReportError } from './WorkbenchErrorDialog';

export const agentLabels = {
  'zh-CN': {
    intro: '各工作空间共用此模型，不影响工作流。API 密钥以明文保存在本机 ide-agent.json 中，请勿分享此文件。',
    save: '测试并保存',
    success: '连接成功，已保存。',
    remove: '移除已保存密钥',
    keep: '留空沿用原地址的密钥',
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
    intro: 'Shared across workspaces. The API key is stored in plain text in ide-agent.json. Keep this file private.',
    save: 'Test and save',
    success: 'Connected and saved.',
    remove: 'Remove saved key',
    keep: 'Leave blank to reuse for the original URL',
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
  const [removeKey, setRemove] = useState(false);
  const [status, setStatus] = useState<'loading' | 'idle' | 'testing' | 'saved'>('loading');
  useEffect(() => {
    window.ideAgent
      .read()
      .then(setSettings)
      .catch(() => report(t.storage))
      .finally(() => setStatus('idle'));
  }, [report, t]);
  async function save() {
    setStatus('testing');
    try {
      const result = await window.ideAgent.testAndSave({ ...settings, apiKey, removeKey });
      if (typeof result === 'string') {
        report(t[result]);
        setStatus('idle');
        return;
      }
      setSettings(result);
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
      <p className="settings-field-description">{t.intro}</p>
      <form
        className="providers-form"
        onSubmit={e => {
          e.preventDefault();
          void save();
        }}
        onChange={() => setStatus('idle')}
      >
        <fieldset className="providers-form-grid" disabled={status === 'loading' || status === 'testing'}>
          {(['endpoint', 'model'] as const).map(field => (
            <label key={field} className="run-config-field">
              <span className="run-config-title">
                {field === 'endpoint' ? messages.providerBaseUrl : messages.providerModel}
              </span>
              <input
                className="run-config-input"
                value={settings[field]}
                placeholder={field === 'endpoint' ? 'https://example.com/v1' : ''}
                onChange={e => setSettings({ ...settings, [field]: e.target.value })}
              />
            </label>
          ))}
          <label className="run-config-field">
            <span className="run-config-title">{messages.providerKey}</span>
            <input
              className="run-config-input"
              type="password"
              autoComplete="new-password"
              disabled={removeKey}
              placeholder={settings.hasKey ? t.keep : t.optional}
              value={apiKey}
              onChange={e => setKey(e.target.value)}
            />
          </label>
          {settings.hasKey && (
            <label>
              <input
                type="checkbox"
                checked={removeKey}
                onChange={e => {
                  setRemove(e.target.checked);
                  setKey('');
                }}
              />
              {t.remove}
            </label>
          )}
        </fieldset>
        <div className="providers-form-actions">
          <button
            style={{ minInlineSize: '9em' }}
            className="settings-image-button"
            type="submit"
            disabled={status === 'testing' || status === 'loading'}
          >
            {status === 'testing' ? messages.providerTesting : t.save}
          </button>
          {status === 'saved' && <span role="status">{t.success}</span>}
        </div>
      </form>
    </div>
  );
}
