import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { GraphNode } from '../../shared/runGraph';
import type { Messages } from '../i18n';

const width = 164;
const height = 56;
const gap = 16;
const rowGap = 28;

export function layoutGraph(nodes: GraphNode[]) {
  const pending = new Set(nodes.map(node => node.id));
  const rows: GraphNode[][] = [];
  while (pending.size) {
    const ready = nodes.filter(node => pending.has(node.id) && node.dependencies.every(id => !pending.has(id)));
    // Keep malformed cyclic snapshots inspectable.
    if (!ready.length) {
      rows.push(nodes.filter(node => pending.has(node.id)));
      break;
    }
    rows.push(ready);
    for (const node of ready) pending.delete(node.id);
  }
  const canvasWidth = Math.max(...rows.map(row => row.length), 1) * (width + gap) + gap;
  const points = new Map<string, { x: number; y: number }>();
  rows.forEach((row, i) =>
    row.forEach((node, j) => {
      const x = canvasWidth / 2 + (j - (row.length - 1) / 2) * (width + gap);
      points.set(node.id, { x, y: gap + i * (height + rowGap) });
    }),
  );
  return { points, canvasWidth, canvasHeight: rows.length * (height + rowGap) + 4 };
}

interface Props {
  nodes: GraphNode[];
  selected?: string;
  select: (id?: string) => void;
  labels: Messages['runDetail'];
  stale: boolean;
  hidden: boolean;
  maximized: boolean;
  toggleMax: () => void;
  showLog: () => void;
}

const symbols = new Map(
  Object.entries({
    passed: '✓',
    completed: '✓',
    failed: '×',
    running: '◉',
    skipped: '↷',
    retrying: '↻',
    paused: 'Ⅱ',
    stopped: 'Ⅱ',
  }),
);

