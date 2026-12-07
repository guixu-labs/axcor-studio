import {
  navigationSchema,
  type NavigationEntry,
  type NavigationId,
  type NavigationMessages,
} from '../workbench/navigation';

interface NavigationRailProps {
  active?: NavigationId;
  onSelect: (item: NavigationEntry) => void;
  messages: NavigationMessages;
}

export function NavigationRail({ active, onSelect, messages }: NavigationRailProps): JSX.Element {
  const renderItem = (item: NavigationEntry) => {
    const label = messages[item.label];
    const bottom = 'placement' in item && item.placement === 'bottom';
    return (
      <button
        className={'rail-item' + (bottom ? ' rail-settings' : '') + (active === item.id ? ' active' : '')}
        key={item.id}
        type="button"
        aria-label={label}
        title={label}
        aria-current={active === item.id ? 'page' : undefined}
        onClick={() => onSelect(item)}
      >
        <span className="rail-icon" aria-hidden="true">
          {item.icon}
        </span>
        <span className="rail-label">{label}</span>
      </button>
    );
  };
  return (
    <nav className="navigation-rail" aria-label={messages.workbench}>
      <div className="rail-items">{navigationSchema.filter(item => !('placement' in item)).map(renderItem)}</div>
      {navigationSchema.filter(item => 'placement' in item).map(renderItem)}
    </nav>
  );
}
