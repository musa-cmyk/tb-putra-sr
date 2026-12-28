// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StatusBadge, toneOf } from '@tbpsr/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LineChart, weekChange } from '../app/components/line-chart';
import { areaOf } from '../app/components/areas';

const days = (values: number[]) =>
  values.map((value, i) => ({ date: `2026-12-${String(i + 1).padStart(2, '0')}`, value }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('UI-COLOR-01 grafik naik dan turun', () => {
  it('memberi arah pada setiap potong garis: naik, turun, tetap', () => {
    const { container } = render(
      <LineChart points={days([1, 3, 2, 2])} label="Penjualan" locale="id-ID" />,
    );
    const lines = [...container.querySelectorAll('path.chart-line')];
    expect(lines.map((line) => line.getAttribute('data-change'))).toEqual(['up', 'down', 'flat']);
    expect(screen.getByRole('img')).toHaveAccessibleName(/tertinggi Rp3 pada 2 Des/);
  });
  it('membandingkan 7 hari terakhir dengan 7 hari sebelumnya, dan diam bila tidak bisa', () => {
    const before = [1, 1, 1, 1, 1, 1, 1];
    expect(weekChange(days([...before, 2, 2, 2, 2, 2, 2, 2]))).toEqual({
      direction: 'up',
      percent: 100,
    });
    expect(weekChange(days([...before, 0, 0, 0, 0, 0, 0, 0]))).toEqual({
      direction: 'down',
      percent: 100,
    });
    expect(weekChange(days([0, 0, 0, 0, 0, 0, 0, ...before]))).toBeNull();
    expect(weekChange(days([1, 2]))).toBeNull();
  });
  it('menunjukkan nilai hari yang ditunjuk beserta selisihnya', () => {
    const { container } = render(
      <LineChart points={days([1000, 3000, 2000])} label="Penjualan" locale="id-ID" />,
    );
    const svg = container.querySelector('svg')!;
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      width: 640,
      height: 220,
    } as DOMRect);
    fireEvent(svg, new MouseEvent('pointermove', { bubbles: true, clientX: 620 }));
    expect(container.querySelector('.chart-tip')).toHaveTextContent('3 DesRp2.000Turun Rp1.000');
    fireEvent(svg, new MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body }));
    expect(container.querySelector('.chart-tip')).toBeNull();
  });
});

describe('UI-COLOR-01 warna status dan bagian kerja', () => {
  it.each([
    ['ACTIVE', 'good'],
    [true, 'good'],
    ['PENDING', 'wait'],
    ['IN_TRANSIT', 'move'],
    ['CONSUMED', 'out'],
    ['FAILED', 'bad'],
    ['DRAFT', 'off'],
    [false, 'off'],
    [undefined, 'off'],
    ['KODE_BARU', 'off'],
  ] as const)('status %s memakai warna %s', (status, tone) => {
    expect(toneOf(status)).toBe(tone);
  });
  it('status selalu punya tulisan, warna hanya tambahan', () => {
    render(<StatusBadge status="REJECTED">Ditolak</StatusBadge>);
    expect(screen.getByText('Ditolak')).toHaveAttribute('data-tone', 'bad');
  });
  it('setiap bagian kerja punya warnanya sendiri', () => {
    expect(
      ['/pos', '/cash/sessions', '/inventory/stock', '/purchasing/orders'].map(areaOf),
    ).toEqual(['sales', 'money', 'stock', 'buy']);
    expect(areaOf('/admin/access')).toBe('setup');
  });
});
