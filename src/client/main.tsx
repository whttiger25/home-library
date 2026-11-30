import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';

// A blocked change in the view-only demo already shows a notice; don't also log it as an error.
window.addEventListener('unhandledrejection', (e) => {
  if ((e.reason as { code?: string } | null)?.code === 'read_only') e.preventDefault();
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
