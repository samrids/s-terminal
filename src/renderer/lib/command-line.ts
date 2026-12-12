/** The program a command line starts with, lower-case, without path, quotes, `&` or extension. */
export function commandProgram(command: string): string {
  const first = command.trim().replace(/^&\s*/, '').match(/^(?:"([^"]*)"|'([^']*)'|(\S+))/);
  const word = first?.[1] ?? first?.[2] ?? first?.[3] ?? '';
  const name = word.split(/[\\/]/).pop() ?? '';
  return name.replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase();
}
