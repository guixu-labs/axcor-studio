import { ArrowClockwise, Flask, SlidersHorizontal } from '@phosphor-icons/react';
import type { Messages } from '../i18n';

interface Props {
  messages: Messages;
  offline: boolean;
  busy: boolean;
  failed: boolean;
  fetched: boolean;
  team?: {
    hasRemote: boolean;
    needsRepository: boolean;
    needsCommit: boolean;
    hasChanges: boolean;
  };
  onConfigureIsolated: () => void;
  onRefresh: () => void;
}

export function ExperimentEmpty({
  messages,
  offline,
  busy,
  failed,
  fetched,
  team,
  onConfigureIsolated,
  onRefresh,
}: Props) {
  const t = (zh: string, en: string) => (messages.experiments === '实验' ? zh : en);
  const labels = messages.versionPage;
  const warning = team?.needsRepository
    ? labels.noRepository
    : team?.needsCommit
      ? t('请先在「版本」中创建首次提交。', 'Create an initial commit in Versions.')
      : team?.hasChanges
        ? messages.evidence.uncommitted
        : t(
            '选择已提交的工作流，确认启动后将在隔离的 Git 工作树中运行。',
            'Choose a committed workflow. Once confirmed, it runs in an isolated Git worktree.',
          );
  return (
    <section className="directory-empty">
      <Flask size={32} aria-hidden />
      {offline ? (
        <strong>{t('没有可用的离线摘要', 'No offline summaries available')}</strong>
      ) : failed ? (
        <>
          <strong>{t('实验列表未完整加载', 'Could not load all experiments')}</strong>
          <button type="button" className="secondary-button" onClick={onRefresh} disabled={busy}>
            <ArrowClockwise />
            {busy ? labels.fetchingRemote : t('重新获取', 'Retry')}
          </button>
        </>
      ) : (
        <>
          <strong>{t('暂无实验', 'No experiments yet')}</strong>
          <p>{warning}</p>
          <div className="directory-empty-actions">
            <button type="button" className="primary-button" onClick={onConfigureIsolated}>
              <SlidersHorizontal />
              {t('配置隔离运行', 'Configure isolated run')}
            </button>
            <button
              type="button"
              className="secondary-button"
              onClick={onRefresh}
              disabled={busy || !team?.hasRemote}
              aria-busy={busy}
            >
              <ArrowClockwise />
              {busy && team?.hasRemote ? labels.fetchingRemote : labels.fetchRemote}
            </button>
          </div>
          <small role="status">
            {!team?.hasRemote ? messages.sharedExperiment.noRemote : !busy && fetched ? labels.fetchedRemote : ''}
          </small>
        </>
      )}
    </section>
  );
}
