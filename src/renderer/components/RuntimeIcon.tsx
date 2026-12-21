import { Robot } from '@phosphor-icons/react';
import { runtimes } from './providerConfig';
import './providers.css';

export function RuntimeIcon({ runtime }: { runtime?: string }) {
  const engine = runtimes.find(item => item.id === runtime);
  return (
    <span className="pv-icon" data-runtime={engine?.id} aria-hidden="true" title={engine?.label}>
      {!engine && <Robot size={18} />}
    </span>
  );
}
