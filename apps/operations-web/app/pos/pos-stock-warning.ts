import type { CartLine } from './cart-state';

// Cart quantities are validated upstream; fractional text may have zero to four places.
function quantityAtoms(value: string): bigint {
  const negative = value.startsWith('-');
  const [integer, fraction = ''] = (negative ? value.slice(1) : value).split('.');
  const amount = BigInt(integer!) * 10000n + BigInt(fraction.padEnd(4, '0'));
  return negative ? -amount : amount;
}

// Peringatan referensi saja. Jumlah dasar exact digabung per SKU/lokasi;
// tidak membuat reservation atau memberi izin confirm/post.
export function posStockWarnings(lines: readonly CartLine[]): string[] {
  const groups = new Map<
    string,
    { name: string; qty: bigint; available: bigint; inconsistent: boolean }
  >();
  for (const line of lines) {
    const key = line.option.sku_id + ':' + line.option.stock_location_id;
    const available = quantityAtoms(line.option.available_qty);
    const qty = quantityAtoms(line.qty_base);
    const previous = groups.get(key);
    if (previous) {
      previous.qty += qty;
      previous.inconsistent ||= previous.available !== available;
    } else groups.set(key, { name: line.option.product_name, qty, available, inconsistent: false });
  }
  return [...groups.values()].flatMap((group) =>
    group.inconsistent
      ? [
          `Data stok ${group.name} berbeda antarbaris. Periksa ulang sumber ketersediaan sebelum transaksi final.`,
        ]
      : group.qty > group.available
        ? [`Stok saat ini tidak cukup untuk ${group.name}. Konsep ini tidak memesan barang.`]
        : [],
  );
}
