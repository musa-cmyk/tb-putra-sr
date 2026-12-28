'use client';
// POS-FAST-01 (Owner 2026-12-16): "Kasir cepat", one screen like a minimarket till.
// Items go in by search/scan (one box), category chips, or a click on a product card. The cart
// saves itself as a draft so the total shown is always the server's; Bayar then runs the existing
// quick cash chain (customer UMUM, cash, pickup → confirm → post → cash payment). Nothing here is
// authoritative: prices, totals, approvals and stock rules stay on the server.
import Link from 'next/link';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  createTemporaryCart,
  normalizeCartQuantity,
  removeCartLine,
  resolveCartScan,
  scanCartOption,
  updateCartQuantity,
  cartStockWarning,
  type CartContext,
  type CartOption,
  type CartState,
} from './cart-state';
import { assertDraftReceiptIdentity, type DraftPort, type DraftReceipt } from './draft-workspace';
import {
  CASH_CLOSED_MESSAGE,
  newQuickKeys,
  QuickCashStop,
  quickCashErrorText,
  runQuickCash,
  tenderedRupiah,
  type QuickCashPort,
  type QuickKeys,
  type QuickResult,
  type QuickStep,
} from './quick-cash';
import type { RegisterPosContextControl } from './pos-context-control';
import type { PosCatalogItem } from './pos-lookup-catalog';
import { ProductPhoto } from '../components/product-photo';
import { formatSalesDecimal } from '../sales/orders/sales-decimal';
import styles from './fast-cashier.module.css';

export type FastCatalogItem = PosCatalogItem & {
  sku_id: string;
  unit_id: string;
  stock_location_id: string;
  location_name: string;
  barcode: string | null;
};

const SAVE_DELAY_MS = 500;
const rp = (value: string) => 'Rp' + formatSalesDecimal(value.replace(/\.0+$/u, ''), 'id-ID');
/** "2.0000" → "2", "2.5000" → "2,5": what a cashier reads and types. */
export const shortQty = (value: string) =>
  formatSalesDecimal(value.includes('.') ? value.replace(/\.?0+$/u, '') : value, 'id-ID');
const stepLabel: Record<QuickStep, string> = {
  check: 'Memeriksa total dan kas…',
  customer: 'Mengisi pelanggan Umum…',
  confirm: 'Mengonfirmasi penjualan…',
  post: 'Membukukan penjualan…',
  pay: 'Mencatat pembayaran tunai…',
};

/** One card per product unit: the location with the most stock stands for the others. */
export function fastCards(items: readonly FastCatalogItem[]): FastCatalogItem[] {
  const best = new Map<string, FastCatalogItem>();
  for (const item of items) {
    const key = item.sku_id + '|' + item.unit_id;
    const current = best.get(key);
    if (!current || Number(item.available_qty) > Number(current.available_qty)) best.set(key, item);
  }
  return [...best.values()];
}

/** "Uang pas" first, then the usual notes just above the total; at most four buttons. */
export function quickTenders(totalRaw: string): string[] {
  const total = Math.ceil(Number(totalRaw));
  if (!Number.isFinite(total) || total <= 0) return [];
  const out = [String(total)];
  for (const step of [5_000, 10_000, 20_000, 50_000, 100_000]) {
    const value = String(Math.ceil(total / step) * step);
    if (!out.includes(value)) out.push(value);
    if (out.length === 4) break;
  }
  return out;
}

const matches = (item: FastCatalogItem, term: string) => {
  const t = term.trim().toLowerCase();
  return (
    !t ||
    item.product_name.toLowerCase().includes(t) ||
    item.sku.toLowerCase().includes(t) ||
    (item.barcode ?? '').toLowerCase() === t
  );
};

