// Must stay first: installs window.nterm (the Tauri backend API).
import './lib/tauri-api';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { startPtyBus } from './lib/pty-bus';
import './styles.css';

startPtyBus();

const root = document.getElementById('root');
if (root) {
  // No StrictMode: its double-mount would spawn and immediately kill an extra PTY in dev.
  createRoot(root).render(<App />);
}
