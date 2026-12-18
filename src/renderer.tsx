import React, { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { RemoteWorkspaceScreen, StartupScreen } from './renderer/StartupScreen';
import './renderer/app.css';

function AfterPaint({ children, onPaint }: React.PropsWithChildren<{ onPaint: () => void }>): JSX.Element {
  useEffect(() => {
    // Allow the hidden window to paint the mounted page before showing it.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(onPaint);
    });
    return () => cancelAnimationFrame(frame);
  }, [onPaint]);
  return <>{children}</>;
}

const root = document.getElementById('root');

if (!root) {
  throw new Error('axcor-studio root element was not found');
}

const renderer = createRoot(root);

const query = new URLSearchParams(window.location.search);
if (query.has('remote')) {
  document.body.classList.add('remote-workspace-window');
  renderer.render(<RemoteWorkspaceScreen />);
} else if (query.has('startup')) {
  document.title = 'Axcor Studio';
  document.body.classList.add('startup-window');
  renderer.render(
    <AfterPaint onPaint={() => window.startup.splashLoaded()}>
      <StartupScreen />
    </AfterPaint>,
  );
} else {
  void import('./renderer/App')
    .then(({ default: App }) => {
      renderer.render(
        <React.StrictMode>
          <AfterPaint onPaint={() => window.startup.workbenchLoaded()}>
            <App />
          </AfterPaint>
        </React.StrictMode>,
      );
    })
    .catch(error => {
      window.startup.workbenchLoaded(String(error));
    });
}
