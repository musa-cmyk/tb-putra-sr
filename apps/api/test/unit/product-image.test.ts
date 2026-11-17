import { describe, expect, it } from 'vitest';
import { sniffProductImage } from '../../src/modules/reference-master/product-image.service.js';

// IMG-01: the photo type comes from the bytes, never from the file name or the browser's label.
describe('sniffProductImage', () => {
  const bytes = (...values: number[]) => Uint8Array.from(values);
  it('recognises JPEG, PNG and WebP signatures', () => {
    expect(sniffProductImage(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('image/jpeg');
    expect(sniffProductImage(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe(
      'image/png',
    );
    const webp = new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 ');
    expect(sniffProductImage(webp)).toBe('image/webp');
  });
  it('rejects SVG, HTML, GIF, truncated and empty input', () => {
    const text = (value: string) => new TextEncoder().encode(value);
    expect(sniffProductImage(text('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(sniffProductImage(text('<!doctype html><script>x</script>'))).toBeNull();
    expect(sniffProductImage(text('GIF89a'))).toBeNull();
    expect(sniffProductImage(text('RIFF\0\0\0\0WAVE'))).toBeNull();
    expect(sniffProductImage(bytes(0xff, 0xd8))).toBeNull();
    expect(sniffProductImage(bytes())).toBeNull();
  });
});
