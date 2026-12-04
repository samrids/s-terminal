import { useEffect } from 'react';
import type { VersionInfo } from '../../shared/types';
// Small enough that Vite inlines it as a data: URL in builds (allowed by the CSP's img-src).
import appIcon from '../../../build/icon.svg';

interface Props {
  versions: VersionInfo | undefined;
  onClose(): void;
}

const AUTHOR = 'Atchari Wacheesat';

/** Help → About: what n-terminal is, who made it, and the versions in use. */
export function AboutDialog({ versions, onClose }: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' || e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const rows: [string, string | number | undefined][] = [
    ['Tauri', versions?.tauri],
    ['WebView2', versions?.webview2],
    ['xterm.js', __XTERM_VERSION__],
    ['Windows build', versions?.windowsBuild],
  ];

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="about-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="about-title"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <img className="about-icon" src={appIcon} alt="" width={64} height={64} />
        <h2 id="about-title" className="about-title">
          n-terminal-tauri
        </h2>
        <div className="about-version">Version {versions?.app ?? '…'}</div>
        <p className="about-desc">A Windows terminal for Claude Code that renders Thai correctly. Tauri port of n-terminal.</p>
        <div className="about-credit">
          <span className="about-credit-label">Created by</span>
          <span className="about-credit-name">{AUTHOR}</span>
        </div>
        <table className="about-versions">
          <tbody>
            {rows.map(([name, value]) => (
              <tr key={name}>
                <th>{name}</th>
                <td>{value ?? '…'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="about-legal">
          © 2026 {AUTHOR} · MIT License
          <br />
          Terminal setup adapted from Visual Studio Code (MIT).
        </p>
        <button className="about-close" autoFocus onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}
