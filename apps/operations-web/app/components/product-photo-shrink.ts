// IMG-01: photos are shrunk in the browser before upload so the database keeps small files
// (server cap 512 KiB). The output is always a re-encoded JPEG, which also drops camera metadata
// such as GPS location.
export const PRODUCT_PHOTO_MAX_BYTES = 524_288;
const MAX_SIDE = 1024;

export class PhotoUnreadableError extends Error {}

export async function shrinkPhoto(file: Blob): Promise<ArrayBuffer> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new PhotoUnreadableError('unreadable');
  }
  try {
    let side = MAX_SIDE;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) throw new PhotoUnreadableError('no canvas');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, width, height);
      context.drawImage(bitmap, 0, 0, width, height);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', attempt < 3 ? 0.82 : 0.7),
      );
      if (!blob) throw new PhotoUnreadableError('encode failed');
      if (blob.size <= PRODUCT_PHOTO_MAX_BYTES) return await blob.arrayBuffer();
      side = Math.round(side * 0.75);
    }
    throw new PhotoUnreadableError('too large');
  } finally {
    bitmap.close();
  }
}
