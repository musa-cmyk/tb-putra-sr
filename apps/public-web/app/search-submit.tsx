'use client';

import { useFormStatus } from 'react-dom';

export default function SearchSubmit() {
  const { pending } = useFormStatus();
  return (
    <>
      <button className="button" type="submit" disabled={pending} aria-busy={pending}>
        {pending ? 'Mencari…' : 'Cari'}
      </button>
      <span className="sr-only" role="status" aria-label="Status pencarian">
        {pending ? 'Sedang mencari produk' : ''}
      </span>
    </>
  );
}
