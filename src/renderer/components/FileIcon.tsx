import type { ReactElement } from 'react';

/**
 * Lightweight file/folder icons: a handful of inline 16x16 SVGs chosen by file name, no icon
 * font or icon pack. Colors follow the common conventions (TS blue, JS yellow, git orange...).
 */

type Glyph =
  | { t: 'badge'; bg: string; fg: string; text: string; size?: number }
  | { t: 'text'; color: string; text: string; size?: number }
  | { t: 'doc'; color: string }
  | { t: 'key' }
  | { t: 'git' }
  | { t: 'lock' }
  | { t: 'image' }
  | { t: 'docker'; color: string }
  | { t: 'compose' }
  | { t: 'gear'; color: string }
  | { t: 'table' }
  | { t: 'office'; color: string; letter: string }
  | { t: 'pdf' }
  | { t: 'zip' }
  | { t: 'markdown' }
  | { t: 'claude' }
  | { t: 'info' };

const BY_NAME: Record<string, Glyph> = {
  'package.json': { t: 'badge', bg: '#cb3837', fg: '#ffffff', text: 'n', size: 10 },
  'package-lock.json': { t: 'lock' },
  'yarn.lock': { t: 'lock' },
  'pnpm-lock.yaml': { t: 'lock' },
  'bun.lockb': { t: 'lock' },
  'tsconfig.json': { t: 'badge', bg: '#3178c6', fg: '#ffffff', text: 'TS', size: 7 },
  dockerfile: { t: 'docker', color: '#2496ed' },
  '.dockerignore': { t: 'docker', color: '#6c7a89' },
  '.gitignore': { t: 'git' },
  '.gitattributes': { t: 'git' },
  '.gitmodules': { t: 'git' },
  '.gitkeep': { t: 'git' },
  'agents.md': { t: 'claude' },
  'claude.md': { t: 'claude' },
  'readme.md': { t: 'info' },
  license: { t: 'doc', color: '#d4a72c' },
  'license.md': { t: 'doc', color: '#d4a72c' },
  '.editorconfig': { t: 'gear', color: '#9da5b4' },
  '.npmrc': { t: 'badge', bg: '#cb3837', fg: '#ffffff', text: 'n', size: 10 },
  makefile: { t: 'text', color: '#6d8086', text: 'M', size: 11 },
  gnumakefile: { t: 'text', color: '#6d8086', text: 'M', size: 11 },
  'cmakelists.txt': { t: 'badge', bg: '#064f8c', fg: '#ffffff', text: 'CM', size: 7 },
};

