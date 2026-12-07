import type { ReactNode } from 'react';

interface SidebarFrameProps {
  title: string;
  actions?: ReactNode;
  layout?: 'fill';
  children: ReactNode;
}

export function SidebarFrame({ title, actions, layout, children }: SidebarFrameProps): JSX.Element {
  return (
    <aside className="sidebar-frame" aria-label={title}>
      <header className="sidebar-heading">
        <h2>{title}</h2>
        {actions && <div className="sidebar-actions">{actions}</div>}
      </header>
      <div className="sidebar-body" data-layout={layout}>
        {children}
      </div>
    </aside>
  );
}

interface SidebarActionProps {
  label: string;
  icon: string;
  disabled?: boolean;
  onClick: () => void;
}

export function SidebarAction({ label, icon, disabled, onClick }: SidebarActionProps): JSX.Element {
  return (
    <button
      className="icon-button sidebar-action"
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
    >
      <span className="workspace-glyph" aria-hidden="true">
        {icon}
      </span>
    </button>
  );
}

export function SidebarSection({ title, children }: { title: string; children: ReactNode }): JSX.Element {
  return (
    <fieldset className="sidebar-section">
      <legend className="sidebar-section-title">{title}</legend>
      <div className="sidebar-section-body">{children}</div>
    </fieldset>
  );
}
