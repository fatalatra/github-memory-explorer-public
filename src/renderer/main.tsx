import '@fontsource-variable/ibm-plex-sans/wght.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import App from './App';
import './styles/tokens.css';
import './styles/graph.css';
import './styles/app.css';
import './styles/motion.css';

const root = document.getElementById('root');

if (root === null) {
  throw new Error('Missing renderer root element');
}

document.title = 'GitHub Memory Explorer';

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
