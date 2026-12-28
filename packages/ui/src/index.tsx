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

export function StatusBadge({ children }: { children: ReactNode }) {
  return (
    <span className="status-badge">
      <span aria-hidden="true">●</span> {children}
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
