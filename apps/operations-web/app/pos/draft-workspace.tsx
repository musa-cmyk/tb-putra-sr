'use client';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import {
  appendCartLine,
  cartContextKey,
  createTemporaryCart,
  normalizeCartQuantity,
  removeCartLine,
  resolveCartScan,
  updateCartQuantity,
  validateCartProjection,
  type CartContext,
  type CartOption,
} from './cart-state';
import { formatSalesDecimal } from '../sales/orders/sales-decimal';
import styles from './draft-workspace.module.css';
import type { RegisterPosContextControl } from './pos-context-control';

export interface DraftReceipt {
  id: string;
  document_no: string;
  version_no: number;
  subtotal: string;
  discount_total: string;
  tax_total: string;
  fee_total: string;
  rounding_adjustment: string;
  grand_total: string;
  options?: readonly CartOption[];
  items: {
    id: string;
    sku_id: string;
    unit_id: string;
    qty: string;
    stock_location_id?: string;
    conversion_to_base?: string;
  }[];
}
export interface DraftPort {
  create(input: unknown, key: string): Promise<DraftReceipt>;
  update(id: string, version: number, input: unknown, key: string): Promise<DraftReceipt>;
  read(id: string): Promise<DraftReceipt>;
}
interface Props {
  registerContextControl?: RegisterPosContextControl | undefined;
  onSwitchContext?: (() => void) | undefined;
  onOrderIdChange?: ((id: string | null) => void) | undefined;
  embedded?: boolean;
  initialOrderId?: string | undefined;
  canCreate?: boolean;
  scanLookup?: ((barcode: string, orderId?: string) => Promise<readonly CartOption[]>) | undefined;
  enabled?: boolean;
  context?: CartContext;
  options?: readonly CartOption[];
  port?: DraftPort;
}
// Tidak mengaktifkan writer/runtime atau memberikan otoritas melalui UI.
export function SalesDraftWorkspace({
  registerContextControl,
  onSwitchContext,
  onOrderIdChange,
  embedded = false,
  enabled = false,
  context,
  options = [],
  port,
  initialOrderId,
  canCreate = true,
  scanLookup,
}: Props) {
  if (!enabled || !context || !port)
    return (
      <section>
        <h1>Draf penjualan</h1>
        <p>Writer DRAFT DEMO belum tersedia pada lingkungan ini.</p>
      </section>
    );
  try {
    const projection = validateCartProjection(context, options);
    return (
      <DraftSession
        key={cartContextKey(context)}
        embedded={embedded}
        onOrderIdChange={onOrderIdChange}
        registerContextControl={registerContextControl}
        onSwitchContext={onSwitchContext}
        context={context}
        options={projection}
        port={port}
        initialOrderId={initialOrderId}
        canCreate={canCreate}
        scanLookup={scanLookup}
      />
    );
  } catch {
    return (
      <section>
        <h1>Draf penjualan</h1>
        <p role="alert">Konteks atau pilihan barang tidak tersedia. Muat ulang sumber yang sah.</p>
      </section>
    );
  }
}
function DraftSession({
  registerContextControl,
  onSwitchContext,
  onOrderIdChange,
  embedded,
  context,
  options,
  port,
  initialOrderId,
  canCreate,
  scanLookup,
}: {
  registerContextControl?: RegisterPosContextControl | undefined;
  onSwitchContext?: (() => void) | undefined;
  onOrderIdChange?: ((id: string | null) => void) | undefined;
  embedded: boolean;
  context: CartContext;
  options: CartOption[];
  port: DraftPort;
  initialOrderId?: string | undefined;
  canCreate: boolean;
  scanLookup?: ((barcode: string, orderId?: string) => Promise<readonly CartOption[]>) | undefined;
}) {
  const id = useId(),
    scanRef = useRef<HTMLInputElement>(null);
  const [cart, setCart] = useState(() => createTemporaryCart(context));
  const [selected, setSelected] = useState(options[0]?.option_id ?? ''),
    [qty, setQty] = useState('1'),
    [barcode, setBarcode] = useState('');
  const [receipt, setReceipt] = useState<DraftReceipt | null>(null),
    [heldId, setHeldId] = useState<string | null>(initialOrderId ?? null),
    [closed, setClosed] = useState(Boolean(initialOrderId));
  const [serverIds, setServerIds] = useState<Record<string, string>>({}),
    [edits, setEdits] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false),
    [dirty, setDirty] = useState(false),
    [error, setError] = useState<string | null>(null),
    [announcement, setAnnouncement] = useState('Keranjang belum berisi barang.');
  const [scanChoices, setScanChoices] = useState<CartOption[]>([]),
    [duplicate, setDuplicate] = useState<CartOption | null>(null);
  const pending = useRef<{ fingerprint: string; key: string } | null>(null);
  const [contextPrompt, setContextPrompt] = useState(false);
  const contextDialog = useRef<HTMLDialogElement>(null);
  const continueNavigation = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (!registerContextControl || !onSwitchContext) return;
    return registerContextControl({
      requestSwitch(next) {
        if (busy) {
          setError('Tunggu permintaan yang sedang berjalan sebelum pindah konteks.');
          return;
        }
        continueNavigation.current = next ?? onSwitchContext;
        if (dirty) {
          setContextPrompt(true);
          return;
        }
        setClosed(true);
        continueNavigation.current();
      },
    });
  }, [registerContextControl, onSwitchContext, busy, dirty]);
  useEffect(() => {
    const dialog = contextDialog.current;
    if (!dialog) return;
    if (contextPrompt && !dialog.open) dialog.showModal();
    if (!contextPrompt && dialog.open) dialog.close();
  }, [contextPrompt]);
  useEffect(() => {
    if (!dirty) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [dirty]);
  function clearAndSwitch() {
    setCart(createTemporaryCart(context));
    setReceipt(null);
    setServerIds({});
    setEdits({});
    setDirty(false);
    setClosed(true);
    setBarcode('');
    setScanChoices([]);
    setDuplicate(null);
    pending.current = null;
    onOrderIdChange?.(null);
    setContextPrompt(false);
    continueNavigation.current?.();
  }
  function act(action: () => void) {
    try {
      action();
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Perintah gagal.');
    }
  }
  function append(option: CartOption) {
    setCart(appendCartLine(cart, context, option, qty, crypto.randomUUID()));
    setDirty(true);
    setAnnouncement('Barang ditambahkan. Total dihitung server saat menyimpan.');
    scanRef.current?.focus();
  }
  function chooseScan(option: CartOption) {
    if (cart.lines.some((line) => line.option.option_id === option.option_id)) setDuplicate(option);
    else append(option);
    setScanChoices([]);
  }
  function scan() {
    if (scanLookup) {
      setBusy(true);
      setError(null);
      void scanLookup(barcode, receipt?.id)
        .then((source) =>
          act(() => {
            const choices = resolveCartScan(context, source, barcode);
            if (choices.length === 1) chooseScan(choices[0]!);
            else setScanChoices(choices);
            setBarcode('');
          }),
        )
        .catch((e) => setError(e instanceof Error ? e.message : 'Barcode tidak tersedia.'))
        .finally(() => setBusy(false));
      return;
    }
    act(() => {
      const choices = resolveCartScan(context, options, barcode);
      if (choices.length === 1) chooseScan(choices[0]!);
      else setScanChoices(choices);
      setBarcode('');
    });
  }
  async function save(hold: boolean) {
    if (!cart.lines.length || (!receipt && !canCreate)) return false;
    let ready: typeof cart;
    try {
      ready = {
        ...cart,
        lines: cart.lines.map((line) => ({
          ...line,
          ...normalizeCartQuantity(
            edits[line.line_ref] ?? line.qty,
            line.option.unit_scale,
            line.option.conversion_to_base,
          ),
        })),
      };
      setCart(ready);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Jumlah barang tidak sah.');
      return false;
    }
    setBusy(true);
    setError(null);
    const items = ready.lines.map((line) => ({
      ...(receipt && serverIds[line.line_ref] ? { id: serverIds[line.line_ref] } : {}),
      sku_id: line.option.sku_id,
      unit_id: line.option.unit_id,
      qty: line.qty,
    }));
    const body = receipt
      ? { items }
      : {
          branch_id: context.branch_id,
          counter_id: context.counter_id,
          customer_id: null,
          fulfillment_type: 'PICKUP',
          items: items.map(({ sku_id, unit_id, qty }) => ({ sku_id, unit_id, qty })),
        };
    const fingerprint = JSON.stringify({ id: receipt?.id, version: receipt?.version_no, body });
    if (pending.current?.fingerprint !== fingerprint)
      pending.current = { fingerprint, key: crypto.randomUUID() };
    try {
      const result = receipt
        ? await port.update(receipt.id, receipt.version_no, body, pending.current.key)
        : await port.create(body, pending.current.key);
      if (result.items.length !== cart.lines.length)
        throw Error('Jumlah baris receipt tidak cocok; muat ulang draf sebelum melanjutkan.');
      setServerIds(
        Object.fromEntries(
          cart.lines.map((line, index) => [line.line_ref, result.items[index]!.id]),
        ),
      );
      setReceipt(result);
      onOrderIdChange?.(result.id);
      setHeldId(result.id);
      setDirty(false);
      setEdits({});
      pending.current = null;
      setAnnouncement(
        hold
          ? 'Draf disimpan dan ditutup. Hold tidak menahan stok.'
          : 'Draf tersimpan. Belum menjadi penjualan.',
      );
      if (hold) setClosed(true);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Penyimpanan gagal. Isi keranjang dipertahankan.');
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function resume() {
    if (
      !heldId ||
      (dirty &&
        !window.confirm(
          'Ada perubahan belum disimpan. Muat ulang draf server dan lepaskan perubahan lokal?',
        ))
    )
      return;
    setClosed(true);
    setBusy(true);
    setError(null);
    try {
      const result = await port.read(heldId);
      let next = createTemporaryCart(context);
      for (const line of result.items) {
        const option = (result.options ?? options).find(
          (candidate) =>
            candidate.sku_id === line.sku_id &&
            candidate.unit_id === line.unit_id &&
            (!line.stock_location_id || candidate.stock_location_id === line.stock_location_id),
        );
        if (
          !option ||
          (line.conversion_to_base && option.conversion_to_base !== line.conversion_to_base)
        )
          throw Error('Sumber barang/satuan berubah. Muat ulang konteks sebelum melanjutkan.');
        next = appendCartLine(next, context, option, line.qty, line.id);
      }
      setCart(next);
      setServerIds(Object.fromEntries(result.items.map((line) => [line.id, line.id])));
      setReceipt(result);
      setClosed(false);
      setDirty(false);
      setEdits({});
      pending.current = null;
      setAnnouncement('Draf dibuka kembali dengan UUID, nomor dan versi tersimpan yang sama.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Draf tidak dapat dibuka.');
    } finally {
      setBusy(false);
    }
  }
  function clear() {
    if (!canCreate) return;
    if (!window.confirm('Kosongkan keranjang di layar? Draf server tetap tersimpan.')) return;
    setCart(createTemporaryCart(context));
    setReceipt(null);
    onOrderIdChange?.(null);
    setServerIds({});
    setEdits({});
    setDirty(false);
    pending.current = null;
    setAnnouncement('Keranjang dikosongkan. Draf server tidak dihapus.');
  }
  const Container = embedded ? 'section' : 'main';
  const Heading = embedded ? 'h2' : 'h1';
  return (
    <Container className={styles.workspace}>
      <Heading>Draf penjualan DEMO</Heading>
      <p className={styles.banner}>
        Data sintetis lokal. Pajak latihan 10%. Belum menjadi penjualan. Hold tidak menahan stok.
      </p>
      <p>
        Cabang dan counter mengikuti sesi aktif. Tahap ini tanpa diskon, biaya tambahan, atau
        perubahan harga manual.
      </p>
      <p role="status" aria-live="polite">
        {announcement}
      </p>
      {error && !contextPrompt && <p role="alert">{error}</p>}
      <dialog
        ref={contextDialog}
        className={styles.contextDialog}
        aria-labelledby={id + '-context-title'}
        onCancel={(event) => {
          if (busy) {
            event.preventDefault();
            return;
          }
          setContextPrompt(false);
        }}
      >
        <h2 id={id + '-context-title'}>Sebelum pindah konteks</h2>
        <p>
          Ada isi keranjang yang belum disimpan. Batal untuk tetap mengedit, bersihkan input di
          layar, atau simpan draf terlebih dahulu. Draf yang sudah tersimpan di server tidak
          dihapus.
        </p>
        {error && <p role="alert">{error}</p>}
        <div className={styles.actions}>
          <button disabled={busy} onClick={() => setContextPrompt(false)}>
            Batal pindah
          </button>
          <button disabled={busy} onClick={clearAndSwitch}>
            Bersihkan dan pindah
          </button>
          <button
            disabled={busy || !cart.lines.length || (!receipt && !canCreate)}
            onClick={() => {
              void save(true).then((saved) => {
                if (saved) {
                  setContextPrompt(false);
                  continueNavigation.current?.();
                }
              });
            }}
          >
            Simpan dan pindah
          </button>
        </div>
      </dialog>
      {!closed && (
        <>
          <fieldset disabled={busy} className={styles.inputs}>
            <legend>Tambahkan barang</legend>
            <label htmlFor={id + '-scan'}>Barcode</label>
            <input
              ref={scanRef}
              id={id + '-scan'}
              value={barcode}
              onChange={(e) => setBarcode(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  scan();
                }
              }}
            />
            <button onClick={scan}>Scan barang</button>
            <label htmlFor={id + '-option'}>Barang dan satuan</label>
            <select
              id={id + '-option'}
              value={selected}
              onChange={(e) => setSelected(e.target.value)}
            >
              {options.map((option) => (
                <option key={option.option_id} value={option.option_id}>
                  {option.product_name} — {option.unit_code}
                </option>
              ))}
            </select>
            <label htmlFor={id + '-qty'}>Jumlah barang</label>
            <input
              id={id + '-qty'}
              inputMode="decimal"
              value={qty}
              onChange={(e) => setQty(e.target.value)}
            />
            <button
              onClick={() =>
                act(() => {
                  const option = options.find((o) => o.option_id === selected);
                  if (!option) throw Error('Pilih barang yang tersedia.');
                  append(option);
                })
              }
            >
              Tambah barang
            </button>
          </fieldset>
          {scanChoices.length > 0 && (
            <section aria-label="Pilih satuan barcode">
              <p>Barcode cocok dengan beberapa satuan. Pilih satu:</p>
              {scanChoices.map((option) => (
                <button
                  disabled={busy}
                  key={option.option_id}
                  onClick={() => act(() => chooseScan(option))}
                >
                  {option.product_name} {option.unit_code}
                </button>
              ))}
            </section>
          )}
          {duplicate && (
            <section aria-label="Barcode berulang">
              <p>Barang sudah ada. Pilih penambahan yang diinginkan:</p>
              <button
                disabled={busy}
                onClick={() =>
                  act(() => {
                    const line = cart.lines.find(
                      (l) => l.option.option_id === duplicate.option_id,
                    )!;
                    const added = normalizeCartQuantity(
                      qty,
                      duplicate.unit_scale,
                      duplicate.conversion_to_base,
                    );
                    const sum =
                      BigInt(line.qty.replace('.', '')) + BigInt(added.qty.replace('.', ''));
                    setCart(
                      updateCartQuantity(
                        cart,
                        context,
                        line.line_ref,
                        `${sum / 10000n}.${(sum % 10000n).toString().padStart(4, '0')}`,
                      ),
                    );
                    setDirty(true);
                    setDuplicate(null);
                  })
                }
              >
                Gabung jumlah
              </button>
              <button
                disabled={busy}
                onClick={() =>
                  act(() => {
                    append(duplicate);
                    setDuplicate(null);
                  })
                }
              >
                Tambah baris baru
              </button>
            </section>
          )}
          <div className={styles.table}>
            <table>
              <caption>Isi draf</caption>
              <thead>
                <tr>
                  <th scope="col">Barang</th>
                  <th scope="col">Jumlah</th>
                  <th scope="col">Tindakan</th>
                </tr>
              </thead>
              <tbody>
                {cart.lines.map((line, index) => (
                  <tr key={line.line_ref}>
                    <td>
                      {line.option.product_name}
                      <br />
                      {line.option.unit_code}
                    </td>
                    <td>
                      <label htmlFor={id + '-line-' + index}>Jumlah baris {index + 1}</label>
                      <input
                        disabled={busy}
                        id={id + '-line-' + index}
                        inputMode="decimal"
                        value={edits[line.line_ref] ?? line.qty}
                        onChange={(e) => {
                          setEdits({ ...edits, [line.line_ref]: e.target.value });
                          setDirty(true);
                        }}
                      />
                    </td>
                    <td>
                      <button
                        disabled={busy}
                        onClick={() =>
                          act(() => {
                            setCart(
                              updateCartQuantity(
                                cart,
                                context,
                                line.line_ref,
                                edits[line.line_ref] ?? line.qty,
                              ),
                            );
                            setDirty(true);
                            setAnnouncement(
                              'Jumlah diperbarui; simpan untuk menghitung ulang total.',
                            );
                          })
                        }
                      >
                        Ubah baris {index + 1}
                      </button>
                      <button
                        disabled={busy}
                        onClick={() =>
                          act(() => {
                            setCart(removeCartLine(cart, context, line.line_ref));
                            setDirty(true);
                          })
                        }
                      >
                        Hapus baris {index + 1}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className={styles.actions}>
            <button
              disabled={busy || !cart.lines.length || (!receipt && !canCreate)}
              onClick={() => void save(false)}
            >
              Simpan draf
            </button>
            <button
              disabled={busy || !cart.lines.length || (!receipt && !canCreate)}
              onClick={() => void save(true)}
            >
              Hold dan tutup
            </button>
            <button disabled={busy || !canCreate} onClick={clear}>
              Kosongkan keranjang
            </button>
          </div>
        </>
      )}
      <button disabled={busy || !heldId} onClick={() => void resume()}>
        Buka draf tersimpan
      </button>
      {receipt && (
        <section aria-label="Total server">
          <h2>{receipt.document_no}</h2>
          <p>
            UUID draf: <span data-testid="draft-id">{receipt.id}</span>
          </p>
          <p>
            Versi: <span data-testid="draft-version">{receipt.version_no}</span> · Pembayaran: Belum
            dimulai
          </p>
          {dirty && (
            <p>
              Isi berubah. Nominal berikut berasal dari versi tersimpan, belum mencakup perubahan
              layar.
            </p>
          )}
          <dl>
            {(
              [
                ['Subtotal', receipt.subtotal],
                ['Diskon', receipt.discount_total],
                ['Pajak latihan', receipt.tax_total],
                ['Biaya', receipt.fee_total],
                ['Selisih pembulatan', receipt.rounding_adjustment],
                ['Total draf', receipt.grand_total],
              ] as const
            ).map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>Rp{formatSalesDecimal(value, 'id-ID')}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      <div className={styles.actions}>
        <button disabled>Confirm belum tersedia</button>
        <button disabled>Bayar belum tersedia</button>
        <button disabled>POST belum tersedia</button>
      </div>
    </Container>
  );
}
