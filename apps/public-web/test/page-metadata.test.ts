import { describe, expect, it } from 'vitest';
import type { PublicSite } from '../app/catalog-api';
import { pageMetadata } from '../app/page-metadata';

const site = { name: 'Toko latihan', canonical_url: 'https://toko.test/' } as PublicSite;

describe('PUB-AC-016 pratinjau tautan yang dibagikan', () => {
  it('memakai judul, deskripsi dan canonical halaman yang sama', () => {
    const meta = pageMetadata(site, { title: 'Bata', description: 'Isi', url: site.canonical_url });
    expect(meta.alternates?.canonical).toBe('https://toko.test/');
    expect(meta.openGraph).toMatchObject({
      siteName: 'Toko latihan',
      title: 'Bata',
      description: 'Isi',
      url: 'https://toko.test/',
      images: ['https://toko.test/brand/bagikan.png'],
    });
  });

  it('memakai foto produk bila ada, dan tidak pernah memuat harga', () => {
    const image = 'https://toko.test/produk/bata/foto?v=1';
    const meta = pageMetadata(site, { title: 'Bata', url: 'https://toko.test/produk/bata', image });
    expect(meta.openGraph).toMatchObject({ images: [image] });
    expect(JSON.stringify(meta)).not.toMatch(/price|amount|harga/i);
  });
});
