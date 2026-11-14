import { inflateSync } from 'node:zlib';
import { AppError } from '../../common/contracts.js';

export const demoPngMaxBytes = 1_048_576;
export function pngCrc(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
// Profil PNG demo: RGB/RGBA 8-bit non-interlaced, tanpa metadata/animasi.
// Batas decode adalah pengaman resource, tidak mengubah limit ukuran unggahan.
export function verifyDemoPng(raw: Uint8Array) {
  const bytes = Buffer.from(raw);
  const reject = () =>
    AppError.validation('file', 'INVALID_PNG', 'PNG demo tidak sah atau tidak didukung.');
  if (
    bytes.length > demoPngMaxBytes ||
    bytes.length < 57 ||
    !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
  )
    throw reject();
  let cursor = 8,
    width = 0,
    height = 0,
    channels = 0,
    ended = false;
  const data: Buffer[] = [];
  while (cursor + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(cursor),
      end = cursor + 12 + length;
    if (end > bytes.length) throw reject();
    const kind = bytes.toString('ascii', cursor + 4, cursor + 8),
      chunk = bytes.subarray(cursor + 8, end - 4);
    if (pngCrc(bytes.subarray(cursor + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) throw reject();
    if (kind === 'IHDR') {
      if (cursor !== 8 || length !== 13) throw reject();
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      channels = chunk[9] === 2 ? 3 : chunk[9] === 6 ? 4 : 0;
      if (
        !width ||
        !height ||
        width > 1024 ||
        height > 1024 ||
        !channels ||
        chunk[8] !== 8 ||
        chunk[10] !== 0 ||
        chunk[11] !== 0 ||
        chunk[12] !== 0
      )
        throw reject();
    } else if (kind === 'IDAT' && channels && !ended) data.push(chunk);
    else if (kind === 'IEND' && length === 0 && data.length) {
      ended = true;
      cursor = end;
      break;
    } else throw reject();
    cursor = end;
  }
  if (!ended || cursor !== bytes.length) throw reject();
  const stride = width * channels + 1,
    expected = stride * height;
  let inflated: Buffer;
  try {
    inflated = inflateSync(Buffer.concat(data), { maxOutputLength: expected });
  } catch {
    throw reject();
  }
  if (inflated.length !== expected) throw reject();
  for (let row = 0; row < height; row++) if (inflated[row * stride]! > 4) throw reject();
  return 'image/png' as const;
}
