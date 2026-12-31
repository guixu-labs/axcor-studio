import { useEffect, useState } from 'react';
import { RuntimeIcon } from './RuntimeIcon';
import {
  CaretRight,
  Check,
  CheckCircle,
  SpinnerGap,
  TerminalWindow,
  TreeStructure,
  XCircle,
} from '@phosphor-icons/react';
import type { Run } from '../../shared/protocol';
import { eventPayloadRecord, isQueryPreview } from '../../shared/run';
import type { Messages } from '../i18n';
import { AgentMarkdown } from './AgentMarkdown';
import type { LogEntry } from './RunLog';
import './session.css';

type Labels = Messages['runDetail'];

export interface SessionConversation {
  run: Run;
  submittedPrompt?: string;
  canReadPrompt: boolean;
}

function echoText(previous?: LogEntry, row?: LogEntry) {
  if (
    row?.event.type === 'user_message' &&
    !row.subagent &&
    previous &&
    ['log_query', 'log_manual'].includes(previous.event.type) &&
    previous.event.stepId === row.event.stepId &&
    Math.abs(Date.parse(row.event.timestamp) - Date.parse(previous.event.timestamp)) < 2000 &&
    row.blocks.length === 1 &&
    !row.blocks[0].label &&
    previous.blocks.length === 1 &&
    !previous.blocks[0].label
  ) {
    const text = row.blocks[0].text;
    const prompt = previous.blocks[0].text;
    if (text === prompt || (previous.event.type === 'log_query' && isQueryPreview(prompt) && text.startsWith(prompt)))
      return text;
  }
}

function useInitialPrompt({ run, submittedPrompt, canReadPrompt }: SessionConversation, preview?: string) {
  const [recovered, setRecovered] = useState<{ id: string; createdAt: string; text: string }>();
  const { id, createdAt } = run;
  const text = recovered?.id === id && recovered.createdAt === createdAt ? recovered.text : undefined;
  const matched = preview && [submittedPrompt, text].find(value => value?.startsWith(preview));
  useEffect(() => {
    if (!preview || matched || !canReadPrompt) return;
    let cancelled = false;
    void window.executionBackend
      .getSessionPrompt(id, createdAt, preview)
      .then(value => {
        if (!cancelled && value) setRecovered({ id, createdAt, text: value });
      })
      .catch(() => {
        // The original event remains readable when Insight is unavailable.
      });
    return () => {
      cancelled = true;
    };
  }, [id, createdAt, preview, matched, canReadPrompt]);
  return matched;
}

function Activity({ row, labels }: { row: LogEntry; labels: Labels }) {
  const Icon = row.subagent ? TreeStructure : TerminalWindow;
  const State = row.status === 'failed' ? XCircle : CheckCircle;
  const title = row.preview.split('\n')[0];
  const summary = (
    <>
      <Icon size={15} />
      <span className="event-preview">{title}</span>
      {row.target && <code title={row.target}>{row.target}</code>}
      {row.status && (
        <span
          className={'event-state event-state-' + row.status}
          aria-label={row.status === 'failed' ? labels.status.failed : labels.toolReturned}
        >
          <State size={15} />
        </span>
      )}
    </>
  );
  const alone =
    row.blocks.length === 0 ||
    (row.blocks.length === 1 &&
      !row.blocks[0].label &&
      row.blocks[0].text === title &&
      !row.subagent &&
      title.length < 42);
  return (
    <div className="session-activity" data-type={row.event.type}>
      {alone ? (
        <div title={row.kind}>{summary}</div>
      ) : (
        <details>
          <summary title={row.kind}>
            {row.subagent && <span className="event-kind">{row.kind}</span>}
            {summary}
            <CaretRight size={14} />
          </summary>
          <div className="event-content">
            {row.blocks.map((block, i) => (
              <div key={i} className={'event-block' + (block.label === 'thinking' ? ' event-thinking' : '')}>
                {block.label && <strong>{labels[block.label]}</strong>}
                <div>{block.text}</div>
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

export function SessionThread({
  rows,
  run,
  labels,
  runtime,
  submittedPrompt,
  canReadPrompt,
}: SessionConversation & {
  runtime?: string;
  rows: LogEntry[];
  labels: Labels;
}) {
  const running = run.status === 'running';
  const first = rows.findIndex(row => row.event.type === 'log_query');
  const query = rows[first];
  const iteration = eventPayloadRecord(query?.event.payload)?.iteration;
  const preview = query?.blocks.length === 1 ? query.blocks[0].text : undefined;
  const echo = echoText(query, rows[first + 1]);
  const initialPrompt = useInitialPrompt(
    { run, submittedPrompt, canReadPrompt },
    (iteration == null || iteration === 1) && isQueryPreview(preview) && (!echo || echo === preview)
      ? preview
      : undefined,
  );
  return (
    <>
      {rows.map((row, i) => {
        if (echoText(rows[i - 1], row)) return null;
        const date = new Date(row.event.timestamp);
        const time = (
          <time dateTime={row.event.timestamp} title={row.event.timestamp}>
            {isNaN(+date)
              ? row.event.timestamp
              : date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}
          </time>
        );
        if (row.kind === labels.user && row.blocks.every(b => !b.label)) {
          const full = i === first ? (initialPrompt ?? echo) : echoText(row, rows[i + 1]);
          const message = full ?? row.blocks.map(b => b.text).join('\n');
          return (
            <article key={row.key} className="session-user">
              <div>{message}</div>
              <span>
                {!full && row.event.type === 'log_query' && isQueryPreview(message) && labels.promptPreview}
                {labels.you} · {time}
                <Check />
              </span>
            </article>
          );
        }
        if (row.event.type !== 'assistant_message' || row.blocks.every(b => b.label))
          return <Activity key={row.key} row={row} labels={labels} />;
        return (
          <article key={row.key} className="session-answer">
            <header>
              <RuntimeIcon runtime={runtime} />
              <strong>{run.model || labels.mainAgent}</strong>
              {time}
            </header>
            {row.blocks.map((b, j) =>
              b.label ? (
                <Activity key={j} row={{ ...row, blocks: [b], preview: labels[b.label] }} labels={labels} />
              ) : (
                <AgentMarkdown key={j} text={b.text} />
              ),
            )}
          </article>
        );
      })}
      {running && (
        <div className="session-progress">
          <SpinnerGap size={17} />
          {labels.status.running}…
        </div>
      )}
      {!rows.length && !running && <p>{labels.waiting}</p>}
    </>
  );
}
