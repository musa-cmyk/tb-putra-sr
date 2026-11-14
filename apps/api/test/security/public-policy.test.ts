import { describe, expect, it } from 'vitest';
import { publicMapUrl } from '../../src/modules/public-catalog/publication.schemas.js';
import {
  hoursSchema,
  inquiryUrl,
  openingStatus,
  safePublicText,
} from '../../src/modules/public-catalog/public-policy.js';

const weekly = Object.fromEntries(
  ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'].map((day) => [
    day,
    [{ open: '08:00', close: '17:00' }],
  ]),
);
const hours = { timezone: 'Asia/Jakarta', weekly, holiday_overrides: [] };
describe('PUB-AC-009/010: kontak dan jadwal publik aman', () => {
  it('Tautan Maps owner dipertahankan; protokol, host palsu dan kredensial ditolak', () => {
    const approved = 'https://maps.app.goo.gl/z5AEZZBR24Wjz6nh9?g_st=ac';
    expect(publicMapUrl.parse(approved)).toBe(approved);
    for (const value of [
      'javascript:alert(1)',
      'http://maps.app.goo.gl/abc',
      'https://maps.app.goo.gl.evil.test/abc',
      'https://user@maps.app.goo.gl/abc',
      'https://maps.app.goo.gl:444/abc',
      'https://example.test/redirect',
    ])
      expect(publicMapUrl.safeParse(value).success).toBe(false);
  });
  it('Menggunakan zona waktu dan batas tutup eksklusif', () => {
    expect(openingStatus(hours, new Date('2026-10-12T00:59:00Z'))).toBe('CLOSED');
    expect(openingStatus(hours, new Date('2026-10-12T01:00:00Z'))).toBe('OPEN');
    expect(openingStatus(hours, new Date('2026-10-12T10:00:00Z'))).toBe('CLOSED');
  });
  it('Hari libur menggantikan jadwal mingguan', () => {
    expect(
      openingStatus(
        {
          ...hours,
          holiday_overrides: [{ date: '2026-10-12', closed: true, label: 'Libur sintetis' }],
        },
        new Date('2026-10-12T02:00:00Z'),
      ),
    ).toBe('CLOSED');
  });
  it.each([
    null,
    { ...hours, timezone: 'invalid' },
    { ...hours, weekly: { MONDAY: [] } },
    { ...hours, weekly: { ...weekly, MONDAY: [{ open: '20:00', close: '02:00' }] } },
    {
      ...hours,
      weekly: {
        ...weekly,
        MONDAY: [
          { open: '08:00', close: '12:00' },
          { open: '11:00', close: '13:00' },
        ],
      },
    },
    { ...hours, holiday_overrides: [{ date: '2026-02-30', closed: true, label: 'Invalid' }] },
    { ...hours, holiday_overrides: [{ date: '2026-10-12', closed: false, label: 'Invalid' }] },
    {
      ...hours,
      holiday_overrides: [
        { date: '2026-10-12', closed: true, label: 'A' },
        { date: '2026-10-12', closed: true, label: 'B' },
      ],
    },
  ])('Jadwal tidak lengkap/tidak sah ditolak: %j', (candidate) => {
    expect(hoursSchema.safeParse(candidate).success).toBe(false);
    expect(openingStatus(candidate)).toBe('CONTACT_STORE');
  });
  it('Nomor belum valid tidak menampilkan CTA', () => {
    expect(inquiryUrl(null, 'Produk')).toBeNull();
    expect(inquiryUrl('javascript:alert(1)', 'Produk')).toBeNull();
    expect(inquiryUrl('+6280000000000', 'Nama & produk / https://public.test/produk/bata')).toBe(
      'https://wa.me/6280000000000?text=Nama%20%26%20produk%20%2F%20https%3A%2F%2Fpublic.test%2Fproduk%2Fbata',
    );
  });
  it('Teks kosong, terlalu panjang atau berisi kontrol tidak diteruskan', () => {
    expect(safePublicText(' aman ', 20)).toBe('aman');
    expect(safePublicText('unsafe\n', 20)).toBeNull();
    expect(safePublicText({ secret: 'no' }, 20)).toBeNull();
  });
});
