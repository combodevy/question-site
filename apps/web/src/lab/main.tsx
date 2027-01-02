import React from 'react';
import ReactDOM from 'react-dom/client';
import '@/i18n';
import '@/styles/index.css';
import { LabApp } from './LabApp';

if (import.meta.env.PROD && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      // ignore SW registration failure in restricted environments
    });
  });
}

ReactDOM.createRoot(document.getElementById('lab-root')!).render(
  <React.StrictMode>
    <LabApp />
  </React.StrictMode>,
);