const BY_EXT: Record<string, Glyph> = {
  ts: { t: 'badge', bg: '#3178c6', fg: '#ffffff', text: 'TS', size: 7 },
  mts: { t: 'badge', bg: '#3178c6', fg: '#ffffff', text: 'TS', size: 7 },
  cts: { t: 'badge', bg: '#3178c6', fg: '#ffffff', text: 'TS', size: 7 },
  tsx: { t: 'badge', bg: '#3178c6', fg: '#ffffff', text: 'TX', size: 7 },
  js: { t: 'badge', bg: '#f1e05a', fg: '#1e1e1e', text: 'JS', size: 7 },
  mjs: { t: 'badge', bg: '#f1e05a', fg: '#1e1e1e', text: 'JS', size: 7 },
  cjs: { t: 'badge', bg: '#f1e05a', fg: '#1e1e1e', text: 'JS', size: 7 },
  jsx: { t: 'badge', bg: '#f1e05a', fg: '#1e1e1e', text: 'JX', size: 7 },
  json: { t: 'text', color: '#cbcb41', text: '{}', size: 10 },
  jsonc: { t: 'text', color: '#cbcb41', text: '{}', size: 10 },
  md: { t: 'markdown' },
  markdown: { t: 'markdown' },
  mdx: { t: 'markdown' },
  yml: { t: 'text', color: '#a074c4', text: 'Y', size: 11 },
  yaml: { t: 'text', color: '#a074c4', text: 'Y', size: 11 },
  toml: { t: 'gear', color: '#9c4221' },
  ini: { t: 'gear', color: '#9da5b4' },
  cfg: { t: 'gear', color: '#9da5b4' },
  conf: { t: 'gear', color: '#9da5b4' },
  config: { t: 'gear', color: '#9da5b4' },
  properties: { t: 'gear', color: '#9da5b4' },
  css: { t: 'text', color: '#42a5f5', text: '#', size: 11 },
  scss: { t: 'text', color: '#cd6799', text: '#', size: 11 },
  less: { t: 'text', color: '#563d7c', text: '#', size: 11 },
  html: { t: 'text', color: '#e44d26', text: '<>', size: 9 },
  htm: { t: 'text', color: '#e44d26', text: '<>', size: 9 },
  xml: { t: 'text', color: '#e37933', text: '<>', size: 9 },
  svg: { t: 'image' },
  png: { t: 'image' },
  jpg: { t: 'image' },
  jpeg: { t: 'image' },
  gif: { t: 'image' },
  webp: { t: 'image' },
  ico: { t: 'image' },
  bmp: { t: 'image' },
  avif: { t: 'image' },
  // C family and other languages
  c: { t: 'badge', bg: '#555555', fg: '#ffffff', text: 'C', size: 9 },
  cpp: { t: 'badge', bg: '#f34b7d', fg: '#ffffff', text: 'C+', size: 7 },
  cc: { t: 'badge', bg: '#f34b7d', fg: '#ffffff', text: 'C+', size: 7 },
  cxx: { t: 'badge', bg: '#f34b7d', fg: '#ffffff', text: 'C+', size: 7 },
  h: { t: 'text', color: '#a074c4', text: 'h', size: 11 },
  hpp: { t: 'text', color: '#a074c4', text: 'h', size: 11 },
  hh: { t: 'text', color: '#a074c4', text: 'h', size: 11 },
  kt: { t: 'badge', bg: '#a97bff', fg: '#ffffff', text: 'KT', size: 7 },
  kts: { t: 'badge', bg: '#a97bff', fg: '#ffffff', text: 'KT', size: 7 },
  swift: { t: 'badge', bg: '#f05138', fg: '#ffffff', text: 'SW', size: 7 },
  rb: { t: 'badge', bg: '#cc342d', fg: '#ffffff', text: 'RB', size: 7 },
  dart: { t: 'badge', bg: '#00b4ab', fg: '#ffffff', text: 'DA', size: 7 },
  lua: { t: 'badge', bg: '#000080', fg: '#ffffff', text: 'LU', size: 7 },
  svelte: { t: 'text', color: '#ff3e00', text: 'S', size: 11 },
  astro: { t: 'text', color: '#ff5d01', text: 'A', size: 11 },
  // Delphi / Pascal
  pas: { t: 'badge', bg: '#e3f171', fg: '#1e1e1e', text: 'PA', size: 7 },
  pp: { t: 'badge', bg: '#e3f171', fg: '#1e1e1e', text: 'PA', size: 7 },
  dpr: { t: 'badge', bg: '#ee1f35', fg: '#ffffff', text: 'DP', size: 7 },
  dpk: { t: 'badge', bg: '#ee1f35', fg: '#ffffff', text: 'DP', size: 7 },
  dproj: { t: 'badge', bg: '#ee1f35', fg: '#ffffff', text: 'DP', size: 7 },
  dfm: { t: 'text', color: '#ee1f35', text: 'F', size: 11 },
  fmx: { t: 'text', color: '#ee1f35', text: 'F', size: 11 },
  // Data and schemas
  graphql: { t: 'text', color: '#e10098', text: 'GQ', size: 7.5 },
  gql: { t: 'text', color: '#e10098', text: 'GQ', size: 7.5 },
  proto: { t: 'text', color: '#4285f4', text: 'PB', size: 7.5 },
  prisma: { t: 'text', color: '#5a67d8', text: 'P', size: 11 },
  ipynb: { t: 'badge', bg: '#f37626', fg: '#ffffff', text: 'NB', size: 7 },
  db: { t: 'text', color: '#e38c00', text: 'DB', size: 7.5 },
  sqlite: { t: 'text', color: '#e38c00', text: 'DB', size: 7.5 },
  sqlite3: { t: 'text', color: '#e38c00', text: 'DB', size: 7.5 },
  // Media and fonts
  mp3: { t: 'text', color: '#e91e63', text: '♪', size: 11 },
  wav: { t: 'text', color: '#e91e63', text: '♪', size: 11 },
  flac: { t: 'text', color: '#e91e63', text: '♪', size: 11 },
  ogg: { t: 'text', color: '#e91e63', text: '♪', size: 11 },
  m4a: { t: 'text', color: '#e91e63', text: '♪', size: 11 },
  mp4: { t: 'text', color: '#ff5722', text: '▶', size: 9 },
  mov: { t: 'text', color: '#ff5722', text: '▶', size: 9 },
  webm: { t: 'text', color: '#ff5722', text: '▶', size: 9 },
  mkv: { t: 'text', color: '#ff5722', text: '▶', size: 9 },
  avi: { t: 'text', color: '#ff5722', text: '▶', size: 9 },
  ttf: { t: 'text', color: '#9da5b4', text: 'Aa', size: 8 },
  otf: { t: 'text', color: '#9da5b4', text: 'Aa', size: 8 },
  woff: { t: 'text', color: '#9da5b4', text: 'Aa', size: 8 },
  woff2: { t: 'text', color: '#9da5b4', text: 'Aa', size: 8 },
  // Build
  mk: { t: 'text', color: '#6d8086', text: 'M', size: 11 },
  cmake: { t: 'badge', bg: '#064f8c', fg: '#ffffff', text: 'CM', size: 7 },
  gradle: { t: 'badge', bg: '#02303a', fg: '#ffffff', text: 'GR', size: 7 },
  tf: { t: 'badge', bg: '#7b42bc', fg: '#ffffff', text: 'TF', size: 7 },
  tfvars: { t: 'badge', bg: '#7b42bc', fg: '#ffffff', text: 'TF', size: 7 },
  py: { t: 'badge', bg: '#3572a5', fg: '#ffd43b', text: 'PY', size: 7 },
  cs: { t: 'badge', bg: '#68217a', fg: '#ffffff', text: 'C#', size: 7 },
  csproj: { t: 'badge', bg: '#68217a', fg: '#ffffff', text: 'C#', size: 7 },
  sln: { t: 'badge', bg: '#68217a', fg: '#ffffff', text: 'SL', size: 7 },
  java: { t: 'badge', bg: '#b07219', fg: '#ffffff', text: 'J', size: 9 },
  go: { t: 'badge', bg: '#00add8', fg: '#ffffff', text: 'GO', size: 7 },
  rs: { t: 'badge', bg: '#dea584', fg: '#1e1e1e', text: 'RS', size: 7 },
  php: { t: 'badge', bg: '#777bb4', fg: '#ffffff', text: 'P', size: 9 },
  vue: { t: 'text', color: '#41b883', text: 'V', size: 11 },
  sql: { t: 'text', color: '#e38c00', text: 'SQ', size: 7.5 },
  ps1: { t: 'text', color: '#5391fe', text: '>_', size: 8.5 },
  psm1: { t: 'text', color: '#5391fe', text: '>_', size: 8.5 },
  sh: { t: 'text', color: '#89e051', text: '>_', size: 8.5 },
  bash: { t: 'text', color: '#89e051', text: '>_', size: 8.5 },
  bat: { t: 'text', color: '#c1f12e', text: '>_', size: 8.5 },
  cmd: { t: 'text', color: '#c1f12e', text: '>_', size: 8.5 },
  csv: { t: 'table' },
  tsv: { t: 'table' },
  // Office: page + colored letter tile, like the Office app icons
  doc: { t: 'office', color: '#2b579a', letter: 'W' },
  docx: { t: 'office', color: '#2b579a', letter: 'W' },
  docm: { t: 'office', color: '#2b579a', letter: 'W' },
  dotx: { t: 'office', color: '#2b579a', letter: 'W' },
  rtf: { t: 'office', color: '#2b579a', letter: 'W' },
  odt: { t: 'office', color: '#2b579a', letter: 'W' },
  xls: { t: 'office', color: '#217346', letter: 'X' },
  xlsx: { t: 'office', color: '#217346', letter: 'X' },
  xlsm: { t: 'office', color: '#217346', letter: 'X' },
  xlsb: { t: 'office', color: '#217346', letter: 'X' },
  xltx: { t: 'office', color: '#217346', letter: 'X' },
  ods: { t: 'office', color: '#217346', letter: 'X' },
  ppt: { t: 'office', color: '#d24726', letter: 'P' },
  pptx: { t: 'office', color: '#d24726', letter: 'P' },
  pptm: { t: 'office', color: '#d24726', letter: 'P' },
  ppsx: { t: 'office', color: '#d24726', letter: 'P' },
  potx: { t: 'office', color: '#d24726', letter: 'P' },
  odp: { t: 'office', color: '#d24726', letter: 'P' },
  pdf: { t: 'pdf' },
  zip: { t: 'zip' },
  gz: { t: 'zip' },
  tgz: { t: 'zip' },
  tar: { t: 'zip' },
  bz2: { t: 'zip' },
  xz: { t: 'zip' },
  '7z': { t: 'zip' },
  rar: { t: 'zip' },
  lock: { t: 'lock' },
  log: { t: 'doc', color: '#7f8c8d' },
  txt: { t: 'doc', color: '#9da5b4' },
  exe: { t: 'gear', color: '#9da5b4' },
  dll: { t: 'gear', color: '#9da5b4' },
};

