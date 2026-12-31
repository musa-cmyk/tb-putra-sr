import { describe, expect, it } from 'vitest';
import { openingHours } from '../app/opening-hours';

const day = (open: string, close: string) => [{ open, close }];

describe('PUB-FR-008 / PUB-AC-010 jam buka mudah dibaca', () => {
  it('mengurutkan hari dari Senin dan menggabungkan hari berurutan dengan jam sama', () => {
    expect(
      openingHours({
        timezone: 'Asia/Jakarta',
        weekly: {
          FRIDAY: day('08:00', '11:00'),
          SUNDAY: [],
          MONDAY: day('08:00', '16:00'),
          TUESDAY: day('08:00', '16:00'),
          SATURDAY: day('08:00', '16:00'),
          THURSDAY: day('08:00', '16:00'),
          WEDNESDAY: day('08:00', '16:00'),
        },
      }),
    ).toEqual([
      { days: 'Senin–Kamis', time: '08.00–16.00 WIB' },
      { days: 'Jumat', time: '08.00–11.00 WIB' },
      { days: 'Sabtu', time: '08.00–16.00 WIB' },
      { days: 'Minggu', time: 'Tutup' },
    ]);
  });

  it('menampilkan jeda siang dan zona waktu lain apa adanya; hari tanpa data berarti tutup', () => {
    const [first, rest] = openingHours({
      timezone: 'Asia/Singapore',
      weekly: { MONDAY: [...day('08:00', '12:00'), ...day('13:00', '16:00')] },
    });
    expect(first).toEqual({ days: 'Senin', time: '08.00–12.00, 13.00–16.00 Asia/Singapore' });
    expect(rest).toEqual({ days: 'Selasa–Minggu', time: 'Tutup' });
  });
});
