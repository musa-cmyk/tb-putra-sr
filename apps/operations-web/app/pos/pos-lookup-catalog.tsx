'use client';
import { useId, useState } from 'react';
import { ProductPhoto } from '../components/product-photo';
import { formatSalesDecimal } from '../sales/orders/sales-decimal';
import styles from './operations-pos.module.css';

export interface PosCatalogItem {
  option_id: string;
  sku: string;
  product_name: string;
  product_id?: string;
  product_image_sha256?: string | null;
  unit_code: string;
  category_id?: string | null;
  category_name?: string | null;
  reference_price: string | null;
  price_available: boolean;
  available_qty: string;
}
export function PosLookupCatalog({
  items,
  onChoose,
}: {
  items: readonly PosCatalogItem[];
  onChoose: (optionId: string) => void;
}) {
  const id = useId();
  const [category, setCategory] = useState('');
  const categories = [
    ...new Map(
      items.flatMap((row) =>
        row.category_id && row.category_name ? [[row.category_id, row.category_name] as const] : [],
      ),
    ).entries(),
  ];
  const active = categories.some(([key]) => key === category) ? category : '';
  const visible = items.filter((row) => !active || row.category_id === active);
  return (
    <section aria-label="Harga dan stok pilihan barang" className={styles.catalog}>
      <h2>Barang dan kategori</h2>
      <p className="tip-text">
        Harga dan satuan diperiksa saat simpan. Stok acuan bukan reservasi; tampil dalam satuan
        dasar.
      </p>
      <label htmlFor={id}>Kategori barang</label>
      <select id={id} value={active} onChange={(event) => setCategory(event.target.value)}>
        <option value="">Semua kategori hasil pencarian</option>
        {categories.map(([key, name]) => (
          <option key={key} value={key}>
            {name}
          </option>
        ))}
      </select>
      {!visible.length ? (
        <p role="status">Tidak ada barang pada hasil pencarian atau kategori ini.</p>
      ) : null}
      <ul aria-label="Barang hasil pencarian" className={styles.productGrid}>
        {visible.map((row) => (
          <li key={row.option_id}>
            <div className={styles.productHeading}>
              {row.product_id ? (
                <ProductPhoto
                  productId={row.product_id}
                  sha256={row.product_image_sha256}
                  name={row.product_name}
                />
              ) : null}
              <h3>{row.product_name}</h3>
            </div>
            <p>
              {row.sku} · {row.unit_code}
            </p>
            <dl>
              <div>
                <dt>Harga acuan</dt>
                <dd>
                  {row.price_available && row.reference_price !== null
                    ? 'Rp' + formatSalesDecimal(row.reference_price, 'id-ID')
                    : 'Harga belum tersedia'}
                </dd>
              </div>
              <div>
                <dt>Stok satuan dasar</dt>
                <dd>{formatSalesDecimal(row.available_qty, 'id-ID')}</dd>
              </div>
            </dl>
            <button type="button" onClick={() => onChoose(row.option_id)}>
              Pilih {row.sku} {row.unit_code}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
