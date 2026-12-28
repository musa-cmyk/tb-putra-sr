'use client';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { z } from 'zod';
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
import { posStockWarnings } from './pos-stock-warning';
import { QuickCashPanel } from './quick-cash-panel';
import type { QuickCashPort } from './quick-cash';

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
const receiptIdentitySchema = z.object({
  id: z.string().uuid(),
  version_no: z.number().int().positive(),
  items: z.array(
    z.object({ id: z.string().uuid(), sku_id: z.string().uuid(), unit_id: z.string().uuid() }),
  ),
});
const sameUuid = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();
function receiptMismatch() {
  return Error(
    'Isi konsep tidak cocok dengan yang tersimpan. Muat ulang konsep sebelum melanjutkan.',
  );
}
// Validasi identitas respons saja; tidak memberi permission atau menghitung nominal server.
export function assertDraftReceiptIdentity(value: DraftReceipt, expectedId?: string): void {
  const parsed = receiptIdentitySchema.safeParse(value);
  if (!parsed.success || !Number.isSafeInteger(parsed.data.version_no)) throw receiptMismatch();
  if (expectedId && !sameUuid(parsed.data.id, expectedId)) throw receiptMismatch();
  const ids = parsed.data.items.map((line) => line.id.toLowerCase());
  if (new Set(ids).size !== ids.length) throw receiptMismatch();
}
interface Props {
  registerOptionPicker?: ((pick: ((optionId: string) => void) | null) => void) | undefined;
  registerContextControl?: RegisterPosContextControl | undefined;
  onSwitchContext?: (() => void) | undefined;
  onOrderIdChange?: ((id: string | null) => void) | undefined;
  embedded?: boolean;
  initialOrderId?: string | undefined;
  canCreate?: boolean;
  /** POS-GUIDE-01: show the way to the next page once the order is saved. */
  canContinue?: boolean;
  scanLookup?: ((barcode: string, orderId?: string) => Promise<readonly CartOption[]>) | undefined;
  enabled?: boolean;
  context?: CartContext;
  options?: readonly CartOption[];
  port?: DraftPort;
  /** POS-QUICK-01: shown only when the screen passes a port (the cashier holds every permission). */
  quickCash?: QuickCashPort | undefined;
}
// Tidak mengaktifkan writer/runtime atau memberikan otoritas melalui UI.
export function SalesDraftWorkspace({
  registerOptionPicker,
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
  canContinue = false,
  scanLookup,
  quickCash,
}: Props) {
  if (!enabled || !context || !port)
    return (
      <section>
        <h1>Konsep penjualan</h1>
        <p>Writer DRAFT DEMO belum tersedia pada lingkungan ini.</p>
      </section>
    );
  try {
    const projection = validateCartProjection(context, options);
    return (
      <DraftSession
        registerOptionPicker={registerOptionPicker}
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
        canContinue={canContinue}
        scanLookup={scanLookup}
        quickCash={quickCash}
      />
    );
  } catch {
    return (
      <section>
        <h1>Konsep penjualan</h1>
        <p role="alert">Konteks atau pilihan barang tidak tersedia. Muat ulang sumber yang sah.</p>
      </section>
    );
  }
}
function DraftSession({
  registerOptionPicker,
  registerContextControl,
  onSwitchContext,
  onOrderIdChange,
  embedded,
  context,
  options,
  port,
  initialOrderId,
  canCreate,
  canContinue,
  scanLookup,
  quickCash,
}: {
  registerOptionPicker?: ((pick: ((optionId: string) => void) | null) => void) | undefined;
  registerContextControl?: RegisterPosContextControl | undefined;
  onSwitchContext?: (() => void) | undefined;
  onOrderIdChange?: ((id: string | null) => void) | undefined;
  embedded: boolean;
  context: CartContext;
  options: CartOption[];
  quickCash?: QuickCashPort | undefined;
  port: DraftPort;
  initialOrderId?: string | undefined;
  canCreate: boolean;
  canContinue: boolean;
  scanLookup?: ((barcode: string, orderId?: string) => Promise<readonly CartOption[]>) | undefined;
}) {
  const id = useId(),
    scanRef = useRef<HTMLInputElement>(null),
    quantityRef = useRef<HTMLInputElement>(null);
  const [cart, setCart] = useState(() => createTemporaryCart(context));
  const [selected, setSelected] = useState(options[0]?.option_id ?? ''),
    [qty, setQty] = useState('1'),
    [barcode, setBarcode] = useState('');
  const selectedOptionId = options.some((option) => option.option_id === selected)
    ? selected
    : (options[0]?.option_id ?? '');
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
  const duplicateChoice = useRef<HTMLButtonElement>(null);
  const firstUnitChoice = useRef<HTMLButtonElement>(null);
  const scanFocusRequested = useRef(false);
  useLayoutEffect(() => {
    if (busy) return;
    if (duplicate) duplicateChoice.current?.focus();
    else if (scanChoices.length) firstUnitChoice.current?.focus();
    else if (scanFocusRequested.current && scanRef.current) {
      scanRef.current.focus();
      scanFocusRequested.current = false;
    }
  }, [busy, duplicate, scanChoices, cart]);
  const continueNavigation = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (!registerOptionPicker) return;
    registerOptionPicker((optionId) => {
      if (busy || closed) {
        setError('Tunggu permintaan selesai atau buka kembali konsep sebelum memilih barang.');
        return;
      }
      if (!options.some((option) => option.option_id === optionId)) {
        setError('Pilihan barang belum tersedia pada konteks ini.');
        return;
      }
      setSelected(optionId);
      quantityRef.current?.focus();
    });
    return () => registerOptionPicker(null);
  }, [registerOptionPicker, options, busy, closed]);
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
  function clearQuantityEdit(lineRef: string) {
    setEdits((previous) => {
      const next = { ...previous };
      delete next[lineRef];
      return next;
    });
  }
  function append(option: CartOption) {
    scanFocusRequested.current = true;
    setCart(appendCartLine(cart, context, option, qty, crypto.randomUUID()));
    setDirty(true);
    setAnnouncement('Barang ditambahkan. Total dihitung sistem saat menyimpan.');
    scanRef.current?.focus();
  }
  function mergeDuplicate(lineRef: string) {
    const line = cart.lines.find(
      (candidate) =>
        candidate.line_ref === lineRef && candidate.option.option_id === duplicate?.option_id,
    );
    if (!line || !duplicate) throw Error('Pilih baris yang cocok dengan barcode.');
    const added = normalizeCartQuantity(qty, duplicate.unit_scale, duplicate.conversion_to_base);
    const sum = BigInt(line.qty.replace('.', '')) + BigInt(added.qty.replace('.', ''));
    setCart(
      updateCartQuantity(
        cart,
        context,
        line.line_ref,
        `${sum / 10000n}.${(sum % 10000n).toString().padStart(4, '0')}`,
      ),
    );
    clearQuantityEdit(line.line_ref);
    setDirty(true);
    setDuplicate(null);
    scanFocusRequested.current = true;
    scanRef.current?.focus();
  }
  function chooseScan(option: CartOption) {
    if (cart.lines.some((line) => line.option.option_id === option.option_id)) {
      setDuplicate(option);
      setAnnouncement('Barang sudah ada. Pilih gabung jumlah atau tambah baris baru.');
    } else append(option);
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
            else {
              setScanChoices(choices);
              setAnnouncement('Barcode cocok dengan beberapa satuan. Pilih satuan yang sesuai.');
            }
            setBarcode('');
          }),
        )
        .catch((e) => {
          scanFocusRequested.current = true;
          setError(e instanceof Error ? e.message : 'Barcode tidak tersedia.');
        })
        .finally(() => setBusy(false));
      return;
    }
    act(() => {
      const choices = resolveCartScan(context, options, barcode);
      if (choices.length === 1) chooseScan(choices[0]!);
      else {
        setScanChoices(choices);
        setAnnouncement('Barcode cocok dengan beberapa satuan. Pilih satuan yang sesuai.');
      }
      setBarcode('');
    });
  }
  async function save(hold: boolean) {
    if (!cart.lines.length || (!receipt && !canCreate)) return null;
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
      return null;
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
      assertDraftReceiptIdentity(result, receipt?.id);
      if (
        result.items.length !== ready.lines.length ||
        result.items.some((line, index) => {
          const sent = items[index]!;
          const expected = ready.lines[index]!;
          return (
            !sameUuid(line.sku_id, sent.sku_id) ||
            !sameUuid(line.unit_id, sent.unit_id) ||
            (sent.id !== undefined && !sameUuid(line.id, sent.id)) ||
            normalizeCartQuantity(
              line.qty,
              expected.option.unit_scale,
              expected.option.conversion_to_base,
            ).qty !== expected.qty
          );
        })
      )
        throw receiptMismatch();
      setServerIds(
        Object.fromEntries(
          ready.lines.map((line, index) => [line.line_ref, result.items[index]!.id]),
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
          ? 'Konsep disimpan dan ditutup. Hold tidak menahan stok.'
          : 'Konsep tersimpan. Belum menjadi penjualan.',
      );
      if (hold) setClosed(true);
      return result;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Penyimpanan gagal. Isi keranjang dipertahankan.');
      return null;
    } finally {
      setBusy(false);
    }
  }
  async function resume() {
    if (
      !heldId ||
      (dirty &&
        !window.confirm(
          'Ada perubahan belum disimpan. Muat ulang konsep tersimpan dan buang perubahan di layar ini?',
        ))
    )
      return;
    setClosed(true);
    setBusy(true);
    setError(null);
    try {
      const result = await port.read(heldId);
      assertDraftReceiptIdentity(result, heldId);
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
      setAnnouncement('Konsep dibuka kembali dengan kode, nomor, dan versi tersimpan yang sama.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Konsep tidak dapat dibuka.');
    } finally {
      setBusy(false);
    }
  }
  function clear() {
    if (!canCreate) return;
    if (!window.confirm('Kosongkan keranjang di layar? Konsep yang tersimpan tetap ada.')) return;
    setCart(createTemporaryCart(context));
    setReceipt(null);
    onOrderIdChange?.(null);
    setServerIds({});
    setEdits({});
    setDirty(false);
    pending.current = null;
    setAnnouncement('Keranjang dikosongkan. Konsep yang tersimpan tidak dihapus.');
  }
  const Container = embedded ? 'section' : 'main';
  const Heading = embedded ? 'h2' : 'h1';
  const duplicateLines = duplicate
    ? cart.lines.flatMap((line, index) =>
        line.option.option_id === duplicate.option_id ? [{ line, index }] : [],
      )
    : [];
  return (
    <Container className={styles.workspace}>
      <Heading>Konsep penjualan</Heading>
      <p className="tip-text">
        Konsep belum menjadi penjualan dan belum menahan stok. Cabang dan loket mengikuti pilihan
        saat masuk.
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
          layar, atau simpan konsep terlebih dahulu. Konsep yang sudah tersimpan tidak dihapus.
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
              value={selectedOptionId}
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
              ref={quantityRef}
              inputMode="decimal"
              value={qty}
              onChange={(e) => setQty(e.target.value)}
            />
            <button
              onClick={() =>
                act(() => {
                  const option = options.find((o) => o.option_id === selectedOptionId);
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
              {scanChoices.map((option, index) => (
                <button
                  ref={index === 0 ? firstUnitChoice : undefined}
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
              {duplicateLines.map(({ line, index }, choiceIndex) => (
                <button
                  key={line.line_ref}
                  ref={choiceIndex === 0 ? duplicateChoice : undefined}
                  disabled={busy}
                  onClick={() => act(() => mergeDuplicate(line.line_ref))}
                >
                  {duplicateLines.length === 1 ? 'Gabung jumlah' : `Gabung ke baris ${index + 1}`}
                </button>
              ))}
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
          {posStockWarnings(cart.lines).map((warning, index) => (
            <p role="status" key={index + ':' + warning}>
              {warning}
            </p>
          ))}
          <div className={styles.table}>
            <table>
              <caption>Isi konsep</caption>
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
                            clearQuantityEdit(line.line_ref);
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
              Simpan konsep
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
        Buka konsep tersimpan
      </button>
      {receipt && (
        <section aria-label="Total server" aria-live="polite" aria-atomic="true">
          <h2>{receipt.document_no}</h2>
          <p>Pembayaran: belum dimulai</p>
          <details className="stock-technical">
            <summary>Data teknis untuk audit</summary>
            <p>
              Kode konsep: <span data-testid="draft-id">{receipt.id}</span> · Versi:{' '}
              <span data-testid="draft-version">{receipt.version_no}</span>
            </p>
          </details>
          {canContinue && !dirty ? (
            <p>
              <Link
                className="button-link"
                href={{ pathname: '/sales/confirm', query: { order: receipt.id } }}
              >
                Lanjutkan pesanan ini
              </Link>
            </p>
          ) : null}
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
                ['Pajak', receipt.tax_total],
                ['Biaya', receipt.fee_total],
                ['Selisih pembulatan', receipt.rounding_adjustment],
                ['Total konsep', receipt.grand_total],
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
      {quickCash ? (
        <QuickCashPanel
          port={quickCash}
          disabled={!cart.lines.length || (!receipt && !canCreate)}
          estimate={receipt && !dirty ? receipt.grand_total : null}
          prepare={async () => {
            if (receipt && !dirty) return receipt.id;
            return (await save(false))?.id ?? null;
          }}
          onNewSale={() => {
            setCart(createTemporaryCart(context));
            setReceipt(null);
            onOrderIdChange?.(null);
            setServerIds({});
            setEdits({});
            setDirty(false);
            pending.current = null;
            setAnnouncement('Transaksi selesai. Keranjang siap untuk pelanggan berikutnya.');
          }}
        />
      ) : null}
    </Container>
  );
}
