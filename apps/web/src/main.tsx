import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// First, before App pulls in React Flow's CSS: styles.css declares the CSS layer order.
import './styles.css';
import { App } from './App';
import { SetupWizard } from './SetupWizard';
import { readTheme } from './prefs';

// Before first render, so a stored dark choice does not flash light.
document.documentElement.dataset.theme = readTheme();

createRoot(document.getElementById('root')!).render(
  <StrictMode>{location.pathname.startsWith('/setup') ? <SetupWizard /> : <App />}</StrictMode>,
);
