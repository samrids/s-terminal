// Must stay first: installs window.nterm (the Tauri backend API).
import './lib/tauri-api';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { startPtyBus } from './lib/pty-bus';
import './styles.css';

startPtyBus();

// The installed app has no DevTools: errors the page does not handle go to the log file.
const describe = (e: unknown): string => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));
window.addEventListener('error', (e) => {
  window.nterm.app.log('error', `${describe(e.error ?? e.message)} (${e.filename}:${e.lineno}:${e.colno})`);
});
window.addEventListener('unhandledrejection', (e) => {
  window.nterm.app.log('error', `Unhandled promise rejection: ${describe(e.reason)}`);
});

const root = document.getElementById('root');
if (root) {
  // No StrictMode: its double-mount would spawn and immediately kill an extra PTY in dev.
  createRoot(root).render(<App />);
}
