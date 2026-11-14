import { deflateSync } from 'node:zlib';
import { pngCrc } from '../../src/modules/files-reporting/demo-png.js';
export function syntheticPng() {
  const chunk = (kind: string, data: Buffer) => {
    const bytes = Buffer.alloc(data.length + 12);
    bytes.writeUInt32BE(data.length, 0);
    bytes.write(kind, 4, 'ascii');
    data.copy(bytes, 8);
    bytes.writeUInt32BE(pngCrc(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(2, 0);
  header.writeUInt32BE(2, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk(
      'IDAT',
      deflateSync(
        Buffer.from([0, 20, 90, 60, 255, 20, 90, 60, 255, 0, 20, 90, 60, 255, 20, 90, 60, 255]),
      ),
    ),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
