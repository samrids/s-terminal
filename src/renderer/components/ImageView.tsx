import { useEffect, useState } from 'react';
import { basename, dirname, watchDir } from '../lib/fs-watch';

interface Props {
  path: string;
  mimeType: string;
  visible: boolean;
}

type Status =
  | { kind: 'loading' }
  | { kind: 'image'; url: string; bytes: number }
  | { kind: 'error'; message: string };

function formatBytes(n: number): string {
  if (n < 1024) {
    return `${n} B`;
  }
  if (n < 1048576) {
    return `${(n / 1024).toFixed(1)} KB`;
  }
  return `${(n / 1048576).toFixed(1)} MB`;
}

/**
 * Read-only preview of an image file, opened from the file tree like any file tab (closed the same
 * way: × or Ctrl+W).
 */
export function ImageView({ path, mimeType, visible }: Props) {
  return (
    <div className="file-view image-view" style={{ display: visible ? 'flex' : 'none' }}>
      <ImagePreview path={path} mimeType={mimeType} />
    </div>
  );
}

/**
 * The image itself plus its size line; fills its (flex column) parent. Also used by diff tabs of
 * images. Follows changes on disk. Click the image to switch between fit and 100 %.
 */
export function ImagePreview({ path, mimeType }: { path: string; mimeType: string }) {
  const [status, setStatus] = useState<Status>({ kind: 'loading' });
  const [size, setSize] = useState<{ w: number; h: number } | undefined>();
  const [actualSize, setActualSize] = useState(false);

  useEffect(() => {
    let disposed = false;
    let url: string | undefined;

    const load = async (): Promise<void> => {
      try {
        const buf = await window.nterm.fs.readImage(path);
        if (disposed) {
          return;
        }
        const next = URL.createObjectURL(new Blob([buf], { type: mimeType }));
        if (url) {
          URL.revokeObjectURL(url);
        }
        url = next;
        setStatus({ kind: 'image', url: next, bytes: buf.byteLength });
      } catch (e) {
        if (!disposed) {
          setStatus({ kind: 'error', message: String(e) });
        }
      }
    };

    void load();
    const name = basename(path).toLowerCase();
    const unwatch = watchDir(dirname(path), (changed) => {
      if (changed === null || changed.toLowerCase() === name) {
        void load();
      }
    });

    return () => {
      disposed = true;
      unwatch();
      if (url) {
        URL.revokeObjectURL(url);
      }
    };
  }, [path, mimeType]);

  return (
    <div className="image-preview">
      {status.kind === 'image' ? (
        <>
          <div className={`image-stage${actualSize ? ' actual' : ''}`}>
            <img
              src={status.url}
              alt={basename(path)}
              draggable={false}
              title={actualSize ? 'Click to fit the window' : 'Click to show at 100 %'}
              onClick={() => setActualSize((a) => !a)}
              onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            />
          </div>
          <div className="image-info">
            {size && `${size.w} × ${size.h} px · `}
            {formatBytes(status.bytes)} · {actualSize ? '100 %' : 'Fit'}
          </div>
        </>
      ) : (
        <div className="file-message">
          {status.kind === 'loading' ? 'Loading…' : `Could not show image: ${status.message}`}
        </div>
      )}
    </div>
  );
}
