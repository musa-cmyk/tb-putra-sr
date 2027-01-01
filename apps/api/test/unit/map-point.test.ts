import { describe, expect, it } from 'vitest';
import { projectPublicBranch } from '../../src/modules/public-catalog/branch-projection.js';
import { mapPoint } from '../../src/modules/public-catalog/map-point.js';
import { branchPublication } from '../../src/modules/public-catalog/publication.schemas.js';

const google = 'https://www.google.com/maps';
describe('PUB-MAP-01 titik peta dari tautan', () => {
  it.each([
    [`${google}/search/?api=1&query=-7.5%2C110.7&query_place_id=ChIJcontoh`, -7.5, 110.7],
    [`${google}?q=-7.5,%20110.7`, -7.5, 110.7],
    // The viewport ("@") differs from the pin; the last pin of a longer address is the place.
    [
      `${google}/place/Toko/@-7.1,110.1,17z/data=!3m1!3d-7.2!4d110.2!4m6!8m2!3d-7.5!4d110.7!16s`,
      -7.5,
      110.7,
    ],
    ['https://www.openstreetmap.org/?mlat=-7.5&mlon=110.7#map=17/-7.5/110.7', -7.5, 110.7],
  ])('membaca %s', (link, latitude, longitude) => {
    expect(mapPoint(link)).toEqual({ latitude, longitude });
  });
  it.each([
    null,
    'bukan tautan',
    'https://maps.app.goo.gl/Contoh123',
    `${google}/place/Toko/@-7.1,110.1,17z`,
    `${google}?q=Toko+Bangunan`,
    `${google}?q=-97.5,110.7`,
    `${google}?q=-7.5,190`,
    'https://www.openstreetmap.org/#map=17/-7.5/110.7',
  ])('tidak menebak titik dari %s', (link) => {
    expect(mapPoint(link)).toBeNull();
  });
});

describe('PUB-MAP-01 alamat cabang', () => {
  const row = {
    code: 'X',
    name: 'Cabang',
    phone: null,
    address_json: {
      line1: 'Jalan Contoh',
      village: 'Desa',
      district: 'Kecamatan',
      city: 'Kabupaten',
      plus_code: 'PRIVATE',
    },
    public_whatsapp: null,
    public_map_url: `${google}?q=-7.5,110.7`,
    business_hours_json: null,
  };
  it('desa dan kecamatan ikut tampil, kunci lain tidak', () => {
    const branch = projectPublicBranch(row);
    expect(branch.address).toEqual({
      line1: 'Jalan Contoh',
      line2: 'Desa, Kecamatan',
      city: 'Kabupaten',
      province: null,
      postal_code: null,
    });
    expect(branch.map_point).toEqual({ latitude: -7.5, longitude: 110.7 });
    expect(JSON.stringify(branch)).not.toContain('PRIVATE');
  });
  it('tautan yang tidak sah tidak memberi tautan maupun titik', () => {
    const branch = projectPublicBranch({ ...row, public_map_url: 'https://x.test/?q=-7.5,110.7' });
    expect([branch.map_url, branch.map_point]).toEqual([null, null]);
  });
  it('alamat boleh tidak dikirim, tetapi jalan tidak boleh kosong', () => {
    expect(branchPublication.parse({}).address).toBeUndefined();
    expect(branchPublication.safeParse({ address: { line1: ' ' } }).success).toBe(false);
    expect(branchPublication.safeParse({ address: { line1: 'A', note: 'x' } }).success).toBe(false);
  });
});
