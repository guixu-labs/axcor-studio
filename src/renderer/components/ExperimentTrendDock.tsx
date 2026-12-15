import { useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import { loadWorkbenchState, saveWorkbenchState } from '../workbench/storage';
import { ExperimentTrends } from './ExperimentTrends';

const minimum = 190;
const tableMinimum = 168;
const defaultRatio = 0.35;

export function ExperimentTrendDock({
  storage,
  close,
  ...props
}: Omit<ComponentProps<typeof ExperimentTrends>, 'actions'> & { storage: string; close: () => void }) {
  const zh = props.messages.experiments === '实验';
  const panel = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; y: number; height: number }>();
  const [available, setAvailable] = useState(minimum + tableMinimum);
  const [maximized, setMaximized] = useState(false);
  const [ratio, setRatio] = useState(() => {
    const saved = loadWorkbenchState<number>(storage, defaultRatio);
    return Number.isFinite(saved) && saved > 0 && saved < 1 ? saved : defaultRatio;
  });
  useLayoutEffect(() => {
    const parent = panel.current!.parentElement!;
    const measure = () => {
      if (parent.clientHeight) setAvailable(parent.clientHeight);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    return () => observer.disconnect();
  }, []);
  const maximum = Math.max(minimum, available - tableMinimum);
  const clamp = (px: number) => Math.min(maximum, Math.max(minimum, Math.round(px)));
  const height = clamp(available * ratio);
  const commit = (next: number) => {
    setRatio(next);
    saveWorkbenchState(storage, next);
  };
  const resizeLabel = zh ? '调整效果趋势面板高度' : 'Resize trends panel';
  const toggleLabel = maximized
    ? zh
      ? '还原效果趋势面板'
      : 'Restore trends'
    : zh
      ? '最大化效果趋势面板'
      : 'Maximize trends';
  const closeLabel = zh ? '关闭效果趋势面板' : 'Close trends';
  const actions = (
    <div className="trend-window-buttons">
      <button aria-label={toggleLabel} title={toggleLabel} onClick={() => setMaximized(!maximized)}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" stroke="currentColor" fill="none">
          <path d={maximized ? 'M6 5V2h8v8h-3M2 5h9v9H2z' : 'M2 2h12v12H2z'} />
        </svg>
      </button>
      <button aria-label={closeLabel} title={closeLabel} onClick={close}>
        ×
      </button>
    </div>
  );
  return (
    <div
      className="trend-dock"
      ref={panel}
      data-maximized={maximized}
      style={{ height: maximized ? '100%' : height }}
    >
      {!maximized && (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label={resizeLabel}
          title={resizeLabel}
          tabIndex={0}
          className="trend-resize"
          aria-valuenow={height}
          aria-valuemin={minimum}
          aria-valuemax={maximum}
          onDoubleClick={() => commit(defaultRatio)}
          onKeyDown={e => {
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown')
              commit(clamp(height + (e.key === 'ArrowUp' ? 16 : -16)) / available);
            else if (e.key === 'Home') commit(defaultRatio);
            else return;
            e.preventDefault();
          }}
          onPointerDown={e => {
            if (e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { id: e.pointerId, y: e.clientY, height };
          }}
          onPointerMove={e => {
            const start = drag.current;
            if (start?.id === e.pointerId) setRatio(clamp(start.height + start.y - e.clientY) / available);
          }}
          onLostPointerCapture={e => {
            if (drag.current?.id === e.pointerId) {
              drag.current = undefined;
              saveWorkbenchState(storage, ratio);
            }
          }}
        />
      )}
      <ExperimentTrends {...props} actions={actions} />
    </div>
  );
}
