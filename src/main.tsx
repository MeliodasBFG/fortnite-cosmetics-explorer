import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import './index.css';

// Log unexpected window errors so no silent crash ever blanks the desktop view
window.addEventListener('error', (event) => {
  console.error('[GlobalError]', event.message, event.error);
});
window.addEventListener('unhandledrejection', (event) => {
  console.error('[UnhandledRejection]', event.reason);
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <ErrorBoundary fullScreen label="Fortnite Cosmetics Explorer">
    <App />
  </ErrorBoundary>
);
