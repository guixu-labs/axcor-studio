interface ResizeHandleProps {
  direction: 'horizontal' | 'vertical';
  onResize: (delta: number) => void;
}

export function ResizeHandle({ direction, onResize }: ResizeHandleProps): JSX.Element {
  const horizontal = direction === 'horizontal';
  return (
    <div
      className={'resize-handle ' + direction}
      role="separator"
      aria-orientation={horizontal ? 'vertical' : 'horizontal'}
      tabIndex={0}
      onKeyDown={event => {
        if (event.key === (horizontal ? 'ArrowLeft' : 'ArrowUp')) onResize(-12);
        else if (event.key === (horizontal ? 'ArrowRight' : 'ArrowDown')) onResize(12);
        else return;
        event.preventDefault();
      }}
      onPointerDown={event => {
        const handle = event.currentTarget;
        handle.setPointerCapture(event.pointerId);
        const start = horizontal ? event.clientX : event.clientY;
        const move = (moveEvent: PointerEvent): void =>
          onResize((horizontal ? moveEvent.clientX : moveEvent.clientY) - start);
        const stop = (): void => {
          handle.removeEventListener('pointermove', move);
          handle.removeEventListener('lostpointercapture', stop);
        };
        handle.addEventListener('pointermove', move);
        handle.addEventListener('lostpointercapture', stop);
      }}
    />
  );
}
