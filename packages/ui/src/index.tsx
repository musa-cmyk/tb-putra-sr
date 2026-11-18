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

export function PageShell({
  title,
  eyebrow,
  actions,
  children,
}: {
  title: string;
  eyebrow: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  // UI-POLISH-1 (Owner 2026-11-18): requirement codes such as "F2-A / INV-01" are for the team,
  // not for people at the store; they stay on the page as a data attribute only.
  const technical = isRequirementCode(eyebrow);
  return (
    <main className="page-shell" data-requirement={technical ? eyebrow : undefined}>
      <header className="page-header">
        <div>
          {technical ? null : <p className="eyebrow">{eyebrow}</p>}
          <h1>{title}</h1>
        </div>
        {actions ? <div className="page-actions">{actions}</div> : null}
      </header>
      {children}
    </main>
  );
}