export function GraphCanvas({
  nodes,
  selected,
  select,
  labels,
  stale,
  hidden,
  maximized,
  toggleMax,
  showLog,
}: Props) {
  const viewport = useRef<HTMLDivElement>(null);
  const selectedButton = useRef<HTMLButtonElement>(null);
  const [hover, setHover] = useState<string>();
  const [manual, setManual] = useState<number>();
  const [fit, setFit] = useState(1);
  const scale = manual ?? fit;
  const { points, canvasWidth, canvasHeight } = useMemo(() => layoutGraph(nodes), [nodes]);
  const focus = hover;
  const parents = nodes.find(node => node.id === focus)?.dependencies;
  const completed = nodes.filter(n => ['passed', 'completed'].includes(n.status)).length;
  const running = nodes.filter(n => ['running', 'retrying'].includes(n.status));
  const failed = nodes.filter(n => n.status === 'failed');
  const waiting = nodes.filter(n => ['queued', 'pending'].includes(n.status)).length;
  const skipped = nodes.filter(n => n.status === 'skipped').length;
  const statuses = new Map(
    Object.entries({
      ...labels.status,
      pending: labels.pending,
      passed: labels.status.completed,
      skipped: labels.skipped,
      stopped: labels.status.paused,
      retrying: labels.retrying,
    }),
  );
  useLayoutEffect(() => {
    const element = viewport.current!;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width && height) setFit(Math.min(1, width / canvasWidth, height / canvasHeight));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [canvasWidth, canvasHeight]);
  const anchor = useRef<{ x: number; y: number; left: number; top: number }>();
  function zoom(factor: number, clientX?: number, clientY?: number) {
    const element = viewport.current!;
    const rect = element.getBoundingClientRect();
    const canvas = element.firstElementChild!.getBoundingClientRect();
    const x = clientX ?? rect.left + rect.width / 2;
    const y = clientY ?? rect.top + rect.height / 2;
    const next = Math.min(2, Math.max(Math.min(fit, 0.25), scale * factor));
    if (next === scale) return;
    anchor.current = {
      x: (x - canvas.left) / scale,
      y: (y - canvas.top) / scale,
      left: x - rect.left,
      top: y - rect.top,
    };
    setManual(next);
  }
  useLayoutEffect(() => {
    const element = viewport.current!;
    const point = anchor.current;
    if (point) {
      element.scrollTo(point.x * scale - point.left, point.y * scale - point.top);
      anchor.current = undefined;
    }
  }, [scale]);
  useLayoutEffect(() => {
    if (!hidden) selectedButton.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selected, hidden, maximized]);
  useLayoutEffect(() => {
    const element = viewport.current!;
    function wheel(event: WheelEvent) {
      if (!event.deltaY || event.shiftKey) return;
      event.preventDefault();
      zoom(Math.exp(-Math.max(-200, Math.min(200, event.deltaY)) * 0.002), event.clientX, event.clientY);
    }
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  });
  function locate(items: GraphNode[]) {
    const next = items[(items.findIndex(n => n.id === selected) + 1) % items.length];
    if (next.id === selected) selectedButton.current?.scrollIntoView({ block: 'center', inline: 'center' });
    else select(next.id);
  }
  return (
    <div className="graph-view" hidden={hidden}>
      <header className="run-pane-heading graph-toolbar">
        <h2>{labels.graph}</h2>
        <div className="graph-counts">
          <span title={labels.status.completed}>
            ✓ {completed}/{nodes.length}
          </span>
          {running.length > 0 && (
            <button type="button" data-status="running" onClick={() => locate(running)} title={labels.locate}>
              ◉ {labels.status.running} {running.length}
            </button>
          )}
          {failed.length > 0 && (
            <button type="button" data-status="failed" onClick={() => locate(failed)} title={labels.locate}>
              × {labels.status.failed} {failed.length}
            </button>
          )}
          {waiting > 0 && (
            <span>
              {labels.pending} {waiting}
            </span>
          )}
          {skipped > 0 && (
            <span>
              {labels.skipped} {skipped}
            </span>
          )}
          {stale && <span>{labels.lastSnapshot}</span>}
        </div>
        <div className="graph-controls">
          <button type="button" onClick={showLog}>
            {labels.log}
          </button>
          <button type="button" onClick={toggleMax}>
            {maximized ? labels.restore : labels.maximize}
          </button>
        </div>
      </header>
      <div
        className="graph-scroll"
        ref={viewport}
        onPointerDown={event => {
          if (event.button !== 0 || (event.target as Element).closest('button')) return;
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
          const target = event.currentTarget;
          if (target.hasPointerCapture(event.pointerId)) target.scrollBy(-event.movementX, -event.movementY);
        }}
      >
        <div className="graph-canvas" style={{ width: canvasWidth, height: canvasHeight, zoom: scale }}>
          <svg width={canvasWidth} height={canvasHeight} aria-hidden="true">
            {nodes.flatMap(node =>
              node.dependencies.map(id => {
                const start = points.get(id)!;
                const end = points.get(node.id)!;
                const y = start.y + height;
                const mid = (y + end.y) / 2;
                // Route dependencies spanning multiple rows outside the node columns.
                const side = start.x + end.x < canvasWidth ? gap / 2 : canvasWidth - gap / 2;
                const path =
                  end.y - y > rowGap
                    ? `M${start.x} ${y} v15 H${side} V${end.y - 15} H${end.x} v11`
                    : `M${start.x} ${y} C${start.x} ${mid} ${end.x} ${mid} ${end.x} ${end.y - 4}`;
                return (
                  <g
                    data-status={node.status}
                    data-related={focus ? id === focus || node.id === focus : undefined}
                    key={JSON.stringify([id, node.id])}
                  >
                    <path d={path} strokeLinejoin="round" fill="none" stroke="currentColor" strokeWidth="1.5" />
                    <path d={`M${end.x} ${end.y} l-4 -7 h8 Z`} fill="currentColor" />
                  </g>
                );
              }),
            )}
          </svg>
          {nodes.map(node => {
            const point = points.get(node.id)!;
            return (
              <button
                key={node.id}
                type="button"
                className="graph-node"
                ref={selected === node.id ? selectedButton : undefined}
                data-status={node.status}
                aria-pressed={selected === node.id}
                data-related={
                  focus
                    ? node.id === focus || node.dependencies.includes(focus) || parents?.includes(node.id) === true
                    : undefined
                }
                onMouseEnter={() => setHover(node.id)}
                onMouseLeave={() => setHover(undefined)}
                title={node.id}
                style={{ left: point.x - width / 2, top: point.y, width, height }}
                onClick={() => select(selected === node.id ? undefined : node.id)}
              >
                <b aria-hidden="true">{symbols.get(node.status) ?? '○'}</b>
                <strong>{node.id}</strong>
                <span>
                  {statuses.get(node.status) ?? node.status}
                  {node.type && ' · ' + node.type}
                  {node.elapsed && ' · ' + node.elapsed}
                  {node.attempts > 1 && ' · ↻ ' + node.attempts}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="graph-footer">
        <span title={labels.graphHelp}>{labels.graphHelp}</span>
        <div className="graph-controls">
          <button type="button" aria-label={labels.zoomOut} onClick={() => zoom(0.8)}>
            −
          </button>
          <button type="button" onClick={() => setManual(1)}>
            {Math.round(scale * 100)}%
          </button>
          <button type="button" aria-label={labels.zoomIn} onClick={() => zoom(1.25)}>
            +
          </button>
          <button type="button" onClick={() => setManual(undefined)}>
            {labels.fit}
          </button>
        </div>
      </div>
    </div>
  );
}
