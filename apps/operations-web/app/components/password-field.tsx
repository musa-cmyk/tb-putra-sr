'use client';

import { useState, type InputHTMLAttributes, type Ref } from 'react';
import { useLocale } from '../lib/i18n';

// LOGIN-01 (Owner request 2026-11-18): an eye button shows what was typed so a person can check
// the password before submitting. It never stores or sends anything; it only switches the input
// between hidden and visible text.

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  id: string;
  label: string;
  error?: string | undefined;
  ref?: Ref<HTMLInputElement>;
};

function EyeIcon({ open }: { open: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
      <path
        d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="12" r="3.2" fill="none" stroke="currentColor" strokeWidth="1.8" />
      {open ? null : (
        <path d="M4 20 20 4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      )}
    </svg>
  );
}

export function PasswordField({ id, label, error, ref, ...props }: Props) {
  const { locale } = useLocale();
  const [visible, setVisible] = useState(false);
  const errorId = `${id}-error`;
  const show = locale === 'en-US' ? 'Show password' : 'Tampilkan kata sandi';
  const hide = locale === 'en-US' ? 'Hide password' : 'Sembunyikan kata sandi';
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="password-input">
        <input
          id={id}
          ref={ref}
          type={visible ? 'text' : 'password'}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          {...props}
        />
        <button
          type="button"
          className="password-toggle"
          aria-label={show}
          aria-pressed={visible}
          aria-controls={id}
          title={visible ? hide : show}
          onClick={() => setVisible((value) => !value)}
        >
          <EyeIcon open={visible} />
        </button>
      </div>
      {error ? (
        <p id={errorId} className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
