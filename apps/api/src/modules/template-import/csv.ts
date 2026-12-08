import { AppError } from '../../common/contracts.js';

// IMP-01: strict CSV reading for the store's import templates (MCA-v1.0 section 4.1).
// UTF-8 only (a leading BOM from Excel "CSV UTF-8" is allowed), comma or semicolon (Excel in
// Indonesian locale) taken from the header line, RFC 4180 quotes, no formulas evaluated (cells are
// plain text), no control characters other than tab/line breaks.
// Requests are capped at 1 MB; base64 makes the file a third larger.
export const MAX_CSV_BYTES = 700_000;
export const MAX_CSV_ROWS = 2000;

const bad = (code: string, message: string) => AppError.validation('file', code, message);

export function decodeCsv(bytes: Uint8Array): string {
  if (!bytes.byteLength || bytes.byteLength > MAX_CSV_BYTES)
    throw bad('SIZE_LIMIT', 'File kosong atau lebih dari 700 KB; bagi menjadi beberapa file.');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    throw bad('INVALID_UTF8', 'File harus CSV UTF-8. Di Excel: Simpan sebagai → CSV UTF-8.');
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text))
    throw bad('BINARY_CONTENT', 'File berisi karakter yang bukan teks; pastikan file CSV.');
  return text;
}

export function parseCsv(text: string): { header: string[]; rows: string[][] } {
  const firstLine = text.split(/\r?\n/u, 1)[0] ?? '';
  const delimiter =
    (firstLine.match(/;/gu)?.length ?? 0) > (firstLine.match(/,/gu)?.length ?? 0) ? ';' : ',';
  const records: string[][] = [];
  let field = '',
    record: string[] = [],
    quoted = false,
    i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    if (ch === '"' && field === '') {
      quoted = true;
      i++;
    } else if (ch === delimiter) {
      record.push(field);
      field = '';
      i++;
    } else if (ch === '\r' || ch === '\n') {
      record.push(field);
      records.push(record);
      record = [];
      field = '';
      i += ch === '\r' && text[i + 1] === '\n' ? 2 : 1;
    } else {
      field += ch;
      i++;
    }
  }
  if (quoted) throw bad('UNTERMINATED_QUOTE', 'Ada tanda kutip yang tidak ditutup di file.');
  if (field !== '' || record.length) {
    record.push(field);
    records.push(record);
  }
  const nonEmpty = records.filter((r) => r.some((c) => c.trim() !== ''));
  const header = (nonEmpty.shift() ?? []).map((h) => h.trim().toLowerCase());
  if (!header.length) throw bad('NO_HEADER', 'Baris judul kolom tidak ditemukan.');
  if (nonEmpty.length < 1) throw bad('NO_ROWS', 'File tidak berisi data.');
  if (nonEmpty.length > MAX_CSV_ROWS)
    throw bad(
      'ROW_LIMIT',
      `Paling banyak ${MAX_CSV_ROWS} baris per file; bagi menjadi beberapa file.`,
    );
  return { header, rows: nonEmpty };
}
