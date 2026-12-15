import { useState, type RefObject } from 'react';
import type { LocaleId } from '../i18n';
import { agentLabels } from './AgentSettingsPanel';

interface MagicBarProps {
  input: RefObject<HTMLInputElement>;
  placeholder: string;
  locale: LocaleId;
  hasWorkspace: boolean;
  busy: boolean;
  waiting: boolean;
  open: () => void;
  configure: () => void;
  report: (message: string) => void;
  send: (prompt: string) => boolean;
}

export function MagicBar({
  input,
  placeholder,
  locale,
  hasWorkspace,
  busy,
  waiting,
  open,
  configure,
  report,
  send,
}: MagicBarProps) {
  const [prompt, setPrompt] = useState('');
  const [checking, setChecking] = useState(false);
  const english = locale === 'en-US';
  const action = waiting
    ? english
      ? 'Review run'
      : '查看确认'
    : busy
      ? english
        ? 'View progress'
        : '查看进度'
      : english
        ? 'Send to Agent'
        : '发送给 Agent';

  async function submit() {
    if (busy) return open();
    const field = input.current;
    if (!field || checking || !prompt.trim()) return;
    if (!hasWorkspace)
      return report(english ? 'Open a workspace before asking Agent.' : '请先打开工作空间，再向 Agent 提问。');
    setChecking(true);
    try {
      const { model } = await window.ideAgent.read();
      // Switching workspaces replaces the input. Never send its old draft to the new workspace.
      if (input.current !== field) return;
      if (!model) return configure();
      open();
      if (send(prompt)) setPrompt('');
    } catch {
      if (input.current === field) report(agentLabels[locale].storage);
    } finally {
      setChecking(false);
    }
  }

  const shortcut = navigator.platform.startsWith('Mac') ? '⌘ K' : 'Ctrl K';
  return (
    <div
      className="magic-bar"
      lang={locale}
      data-busy={busy}
      data-waiting={waiting}
      onClick={event => {
        if (event.target === event.currentTarget) input.current?.focus();
      }}
    >
      <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="currentColor">
        <path d="M10 3c1.4 6.6 2.4 7.6 9 9-6.6 1.4-7.6 2.4-9 9-1.4-6.6-2.4-7.6-9-9 6.6-1.4 7.6-2.4 9-9Z" />
        <path d="M19 0q.6 3.4 4 4-3.4.6-4 4-.6-3.4-4-4 3.4-.6 4-4Zm0 15q.6 3.4 4 4-3.4.6-4 4-.6-3.4-4-4 3.4-.6 4-4Z" />
      </svg>
      <input
        ref={input}
        aria-label="Magic Bar"
        aria-keyshortcuts="Control+K Meta+K"
        autoComplete="off"
        maxLength={4000}
        readOnly={checking}
        placeholder={placeholder}
        value={prompt}
        onChange={event => setPrompt(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          if (event.key === 'Escape') event.currentTarget.blur();
          if (event.key !== 'Enter' || event.repeat) return;
          event.preventDefault();
          void submit();
        }}
      />
      {busy || prompt.trim() ? (
        <button type="button" aria-label={action} title={action} disabled={checking} onClick={() => void submit()}>
          {busy ? (
            action
          ) : (
            <>
              <svg
                aria-hidden="true"
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M8 13V3m-4 4 4-4 4 4" />
              </svg>
              {english ? 'Send' : '发送'}
            </>
          )}
        </button>
      ) : (
        <kbd>{shortcut}</kbd>
      )}
    </div>
  );
}