export function FastCashier({
  context,
  options,
  items,
  port,
  quickCash,
  scanLookup,
  searchLookup,
  canCreate,
  registerContextControl,
  onSwitchContext,
  onOrderIdChange,
}: {
  context: CartContext;
  options: readonly CartOption[];
  items: readonly FastCatalogItem[];
  port: DraftPort;
  quickCash: QuickCashPort;
  scanLookup?: ((barcode: string, orderId?: string) => Promise<readonly CartOption[]>) | undefined;
  /** Server search (name, SKU, alias); returns the option ids it found. */
  searchLookup?: ((term: string) => Promise<readonly string[]>) | undefined;
  canCreate: boolean;
  registerContextControl?: RegisterPosContextControl | undefined;
  onSwitchContext?: (() => void) | undefined;
  onOrderIdChange?: ((id: string | null) => void) | undefined;
}) {
  const id = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const tenderRef = useRef<HTMLInputElement>(null);
  const newSaleRef = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [serverHits, setServerHits] = useState<readonly string[] | null>(null);
  const [unitChoices, setUnitChoices] = useState<CartOption[]>([]);
  const [cart, setCart] = useState<CartState>(() => createTemporaryCart(context));
  const [qtyEdits, setQtyEdits] = useState<Record<string, string>>({});
  const [receipt, setReceipt] = useState<DraftReceipt | null>(null);
  const [savedFor, setSavedFor] = useState<CartState | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('Keranjang kosong. Cari, scan, atau klik barang.');
  const [tendered, setTendered] = useState('');
  const [paying, setPaying] = useState(false);
  const [step, setStep] = useState<QuickStep | null>(null);
  const [payError, setPayError] = useState<{ text: string; orderId: string | null } | null>(null);
  const [done, setDone] = useState<(QuickResult & { orderId: string }) | null>(null);

  // Latest values for the save loop, which outlives a render.
  const cartRef = useRef(cart);
  cartRef.current = cart;
  const receiptRef = useRef<DraftReceipt | null>(null);
  const serverIds = useRef<Record<string, string>>({});
  const pending = useRef<{ fingerprint: string; key: string } | null>(null);
  const inflight = useRef<Promise<DraftReceipt | null> | null>(null);
  const savedForRef = useRef<CartState | null>(null);
  const keys = useRef<QuickKeys | null>(null);

  const cards = useMemo(() => fastCards(items), [items]);
  const categories = useMemo(
    () => [
      ...new Map(
        cards.flatMap((row) =>
          row.category_id && row.category_name
            ? [[row.category_id, row.category_name] as const]
            : [],
        ),
      ).entries(),
    ],
    [cards],
  );
  const visible = cards.filter(
    (row) =>
      (!category || row.category_id === category) &&
      (serverHits ? serverHits.includes(row.option_id) : matches(row, query)),
  );
  const optionById = useMemo(() => new Map(options.map((o) => [o.option_id, o])), [options]);
  const priceBySkuUnit = useMemo(
    () => new Map(items.map((row) => [row.sku_id + '|' + row.unit_id, row])),
    [items],
  );

  const fresh = Boolean(receipt && savedFor === cart && cart.lines.length);
  const total = fresh ? receipt!.grand_total : null;
  const busy = saving || paying;

  function focusSearch() {
    requestAnimationFrame(() => searchRef.current?.focus());
  }

  function add(option: CartOption, announce = true) {
    try {
      const next = scanCartOption(cartRef.current, context, option, crypto.randomUUID());
      setCart(next);
      setError(null);
      setPayError(null);
      setUnitChoices([]);
      if (announce) setNotice(option.product_name + ' ditambahkan.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Barang tidak dapat ditambahkan.');
    }
  }

  function setLineQty(lineRef: string, raw: string) {
    try {
      setCart(updateCartQuantity(cartRef.current, context, lineRef, raw));
      setQtyEdits((previous) => {
        const next = { ...previous };
        delete next[lineRef];
        return next;
      });
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Jumlah tidak sah.');
    }
  }

  function stepQty(lineRef: string, delta: 1 | -1) {
    const line = cartRef.current.lines.find((l) => l.line_ref === lineRef);
    if (!line) return;
    const next = Number(line.qty) + delta;
    if (next <= 0) {
      setCart(removeCartLine(cartRef.current, context, lineRef));
      return;
    }
    setLineQty(lineRef, String(next));
  }

  async function saveSnapshot(snapshot: CartState): Promise<DraftReceipt | null> {
    const current = receiptRef.current;
    if (!current && !canCreate) return null;
    const lineItems = snapshot.lines.map((line) => ({
      ...(current && serverIds.current[line.line_ref]
        ? { id: serverIds.current[line.line_ref] }
        : {}),
      sku_id: line.option.sku_id,
      unit_id: line.option.unit_id,
      qty: line.qty,
    }));
    const body = current
      ? { items: lineItems }
      : {
          branch_id: context.branch_id,
          counter_id: context.counter_id,
          customer_id: null,
          fulfillment_type: 'PICKUP',
          items: lineItems.map(({ sku_id, unit_id, qty }) => ({ sku_id, unit_id, qty })),
        };
    const fingerprint = JSON.stringify({ id: current?.id, version: current?.version_no, body });
    if (pending.current?.fingerprint !== fingerprint)
      pending.current = { fingerprint, key: crypto.randomUUID() };
    const result = current
      ? await port.update(current.id, current.version_no, body, pending.current.key)
      : await port.create(body, pending.current.key);
    assertDraftReceiptIdentity(result, current?.id);
    if (
      result.items.length !== snapshot.lines.length ||
      result.items.some((line, index) => {
        const sent = snapshot.lines[index]!;
        return (
          line.sku_id.toLowerCase() !== sent.option.sku_id.toLowerCase() ||
          line.unit_id.toLowerCase() !== sent.option.unit_id.toLowerCase() ||
          normalizeCartQuantity(line.qty, sent.option.unit_scale, sent.option.conversion_to_base)
            .qty !== sent.qty
        );
      })
    )
      throw Error('Isi keranjang tidak cocok dengan yang tersimpan. Mulai transaksi baru.');
    serverIds.current = Object.fromEntries(
      snapshot.lines.map((line, index) => [line.line_ref, result.items[index]!.id]),
    );
    pending.current = null;
    receiptRef.current = result;
    savedForRef.current = snapshot;
    setReceipt(result);
    setSavedFor(snapshot);
    if (!current) onOrderIdChange?.(result.id);
    return result;
  }

  /** Saves until the server holds exactly the cart on screen; null when a save failed. */
  async function flush(): Promise<DraftReceipt | null> {
    for (;;) {
      if (inflight.current) {
        await inflight.current.catch(() => null);
        continue;
      }
      const snapshot = cartRef.current;
      if (!snapshot.lines.length) return null;
      if (savedForRef.current === snapshot && receiptRef.current) return receiptRef.current;
      const run = saveSnapshot(snapshot);
      inflight.current = run;
      setSaving(true);
      try {
        await run;
        setError(null);
      } catch (e) {
        setError(
          (e instanceof Error ? e.message : 'Total belum bisa dihitung.') +
            ' Isi keranjang tetap ada; ubah jumlah atau coba lagi.',
        );
        return null;
      } finally {
        inflight.current = null;
        setSaving(false);
      }
    }
  }

  useEffect(() => {
    if (!cart.lines.length || savedForRef.current === cart) return;
    const timer = setTimeout(() => void flush(), SAVE_DELAY_MS);
    return () => clearTimeout(timer);
    // flush reads refs; the cart is the only trigger.
  }, [cart]);

  useLayoutEffect(() => {
    if (!registerContextControl || !onSwitchContext) return;
    return registerContextControl({
      requestSwitch(next) {
        const go = next ?? onSwitchContext;
        if (paying) {
          setError('Tunggu pembayaran selesai sebelum pindah halaman.');
          return;
        }
        if (!cartRef.current.lines.length || done) {
          go();
          return;
        }
        // The cart is a draft on the server once saved, so leaving keeps it in Penjualan.
        void flush().then((saved) => {
          if (saved) go();
        });
      },
    });
  }, [registerContextControl, onSwitchContext, paying, done]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'F2') {
        event.preventDefault();
        searchRef.current?.focus();
      } else if (event.key === 'F9') {
        event.preventDefault();
        if (done) return;
        if (tenderedRupiah(tendered)) void pay();
        else tenderRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  useEffect(() => {
    if (done) newSaleRef.current?.focus();
  }, [done]);

  async function submitSearch() {
    const term = query.trim();
    if (!term) return;
    setError(null);
    // 1. A barcode in the loaded list.
    const local = options.filter((o) => o.barcode === term && o.barcode_target !== null);
    if (local.length) {
      const choices = resolveCartScan(context, options, term);
      if (choices.length === 1) add(choices[0]!);
      else setUnitChoices(choices);
      setQuery('');
      return;
    }
    // 2. A barcode the server knows (one word, mostly digits).
    if (scanLookup && /^\S+$/u.test(term) && /\d{4,}/u.test(term)) {
      try {
        const found = resolveCartScan(
          context,
          await scanLookup(term, receiptRef.current?.id),
          term,
        );
        if (found.length === 1) add(found[0]!);
        else setUnitChoices(found);
        setQuery('');
        return;
      } catch {
        // Not a barcode: carry on as a name search.
      }
    }
    // 3. Exactly one product shown → add it.
    if (visible.length === 1) {
      const option = optionById.get(visible[0]!.option_id);
      if (option) {
        add(option);
        setQuery('');
        setServerHits(null);
        return;
      }
    }
    // 4. Nothing shown → ask the server (also finds aliases).
    if (!visible.length && searchLookup) {
      try {
        const hits = await searchLookup(term);
        setServerHits(hits);
        setNotice(
          hits.length
            ? hits.length + ' barang cocok dengan "' + term + '".'
            : 'Tidak ada barang untuk "' + term + '".',
        );
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Pencarian gagal.');
      }
      return;
    }
    setNotice('Pilih barang di daftar, atau ketik lebih lengkap.');
  }

  async function pay() {
    if (paying || done) return;
    setPaying(true);
    setPayError(null);
    let orderId: string | null = null;
    let lastStep: QuickStep | null = null;
    try {
      const saved = await flush();
      if (!saved) return;
      orderId = saved.id;
      if (keys.current?.orderId !== orderId) keys.current = newQuickKeys(orderId);
      const result = await runQuickCash(quickCash, keys.current, tendered, (next) => {
        lastStep = next;
        setStep(next);
      });
      setDone({ ...result, orderId });
    } catch (e) {
      const step = e instanceof QuickCashStop ? e.step : lastStep;
      setPayError({
        text: quickCashErrorText(e, step),
        // Past the checks the order exists in Penjualan, where it can be continued by hand.
        orderId: step && step !== 'check' ? orderId : null,
      });
    } finally {
      setPaying(false);
      setStep(null);
    }
  }

  function newSale() {
    setCart(createTemporaryCart(context));
    cartRef.current = createTemporaryCart(context);
    setQtyEdits({});
    setReceipt(null);
    setSavedFor(null);
    receiptRef.current = null;
    savedForRef.current = null;
    serverIds.current = {};
    pending.current = null;
    keys.current = null;
    setTendered('');
    setDone(null);
    setPayError(null);
    setError(null);
    setQuery('');
    setServerHits(null);
    setUnitChoices([]);
    onOrderIdChange?.(null);
    setNotice('Transaksi baru. Cari, scan, atau klik barang.');
    focusSearch();
  }

  const tenderOk = Boolean(total && tenderedRupiah(tendered));

  return (
    <div className={styles.fast}>
      <section className={styles.picker} aria-labelledby={id + '-picker'}>
        <h2 id={id + '-picker'} className="sr-only">
          Pilih barang
        </h2>
        <form
          role="search"
          className={styles.searchRow}
          onSubmit={(event) => {
            event.preventDefault();
            void submitSearch();
          }}
        >
          <label htmlFor={id + '-q'}>Cari atau scan barang (F2)</label>
          <div className={styles.searchBox}>
            <input
              ref={searchRef}
              id={id + '-q'}
              autoFocus
              autoComplete="off"
              placeholder="Nama, SKU, atau barcode lalu Enter"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setServerHits(null);
              }}
            />
            {query ? (
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setQuery('');
                  setServerHits(null);
                  focusSearch();
                }}
              >
                Hapus
              </button>
            ) : null}
          </div>
        </form>
        {categories.length ? (
          <div className={styles.chips} role="group" aria-label="Kategori">
            {[['', 'Semua'] as const, ...categories].map(([key, name]) => (
              <button
                key={key || 'all'}
                type="button"
                className={category === key ? styles.chipOn : styles.chip}
                aria-pressed={category === key}
                onClick={() => setCategory(key)}
              >
                {name}
              </button>
            ))}
          </div>
        ) : null}
        {unitChoices.length ? (
          <div className={styles.units} role="group" aria-label="Pilih satuan">
            <p>Barcode ini dipakai beberapa satuan. Pilih satu:</p>
            {unitChoices.map((option) => (
              <button key={option.option_id} type="button" onClick={() => add(option)}>
                {option.product_name} · {option.unit_code} · {option.location_name}
              </button>
            ))}
          </div>
        ) : null}
        {!visible.length ? (
          <p role="status" className={styles.empty}>
            Tidak ada barang yang cocok. Tekan Enter untuk mencari juga berdasarkan alias.
          </p>
        ) : null}
        <ul className={styles.cards} aria-label="Daftar barang">
          {visible.map((row) => {
            const option = optionById.get(row.option_id);
            const priced = row.price_available && row.reference_price !== null;
            return (
              <li key={row.option_id}>
                <button
                  type="button"
                  className={styles.card}
                  disabled={!option || !priced || paying || Boolean(done)}
                  aria-label={`Tambah ${row.product_name} ${row.unit_code}`}
                  onClick={() => option && add(option)}
                >
                  {row.product_id ? (
                    <ProductPhoto
                      productId={row.product_id}
                      sha256={row.product_image_sha256}
                      name={row.product_name}
                    />
                  ) : null}
                  <span className={styles.cardName}>{row.product_name}</span>
                  <span className={styles.cardMeta}>
                    {row.unit_code} · stok {shortQty(row.available_qty)}
                  </span>
                  <span className={styles.cardPrice}>
                    {priced ? rp(row.reference_price!) : 'Harga belum ada'}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      <section className={styles.till} aria-labelledby={id + '-till'}>
        <h2 id={id + '-till'}>Belanja</h2>
        <p className="tip-text">
          Tunai, pelanggan Umum, diambil di toko. Pelanggan lain, kirim, atau tempo: pakai Mode
          lengkap.
        </p>
        <p role="status" aria-live="polite" className={styles.note}>
          {notice}
        </p>
        {error ? (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        ) : null}
        {cart.lines.length ? (
          <ul className={styles.lines} aria-label="Isi belanja">
            {cart.lines.map((line) => {
              const ref = priceBySkuUnit.get(line.option.sku_id + '|' + line.option.unit_id);
              const warning = cartStockWarning(line);
              const label = `${line.option.product_name} ${line.option.unit_code}`;
              return (
                <li key={line.line_ref} className={styles.line}>
                  <div className={styles.lineName}>
                    <span>{line.option.product_name}</span>
                    <span className={styles.cardMeta}>
                      {line.option.unit_code}
                      {ref?.price_available && ref.reference_price
                        ? ' · @' + rp(ref.reference_price)
                        : ''}
                    </span>
                    {warning ? <span className={styles.warn}>{warning}</span> : null}
                  </div>
                  <div className={styles.qty}>
                    <button
                      type="button"
                      className="secondary"
                      aria-label={`Kurangi ${label}`}
                      disabled={paying || Boolean(done)}
                      onClick={() => stepQty(line.line_ref, -1)}
                    >
                      −
                    </button>
                    <input
                      aria-label={`Jumlah ${label}`}
                      inputMode="decimal"
                      value={qtyEdits[line.line_ref] ?? shortQty(line.qty)}
                      disabled={paying || Boolean(done)}
                      onChange={(event) =>
                        setQtyEdits({ ...qtyEdits, [line.line_ref]: event.target.value })
                      }
                      onBlur={() => {
                        const raw = qtyEdits[line.line_ref];
                        if (raw !== undefined) setLineQty(line.line_ref, raw);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') event.currentTarget.blur();
                      }}
                    />
                    <button
                      type="button"
                      className="secondary"
                      aria-label={`Tambah satu ${label}`}
                      disabled={paying || Boolean(done)}
                      onClick={() => stepQty(line.line_ref, 1)}
                    >
                      +
                    </button>
                    <button
                      type="button"
                      className={styles.remove}
                      aria-label={`Hapus ${label}`}
                      disabled={paying || Boolean(done)}
                      onClick={() =>
                        setCart(removeCartLine(cartRef.current, context, line.line_ref))
                      }
                    >
                      ×
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className={styles.emptyCart}>Belum ada barang.</p>
        )}

        <div className={styles.totalBox} aria-live="polite">
          <span>Total</span>
          {/* A new key plays the short pop again when the total changes. */}
          <strong key={total ?? 'none'} data-testid="fast-total">
            {!cart.lines.length ? rp('0') : total ? rp(total) : 'Menghitung…'}
          </strong>
          {receipt && fresh ? <small>{receipt.document_no}</small> : null}
        </div>

        {done ? (
          <div className={styles.done}>
            <p className={styles.change}>
              Kembalian <strong>{rp(done.change)}</strong>
            </p>
            <p className={styles.note}>
              Nota {done.invoiceNo} · diterima {rp(done.tendered)}
            </p>
            <div className={styles.doneActions}>
              <Link
                className="button-link secondary-link"
                href={{ pathname: `/sales/orders/${done.orderId}/print` }}
                target="_blank"
              >
                Cetak struk
              </Link>
              <button ref={newSaleRef} type="button" onClick={newSale}>
                Transaksi baru
              </button>
            </div>
          </div>
        ) : (
          <div className={styles.pay}>
            <label htmlFor={id + '-cash'}>Uang diterima (Rp)</label>
            <input
              ref={tenderRef}
              id={id + '-cash'}
              inputMode="numeric"
              autoComplete="off"
              value={tendered}
              disabled={paying}
              onChange={(event) => setTendered(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && tenderOk) void pay();
              }}
            />
            {total ? (
              <div className={styles.tenders} role="group" aria-label="Uang cepat">
                {quickTenders(total).map((value, index) => (
                  <button
                    key={value}
                    type="button"
                    className="secondary"
                    disabled={paying}
                    onClick={() => setTendered(value)}
                  >
                    {index === 0 ? 'Uang pas' : rp(value)}
                  </button>
                ))}
              </div>
            ) : null}
            <button
              type="button"
              className={`go ${styles.payButton}`}
              disabled={!cart.lines.length || busy || !tenderOk}
              onClick={() => void pay()}
            >
              {paying ? 'Memproses…' : 'Bayar (F9)'}
            </button>
            <p aria-live="polite" className={styles.note}>
              {step ? stepLabel[step] : saving ? 'Menghitung total…' : ''}
            </p>
            {payError ? (
              <p role="alert" className={styles.error}>
                {payError.text}{' '}
                {payError.text === CASH_CLOSED_MESSAGE ? (
                  // A new tab keeps this basket on screen while the drawer is opened.
                  <Link
                    className="button-link"
                    href={{ pathname: '/cash/sessions/new' }}
                    target="_blank"
                  >
                    Buka kas
                  </Link>
                ) : null}
                {payError.orderId ? (
                  <Link href={{ pathname: `/sales/orders/${payError.orderId}` }}>
                    Buka di Penjualan
                  </Link>
                ) : null}
              </p>
            ) : null}
            {cart.lines.length ? (
              <button
                type="button"
                className="secondary"
                disabled={paying}
                onClick={() => {
                  if (window.confirm('Kosongkan belanja ini? Konsep yang tersimpan tetap ada.'))
                    newSale();
                }}
              >
                Kosongkan
              </button>
            ) : null}
          </div>
        )}
      </section>
    </div>
  );
}
