// Copies the conpty.dll / OpenConsole.exe that node-pty ships (from Windows Terminal, MIT) into
// src-tauri/conpty/, where the Tauri bundle picks them up as resources. node-pty itself is never
// loaded: it is only the source of these two files, the same build VS Code uses.
const { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } = require('node:fs');
const { join } = require('node:path');

const root = join(__dirname, '..');
const base = join(root, 'node_modules', 'node-pty', 'third_party', 'conpty');
const arch = process.arch === 'arm64' ? 'win10-arm64' : 'win10-x64';
const versions = existsSync(base) ? readdirSync(base).filter((d) => statSync(join(base, d)).isDirectory()).sort() : [];
if (versions.length === 0) {
  console.error('node-pty conpty binaries not found; run `npm install` first.');
  process.exit(1);
}
const src = join(base, versions[versions.length - 1], arch);
const dest = join(root, 'src-tauri', 'conpty');
mkdirSync(dest, { recursive: true });
for (const file of ['conpty.dll', 'OpenConsole.exe']) {
  const from = join(src, file);
  const to = join(dest, file);
  if (!existsSync(to) || statSync(to).size !== statSync(from).size || statSync(to).mtimeMs < statSync(from).mtimeMs) {
    copyFileSync(from, to);
  }
}
console.log(`conpty ${versions[versions.length - 1]} (${arch}) -> src-tauri/conpty`);
