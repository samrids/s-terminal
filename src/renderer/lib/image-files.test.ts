import { describe, expect, it } from 'vitest';
import { imageMimeType } from './image-files';

describe('imageMimeType', () => {
  it('knows the previewable images', () => {
    expect(imageMimeType('C:\\a\\Logo.PNG')).toBe('image/png');
    expect(imageMimeType('C:\\a\\photo.jpeg')).toBe('image/jpeg');
    expect(imageMimeType('docs/x.avif')).toBe('image/avif');
  });

  it('leaves SVG, other files and dot-files to the editor', () => {
    expect(imageMimeType('C:\\a\\icon.svg')).toBeUndefined();
    expect(imageMimeType('C:\\a\\.env')).toBeUndefined();
    expect(imageMimeType('C:\\a.png\\readme')).toBeUndefined();
    expect(imageMimeType('C:\\a\\.png')).toBeUndefined();
  });
});
