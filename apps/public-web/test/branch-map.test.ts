// @vitest-environment jsdom
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { BranchMap, mapTiles } from '../app/branch-map';
import type { PublicBranch } from '../app/catalog-api';

afterEach(cleanup);
const branch: PublicBranch = {
  code: 'X',
  name: 'Cabang Contoh',
  address: {},
  phone: null,
  whatsapp: null,
  map_url: 'https://www.google.com/maps?q=-7.44512,110.7550745',
  map_point: { latitude: -7.44512, longitude: 110.7550745 },
  opening_status: 'CONTACT_STORE',
  business_hours: null,
};

describe('PUB-MAP-01 gambar peta cabang', () => {
  it('menaruh titik toko tepat di tengah dan menutup seluruh peta', () => {
    const tiles = mapTiles(branch.map_point!);
    // Checked by eye against openstreetmap.org: the shop is at pixel 89,44 of this tile.
    expect(tiles).toContainEqual({
      src: 'https://tile.openstreetmap.org/16/52930/34127.png',
      left: -89,
      top: -44,
    });
    expect(Math.min(...tiles.map((tile) => tile.left))).toBeLessThanOrEqual(-320);
    expect(Math.max(...tiles.map((tile) => tile.left + 256))).toBeGreaterThanOrEqual(320);
    expect(Math.min(...tiles.map((tile) => tile.top))).toBeLessThanOrEqual(-150);
    expect(Math.max(...tiles.map((tile) => tile.top + 256))).toBeGreaterThanOrEqual(150);
    expect(tiles.length).toBeLessThanOrEqual(12);
  });

  it('memuat gambar saat didekati, menyebut sumber peta, dan membuka Maps', () => {
    const { container } = render(createElement(BranchMap, { branch }));
    const images = [...container.querySelectorAll('img')];
    expect(images.every((image) => image.getAttribute('loading') === 'lazy')).toBe(true);
    expect(container.querySelector('iframe, script')).toBeNull();
    expect(
      screen
        .getByRole('link', { name: 'Buka di Maps lokasi Cabang Contoh (membuka tab baru)' })
        .getAttribute('href'),
    ).toBe(branch.map_url);
    expect(
      screen.getByRole('link', { name: '© OpenStreetMap contributors' }).getAttribute('href'),
    ).toBe('https://www.openstreetmap.org/copyright');
  });

  it('tanpa titik hanya tautan, tanpa tautan tidak ada apa-apa', () => {
    const { container, rerender } = render(
      createElement(BranchMap, { branch: { ...branch, map_point: null } }),
    );
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(container.querySelector('figure')).toBeNull();
    rerender(createElement(BranchMap, { branch: { ...branch, map_url: null, map_point: null } }));
    expect(container.innerHTML).toBe('');
  });
});
