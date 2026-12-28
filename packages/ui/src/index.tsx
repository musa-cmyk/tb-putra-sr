import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';

export function Button({ children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button {...props}>{children}</button>;
}

export function Field({
  id,
  label,
  error,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & {
  id: string;
  label: string;
  error?: string | undefined;
}) {
  const errorId = `${id}-error`;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? errorId : undefined}
        {...props}
      />
      {error ? (
        <p id={errorId} className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function Notice({
  kind = 'info',
  children,
}: {
  kind?: 'info' | 'error' | 'success';
  children: ReactNode;
}) {
  return (
    <div className={`notice notice-${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      {children}
    </div>
  );
}

/**
 * UI-COLOR-01 (Owner 2026-12-28): every status speaks one of six colours, the same on every page.
 * good = active, approved, done; wait = somebody still has to act; move = being worked on or on the
 * road; out = goods have left; bad = failed or refused; off = draft, closed, not in use.
 */
export type Tone = 'good' | 'wait' | 'move' | 'out' | 'bad' | 'off';

const tones: Record<Tone, readonly string[]> = {
  good: [
    ...['ACTIVE', 'OPEN', 'REOPENED', 'APPROVED', 'CONFIRMED', 'VERIFIED', 'POSTED', 'SETTLED'],
    ...['PAID', 'USED', 'RECEIVED', 'FULLY_RECEIVED', 'DELIVERED', 'COMPLETED', 'RESOLVED'],
    ...['MATCHED', 'RECONCILED', 'NO_RECEIVABLE', 'CURRENT', 'OPENING_BALANCE', 'ADJUSTMENT_IN'],
    ...['TRANSFER_IN', 'PURCHASE_RECEIPT', 'SALES_RETURN_SELLABLE'],
  ],
  wait: [
    ...['PENDING', 'PENDING_APPROVAL', 'PENDING_VERIFICATION', 'REQUESTED', 'SUBMITTED'],
    ...['IN_REVIEW', 'REVIEW', 'WAITING', 'INVITED', 'RETURNED', 'D1_30', 'OPNAME_VARIANCE'],
    ...['OVERDUE', 'PARTIALLY_REVERSED'],
  ],
  move: [
    ...['COUNTING', 'PICKING', 'PREPARING', 'READY', 'SHIPPED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY'],
    ...['RETURNING', 'RECEIVING', 'PARTIAL', 'PARTIAL_RECEIVED', 'PARTIALLY_RECEIVED', 'CLOSING'],
    ...['PARTIAL_DELIVERED', 'SENT', 'ORDERED', 'PROCESSING', 'RUNNING', 'QUEUED'],
  ],
  out: [
    ...['CONSUMED', 'PARTIALLY_CONSUMED', 'DISPATCHED', 'ADJUSTMENT_OUT', 'TRANSFER_OUT'],
    ...['PURCHASE_RETURN', 'SALE_ISSUE'],
  ],
  bad: [
    ...['FAILED', 'REJECTED', 'EXPIRED', 'LOCKED', 'MISMATCH', 'COMPROMISED', 'CREDIT_HOLD'],
    ...['FULLY_REVERSED', 'LAPSED', 'QUARANTINED'],
    ...['VOID', 'REVERSED', 'D31_60', 'D61_90', 'D90_PLUS', 'SALES_RETURN_DAMAGED', 'WRITE_OFF'],
  ],
  off: [
    'DRAFT',
    'INACTIVE',
    'CLOSED',
    'CANCELLED',
    'REVOKED',
    'RELEASED',
    'REVERSAL',
    'SUPERSEDED',
  ],
};
const toneByStatus = new Map(
  (Object.keys(tones) as Tone[]).flatMap((tone) =>
    tones[tone].map((code) => [code, tone] as const),
  ),
);

/** The colour of a server status, or of a plain yes/no "is it in use"; unknown codes stay grey. */
export function toneOf(status: string | boolean | null | undefined): Tone {
  if (typeof status === 'boolean') return status ? 'good' : 'off';
  return toneByStatus.get((status ?? '').toUpperCase()) ?? 'off';
}

// A shape of its own for each colour, so the badge also reads without seeing colour.
const marks: Record<Tone, ReactNode> = {
  good: <path d="M2.5 6.4 5 8.8l4.6-5.4" />,
  wait: <path d="M6 1.8a4.2 4.2 0 1 0 0 8.4 4.2 4.2 0 0 0 0-8.4M6 3.8V6l1.5 1" />,
  move: <path d="M1.8 6h8M6.8 3l3 3-3 3" />,
  out: <path d="M3 9l6-6M4.4 3H9v4.6" />,
  bad: <path d="m3 3 6 6M9 3 3 9" />,
  off: <path d="M3 6h6" />,
};

export function StatusBadge({
  status,
  tone = toneOf(status),
  children,
}: {
  /** The status code (or active yes/no) behind the words; it decides the colour. */
  status?: string | boolean | null | undefined;
  /** Only when one code means something else on this page. */
  tone?: Tone | undefined;
  children: ReactNode;
}) {
  return (
    <span className="status-badge" data-tone={tone}>
      <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
        {marks[tone]}
      </svg>{' '}
      {children}
    </span>
  );
}

/** True for labels like "PAY-01", "F2-A / INV-03", "MST / Payment methods", "AUTH-08..13". */
export function isRequirementCode(label: string): boolean {
  return /[A-Z]{2,}[-_ ]?\d|^[A-Z][A-Z0-9]{1,5}(?:-[A-Z0-9.]+)?\s*\//.test(label.trim());
}

/**
 * UI-TIDY-01 (Owner 2026-12-28): explanations no longer take room on the page. A small "?" carries
 * the text; pointing at it, tapping it or tabbing to it shows a bubble (see `data-tip` in the app).
 */
export function Hint({ children }: { children: string }) {
  return (
    <button type="button" className="hint" aria-label={children} data-tip={children}>
      ?
    </button>
  );
}

/** The header slot that `HeaderActions` of the app fills from inside a page. */
export const HEADER_ACTIONS_ID = 'page-header-actions';
/** The slot next to the title that `PageHelp` of the app fills. */
export const HEADER_HELP_ID = 'page-header-help';

export function PageShell({
  title,
  eyebrow,
  help,
  actions,
  children,
}: {
  title: string;
  /** Section or requirement name. Kept for the team as a data attribute, never shown. */
  eyebrow: string;
  /** What this page is for, shown on demand behind the "?" next to the title. */
  help?: string | undefined;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <main className="page-shell" data-requirement={eyebrow}>
      <header className="page-header">
        <div className="page-title">
          <h1>{title}</h1>
          <span className="page-help-slot" id={HEADER_HELP_ID}>
            {help ? <Hint>{help}</Hint> : null}
          </span>
        </div>
        <div className="page-actions">
          <div className="page-actions-slot" id={HEADER_ACTIONS_ID} />
          {actions}
        </div>
      </header>
      {children}
    </main>
  );
}
