/** Raster images shown as a preview tab instead of the text editor (same list as `fsvc.rs`). */
const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif',
};

function extension(path: string): string {
  const name = path.slice(Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')) + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** MIME type of an image file we can preview, or undefined (SVG opens as text: it is code). */
export function imageMimeType(path: string): string | undefined {
  return IMAGE_TYPES[extension(path)];
}
