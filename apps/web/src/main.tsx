import '@fontsource-variable/schibsted-grotesk';
import '@fontsource/dm-mono/400.css';
import { installNetworkGuard } from '@amnesia/mixnet/guard';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';
import './styles.css';

// The page reaches its own files and nothing else. Its Content-Security-Policy says the same.
installNetworkGuard({ allow: (url) => url.origin === location.origin });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