function glyphFor(name: string): Glyph {
  const lower = name.toLowerCase();
  const byName = BY_NAME[lower];
  if (byName) {
    return byName;
  }
  if (lower === '.env' || lower.startsWith('.env.') || lower.endsWith('.env')) {
    return { t: 'key' };
  }
  if (lower.startsWith('docker-compose') || lower.startsWith('compose.y') || lower.startsWith('compose.override.')) {
    return { t: 'compose' };
  }
  if (lower.startsWith('dockerfile') || lower.endsWith('.dockerfile')) {
    return { t: 'docker', color: '#2496ed' };
  }
  if (lower.startsWith('.git')) {
    return { t: 'git' };
  }
  const dot = lower.lastIndexOf('.');
  const ext = dot > 0 ? lower.slice(dot + 1) : '';
  return BY_EXT[ext] ?? { t: 'doc', color: '#9da5b4' };
}

const DOC_OUTLINE = 'M3.5 1.5h6l3 3v10h-9z';

function renderGlyph(g: Glyph): ReactElement {
  switch (g.t) {
    case 'badge':
      return (
        <>
          <rect x="1.5" y="2.5" width="13" height="11" rx="2" fill={g.bg} />
          <text x="8" y="8.4" textAnchor="middle" dominantBaseline="middle" fontSize={g.size ?? 7} fontWeight="700" fill={g.fg}>
            {g.text}
          </text>
        </>
      );
    case 'text':
      return (
        <text x="8" y="8.6" textAnchor="middle" dominantBaseline="middle" fontSize={g.size ?? 9} fontWeight="700" fill={g.color}>
          {g.text}
        </text>
      );
    case 'doc':
      return (
        <g fill="none" stroke={g.color} strokeWidth="1.1" strokeLinejoin="round">
          <path d={DOC_OUTLINE} />
          <path d="M9.5 1.5v3h3M5.5 8h5M5.5 10.5h5" />
        </g>
      );
    case 'key':
      return (
        <g fill="none" stroke="#e5c07b" strokeWidth="1.4" strokeLinecap="round">
          <circle cx="5.5" cy="8" r="2.6" />
          <path d="M8.1 8h6M12 8v2.4M14 8v1.6" />
        </g>
      );
    case 'git':
      return (
        <>
          <rect x="3" y="3" width="10" height="10" rx="1.8" transform="rotate(45 8 8)" fill="#e84e31" />
          <g stroke="#ffffff" strokeWidth="1.1" fill="#ffffff">
            <path d="M6.6 5.6v4.8M6.6 7.4l2.6 1.4" fill="none" />
            <circle cx="6.6" cy="10.6" r="0.9" />
            <circle cx="9.5" cy="9" r="0.9" />
            <circle cx="6.6" cy="5.4" r="0.9" />
          </g>
        </>
      );
    case 'lock':
      return (
        <g fill="none" stroke="#9da5b4" strokeWidth="1.2">
          <rect x="3.5" y="7" width="9" height="7" rx="1.2" fill="#9da5b433" />
          <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
        </g>
      );
    case 'image':
      return (
        <g fill="none" stroke="#a074c4" strokeWidth="1.2" strokeLinejoin="round">
          <rect x="1.8" y="3" width="12.4" height="10" rx="1.3" />
          <path d="M2.5 12l3.8-4 2.7 2.6 1.8-1.8 3 3" />
          <circle cx="10.6" cy="6" r="1" fill="#a074c4" stroke="none" />
        </g>
      );
    case 'office':
      return (
        <>
          <path d="M5.5 1.5h6l3 3v10h-9z" fill="#ffffff14" stroke="#c5c5c5" strokeWidth="1" strokeLinejoin="round" />
          <path d="M11.5 1.5v3h3" fill="none" stroke="#c5c5c5" strokeWidth="1" strokeLinejoin="round" />
          <rect x="0.8" y="4" width="9" height="8.5" rx="1.6" fill={g.color} />
          <text x="5.3" y="8.5" textAnchor="middle" dominantBaseline="middle" fontSize="7" fontWeight="700" fill="#ffffff">
            {g.letter}
          </text>
        </>
      );
    case 'pdf':
      return (
        <>
          <path d="M2.5 1.5h7.5l3.5 3.5v9.5h-11z" fill="#d93025" />
          <path d="M10 1.5v3.5h3.5" fill="#f28b82" />
          <text x="8" y="10.6" textAnchor="middle" dominantBaseline="middle" fontSize="4.6" fontWeight="800" fill="#ffffff">
            PDF
          </text>
        </>
      );
    case 'zip':
      return (
        <>
          <path d="M2.5 1.5h11v13h-11z" fill="#b0885022" stroke="#b08850" strokeWidth="1" strokeLinejoin="round" />
          <g fill="#d4a75a">
            <rect x="6.5" y="1.5" width="1.5" height="1.3" />
            <rect x="8" y="2.8" width="1.5" height="1.3" />
            <rect x="6.5" y="4.1" width="1.5" height="1.3" />
            <rect x="8" y="5.4" width="1.5" height="1.3" />
            <rect x="6.5" y="6.7" width="1.5" height="1.3" />
          </g>
          <rect x="6.3" y="8.6" width="3.4" height="3.4" rx="0.6" fill="none" stroke="#d4a75a" strokeWidth="1.1" />
        </>
      );
    case 'markdown':
      return (
        <g fill="none" stroke="#519aba" strokeWidth="1.15" strokeLinejoin="round" strokeLinecap="round">
          <rect x="1" y="3.5" width="14" height="9" rx="1.5" />
          <path d="M3.4 10.2V5.8l1.8 2 1.8-2v4.4" />
          <path d="M11.3 5.8v4.2M9.6 8.4l1.7 1.8 1.7-1.8" />
        </g>
      );
    case 'compose':
      return (
        <g strokeLinejoin="round">
          <rect x="2" y="9.5" width="12" height="4" rx="1" fill="#2496ed" />
          <rect x="3.2" y="5.6" width="9.6" height="3.4" rx="1" fill="#2496ed" fillOpacity="0.75" />
          <rect x="4.4" y="2.2" width="7.2" height="2.9" rx="1" fill="#2496ed" fillOpacity="0.5" />
          <path d="M4 11.5h8M5 7.3h6" stroke="#0b3a5c" strokeWidth="0.9" />
        </g>
      );
    case 'docker':
      return (
        <g fill={g.color}>
          <rect x="2.5" y="7" width="2.6" height="2.3" />
          <rect x="5.4" y="7" width="2.6" height="2.3" />
          <rect x="8.3" y="7" width="2.6" height="2.3" />
          <rect x="5.4" y="4.4" width="2.6" height="2.3" />
          <path d="M1.5 9.8h12.6c.5-1 .5-1.8 1.2-2.2-.6-.6-1.4-.6-2-.3-.2-1-.8-1.6-1.4-1.9-.5.6-.6 1.4-.4 2.1H1.5c-.1 2.5 1.6 4.8 5.2 4.8 3.5 0 5.8-1.3 7-3.6" />
        </g>
      );
    case 'gear':
      return (
        <g fill="none" stroke={g.color} strokeWidth="1.3">
          <circle cx="8" cy="8" r="2.2" />
          <path d="M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6l1.4 1.4M11 11l1.4 1.4M3.6 12.4L5 11M11 5l1.4-1.4" strokeLinecap="round" />
        </g>
      );
    case 'table':
      return (
        <g fill="none" stroke="#3c9a5f" strokeWidth="1.1">
          <rect x="2" y="2.5" width="12" height="11" rx="1.2" fill="#3c9a5f22" />
          <path d="M2 6.2h12M2 9.8h12M6.3 2.5v11" />
        </g>
      );
    case 'claude':
      return (
        <g stroke="#d97757" strokeWidth="1.7" strokeLinecap="round">
          <path d="M8 2.2v11.6M2.2 8h11.6M3.9 3.9l8.2 8.2M12.1 3.9l-8.2 8.2" />
        </g>
      );
    case 'info':
      return (
        <g fill="none" stroke="#519aba" strokeWidth="1.3">
          <circle cx="8" cy="8" r="6" />
          <path d="M8 7.2v4" strokeLinecap="round" />
          <circle cx="8" cy="5" r="0.8" fill="#519aba" stroke="none" />
        </g>
      );
  }
}

/** Folders that are tooling/vendor rather than source get a dimmer color. */
const DIM_FOLDERS = new Set(['.git', '.github', '.vscode', '.idea', 'node_modules', 'dist', 'out', 'build', '.next', 'bin', 'obj']);

export function FolderIcon({ name, open }: { name: string; open: boolean }) {
  const color = DIM_FOLDERS.has(name.toLowerCase()) ? '#8d7a5a' : '#dcb67a';
  return (
    <svg className="file-icon" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      {open ? (
        <path d="M1.5 3.5h4.2l1.4 1.5h6.4v2H4.4L2.3 12.8 1.5 12.5zM4.4 7h10.4l-2.2 6.5H2.2z" fill={color} />
      ) : (
        <path d="M1.5 3.5h4.2l1.4 1.5h7.4v7.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" fill={color} />
      )}
    </svg>
  );
}

export function FileIcon({ name }: { name: string }) {
  return (
    <svg className="file-icon" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fontFamily="Segoe UI, sans-serif">
      {renderGlyph(glyphFor(name))}
    </svg>
  );
}
