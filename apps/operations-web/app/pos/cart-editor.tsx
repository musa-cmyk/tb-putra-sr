'use client';
import { useId, useRef, useState } from 'react';
import { formatSalesDecimal } from '../sales/orders/sales-decimal';
import {
  appendCartLine,
  cartContextKey,
  cartStockWarning,
  CartInputError,
  createTemporaryCart,
  removeCartLine,
  resolveCartScan,
  scanCartOption,
  updateCartQuantity,
  validateCartProjection,
  type CartContext,
  type CartOption,
} from './cart-state';
import styles from './cart-editor.module.css';

const emptyOptions: readonly CartOption[] = [];
interface EditorProps {
  mode?: 'disabled' | 'synthetic-review';
  context?: CartContext | null;
  options?: readonly CartOption[];
}
// Belum terpasang pada route aplikasi; hanya editor sintetis untuk tahap independen.
// Permission server, persistence, resolver dan transaksi final tetap di luar komponen ini.
export function TemporaryCartEditor({
  mode = 'disabled',
  context = null,
  options = emptyOptions,
}: EditorProps) {
  if (mode !== 'synthetic-review' || !context)
    return (
      <section className={styles.editor}>
        <h1>Keranjang sementara</h1>
        <p>Editor belum tersedia. Tidak ada transaksi yang dibuat.</p>
      </section>
    );
  try {
    const projection = validateCartProjection(context, options);
    const key = cartContextKey(context) + JSON.stringify(projection);
    return <CartSession key={key} context={context} options={projection} />;
  } catch {
    return (
      <section className={styles.editor}>
        <h1>Keranjang sementara</h1>
        <p role="alert">Pilihan barang belum tersedia. Muat ulang konteks yang sah.</p>
      </section>
    );
  }
}
function CartSession({
  context,
  options,
}: {
  context: CartContext;
  options: readonly CartOption[];
}) {
  const scanId = useId();
  const optionId = useId();
  const qtyId = useId();
  const statusId = useId();
  const scanInput = useRef<HTMLInputElement>(null);
  const [cart, setCart] = useState(() => createTemporaryCart(context));
  const [barcode, setBarcode] = useState('');
  const [option, setOption] = useState(options[0]?.option_id ?? '');
  const [qty, setQty] = useState('1');
  const [selectedLine, setSelectedLine] = useState<string | undefined>();
  const [qtyEdits, setQtyEdits] = useState<Record<string, string>>({});
  const [choices, setChoices] = useState<CartOption[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('Keranjang belum berisi barang.');
  function act(action: () => void) {
    try {
      action();
      setError(null);
    } catch (problem) {
      setError(
        problem instanceof CartInputError ? problem.message : 'Keranjang belum dapat diubah.',
      );
    }
  }
  function scan(candidate: CartOption) {
    const picked = cart.lines.find((line) => line.line_ref === selectedLine);
    const ref = picked?.option.option_id === candidate.option_id ? selectedLine : undefined;
    const nextCart = scanCartOption(cart, context, candidate, crypto.randomUUID(), ref);
    setCart(nextCart);
    setQtyEdits((previous) => {
      const next = { ...previous };
      for (const line of nextCart.lines) {
        if (cart.lines.find((old) => old.line_ref === line.line_ref)?.qty !== line.qty)
          delete next[line.line_ref];
      }
      return next;
    });
    setChoices([]);
    setBarcode('');
    setAnnouncement(
      `${candidate.product_name} ditambahkan. Jumlah diperbarui pada keranjang sementara.`,
    );
    scanInput.current?.focus();
  }
  return (
    <section className={styles.editor} aria-labelledby={`${scanId}-title`}>
      <h1 id={`${scanId}-title`}>Keranjang sementara</h1>
      <p className={styles.notice}>
        DEMO sintetis — belum tersimpan sebagai penjualan. Hold tidak menahan stok. Harga dan total
        akhir belum tersedia.
      </p>
      <form
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          act(() => {
            const found = resolveCartScan(context, options, barcode);
            if (found.length > 1) {
              setChoices(found);
              setAnnouncement('Pilih satuan dan lokasi yang sesuai barcode.');
            } else if (found[0]) scan(found[0]);
          });
        }}
      >
        <label htmlFor={scanId}>Scan barcode</label>
        <input
          ref={scanInput}
          id={scanId}
          value={barcode}
          onChange={(event) => setBarcode(event.target.value)}
          autoComplete="off"
          aria-describedby={statusId}
        />
        <button type="submit" disabled={!options.length}>
          Tambahkan dari barcode
        </button>
      </form>
      {choices.length ? (
        <fieldset className={styles.choices}>
          <legend>Pilih satuan dan lokasi</legend>
          {choices.map((candidate) => (
            <button
              key={candidate.option_id}
              type="button"
              onClick={() => act(() => scan(candidate))}
            >
              {candidate.product_name} · {candidate.unit_code} · {candidate.location_name}
            </button>
          ))}
        </fieldset>
      ) : null}
      <form
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          act(() => {
            const candidate = options.find((entry) => entry.option_id === option);
            if (!candidate)
              throw new CartInputError(
                'OPTION_UNAVAILABLE',
                'Pilih barang dan satuan yang tersedia.',
              );
            const next = appendCartLine(cart, context, candidate, qty, crypto.randomUUID());
            setCart(next);
            setAnnouncement(`${candidate.product_name} ditambahkan sebagai baris sementara baru.`);
          });
        }}
      >
        <label htmlFor={optionId}>Barang dan satuan contoh</label>
        <select
          id={optionId}
          value={option}
          onChange={(event) => setOption(event.target.value)}
          disabled={!options.length}
        >
          {!options.length ? (
            <option value="">Belum tersedia</option>
          ) : (
            options.map((candidate) => (
              <option key={candidate.option_id} value={candidate.option_id}>
                {candidate.product_name} · {candidate.unit_code} · {candidate.location_name}
              </option>
            ))
          )}
        </select>
        <label htmlFor={qtyId}>Jumlah baris baru</label>
        <input
          id={qtyId}
          inputMode="decimal"
          value={qty}
          onChange={(event) => setQty(event.target.value)}
          aria-describedby={statusId}
        />
        <button type="submit" disabled={!options.length}>
          Tambah baris
        </button>
      </form>
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      <p id={statusId} role="status" aria-live="polite">
        {announcement}
      </p>
      <ul className={styles.lines} aria-label="Baris keranjang sementara">
        {cart.lines.map((line, index) => {
          const fieldId = `${scanId}-${line.line_ref}`;
          const warning = cartStockWarning(line);
          return (
            <li key={line.line_ref} className={styles.line}>
              <h2>
                {line.option.product_name} <span>· {line.option.unit_code}</span>
              </h2>
              <p>
                {line.option.sku} · {line.option.location_name}
              </p>
              <p>
                Jumlah: {formatSalesDecimal(line.qty, 'id-ID')} {line.option.unit_code}. Stok
                tersedia dalam satuan dasar:{' '}
                {formatSalesDecimal(line.option.available_qty, 'id-ID')}.
              </p>
              {warning ? <p className={styles.notice}>{warning}</p> : null}
              <label className={styles.pick}>
                <input
                  type="radio"
                  name={`${scanId}-line`}
                  checked={selectedLine === line.line_ref}
                  onChange={() => setSelectedLine(line.line_ref)}
                />
                Pilih baris {index + 1} untuk scan berikutnya
              </label>
              <form
                className={styles.form}
                onSubmit={(event) => {
                  event.preventDefault();
                  act(() => {
                    setCart(
                      updateCartQuantity(
                        cart,
                        context,
                        line.line_ref,
                        qtyEdits[line.line_ref] ?? line.qty,
                      ),
                    );
                    setQtyEdits((previous) => {
                      const next = { ...previous };
                      delete next[line.line_ref];
                      return next;
                    });
                    setAnnouncement(`Jumlah ${line.option.product_name} diperbarui.`);
                  });
                }}
              >
                <label htmlFor={fieldId}>
                  Jumlah {line.option.product_name}, baris {index + 1}
                </label>
                <input
                  id={fieldId}
                  inputMode="decimal"
                  value={qtyEdits[line.line_ref] ?? line.qty}
                  onChange={(event) =>
                    setQtyEdits((previous) => ({
                      ...previous,
                      [line.line_ref]: event.target.value,
                    }))
                  }
                  aria-describedby={statusId}
                />
                <button type="submit">Terapkan jumlah baris {index + 1}</button>
                <button
                  type="button"
                  onClick={() =>
                    act(() => {
                      setCart(removeCartLine(cart, context, line.line_ref));
                      if (selectedLine === line.line_ref) setSelectedLine(undefined);
                      setQtyEdits((previous) => {
                        const next = { ...previous };
                        delete next[line.line_ref];
                        return next;
                      });
                      setAnnouncement('Baris sementara dihapus. Tidak ada stok yang berubah.');
                    })
                  }
                >
                  Hapus baris {index + 1}
                </button>
              </form>
            </li>
          );
        })}
      </ul>
      {!cart.lines.length ? <p>Keranjang kosong. Pilih atau scan barang contoh.</p> : null}
      <p>
        <strong>Total akhir belum tersedia</strong>
      </p>
      <div className={styles.actions}>
        <button
          type="button"
          disabled={!cart.lines.length}
          onClick={() => {
            if (
              !window.confirm(
                'Kosongkan keranjang sementara? Input ini belum disimpan sebagai penjualan.',
              )
            )
              return;
            setCart(createTemporaryCart(context));
            setSelectedLine(undefined);
            setQtyEdits({});
            setChoices([]);
            setError(null);
            setAnnouncement(
              'Keranjang sementara dikosongkan. Tidak ada dokumen atau stok yang berubah.',
            );
            scanInput.current?.focus();
          }}
        >
          Kosongkan keranjang
        </button>
        <button type="button" disabled>
          Simpan / Hold belum tersedia
        </button>
        <button type="button" disabled>
          Konfirmasi / Bayar belum tersedia
        </button>
      </div>
    </section>
  );
}
