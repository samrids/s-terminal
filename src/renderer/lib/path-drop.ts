import type { ShellKind } from '../../shared/types';

/** dataTransfer type for an absolute path dragged from the sidebar (file tree). */
export const DRAG_PATH = 'application/x-nterm-path';

/** PowerShell: characters that make an unquoted argument mean something else. */
const PWSH_SPECIAL = /[\s'"`$&(){}[\];,@#|<>]/;
/** cmd.exe: characters that need the argument in double quotes. */
const CMD_SPECIAL = /[\s&()[\]{}^=;!'+,`~%]/;
/** bash (WSL): characters that need the argument in single quotes. */
const SH_SPECIAL = /[\s'"`$&(){}[\];|<>*?!#\\~]/;

/** Windows path -> path inside WSL: C:\a\b -> /mnt/c/a/b, \\wsl$\Distro\x -> /x. */
export function toWslPath(path: string): string {
  const drive = /^([a-zA-Z]):[\\/]?(.*)$/.exec(path);
  if (drive) {
    const rest = drive[2].replace(/\\/g, '/');
    return `/mnt/${drive[1].toLowerCase()}${rest ? `/${rest}` : ''}`;
  }
  const unc = /^\\\\(?:wsl\$|wsl\.localhost)\\[^\\]+(\\.*)?$/i.exec(path);
  if (unc) {
    return (unc[1] ?? '\\').replace(/\\/g, '/');
  }
  return path.replace(/\\/g, '/');
}

/**
 * A path as it should be typed into a terminal running `shell`, quoted only when needed (like VS
 * Code's drop-a-file-into-the-terminal). The result is also fine as text for Claude Code's prompt.
 */
export function formatPathForShell(path: string, shell: ShellKind): string {
  switch (shell) {
    case 'pwsh':
    case 'powershell':
      return PWSH_SPECIAL.test(path) ? `'${path.replace(/'/g, "''")}'` : path;
    case 'cmd':
      return CMD_SPECIAL.test(path) ? `"${path}"` : path;
    case 'wsl': {
      const p = toWslPath(path);
      return SH_SPECIAL.test(p) ? `'${p.replace(/'/g, "'\\''")}'` : p;
    }
  }
}
